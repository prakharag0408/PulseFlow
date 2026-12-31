/**
 * Universal Broker MCP Client (stdio JSON-RPC + mcp-remote for HTTPS MCP servers).
 * Additive layer: leaves Zerodha Kite's battle-tested `kiteMcpClient` 100% untouched.
 * When `activeBrokerId === 'zerodha-kite'`, callers route straight to `kiteMcpClient`.
 * When the user selects any other broker MCP (Dhan, Upstox, Angel One, Fyers, Groww, Custom...),
 * this client connects via standard MCP protocol, isolates auth per broker in %APPDATA%\PulseFlow\mcp-auth\<id>,
 * discovers live tools, and adapts market quote/candle/option-chain calls without simulating any data.
 */

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { BROKER_MCPS, findBrokerMcp, validateMcpConfig } from './brokerMcpRegistry.js';
import {
  buildHistoricalArgs,
  buildOptionChainArgs,
  extractNearestExpiry,
} from './brokerOptionAdapter.js';

function getBaseDir() {
  const base = process.env.APPDATA || process.env.HOME || os.tmpdir();
  const dir = path.join(base, 'PulseFlow');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    return path.join(os.tmpdir(), 'pulseflow');
  }
  return dir;
}

const CONFIG_FILE = path.join(getBaseDir(), 'broker-mcp-config.json');

function getBrokerAuthDir(brokerId) {
  const spec = findBrokerMcp(brokerId);
  // Shared OAuth dir for multi-broker gateway (e.g. Quantplay: Angel One / Kotak / Alice Blue / Shoonya)
  const key = spec?.authGroup || brokerId || 'custom';
  const safeId = String(key).replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = path.join(getBaseDir(), 'mcp-auth', safeId);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    return path.join(os.tmpdir(), `pulseflow-mcp-${safeId}`);
  }
  return dir;
}

function killProcessTree(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      proc.kill();
    }
  } catch {
    // ignore already-exited process
  }
}

const MARKET_TOOL_NAME_RE = /(market|quote|ltp|price|hist|candle|ohlc|option.?chain|chain|intraday|ticker|feed)/i;
const NON_MARKET_NAME_RE = /(order|trade|position|holding|margin|fund|mutual|profile|login|logout|alert|gtt|portfolio|research)/i;

export function evaluateToolCapabilities(tools) {
  const list = Array.isArray(tools) ? tools : [];
  const marketNames = list
    .map((t) => String(t?.name || ''))
    .filter((n) => MARKET_TOOL_NAME_RE.test(n) && !NON_MARKET_NAME_RE.test(n));
  const hasMarketDataTools = marketNames.length > 0;
  const hasOptionChainTool = marketNames.some((n) => n === 'market' || /option.?chain|chain/i.test(n));
  const hasQuoteTool = marketNames.some((n) => n === 'market' || /quote|ltp|price|ticker/i.test(n));
  const hasHistoryTool = marketNames.some((n) => n === 'market' || /hist|candle|ohlc|intraday/i.test(n));
  const hasLoginTool = list.some((t) => /^login$/i.test(String(t?.name || '')));
  return { hasMarketDataTools, hasOptionChainTool, hasQuoteTool, hasHistoryTool, hasLoginTool };
}

function summarizeMcpError(raw, brokerName) {
  const s = String(raw || `${brokerName} connection failed`).replace(/\s+/g, ' ').trim();
  if (s.includes("kind: 'metadata'") || s.includes('issuer')) {
    return `${brokerName} OAuth metadata mismatch (${s.match(/expected: '[^']+'.*received: '[^']+'/)?.[0] || 'issuer mismatch'}).`;
  }
  if (s.includes('timeout (initialize)')) {
    return `${brokerName} browser login timed out after 3 min. Click Login again and complete authorization in the browser tab.`;
  }
  return s.slice(0, 220);
}

function parseMaybeJson(text) {
  if (!text || typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class UniversalMcpClient {
  constructor() {
    this.activeBrokerId = 'zerodha-kite';
    this.customConfigs = {}; // brokerId -> { transport, url, command, authHeader }
    this.proc = null;
    this.procBrokerId = null;
    this.ready = false;
    this.initPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.tools = [];
    this.lastError = null;
    this.lastAuthUrl = null;
    this.lastOptionChainTool = null;
    this.expiryCache = new Map();
    this.loadConfig();
  }

  loadConfig() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        if (raw?.activeBrokerId && findBrokerMcp(raw.activeBrokerId)) {
          this.activeBrokerId = raw.activeBrokerId;
        }
        if (raw?.customConfigs && typeof raw.customConfigs === 'object') {
          this.customConfigs = raw.customConfigs;
          // Clean up stale unpinned official overrides on startup (e.g. old Groww stdio entry)
          let cleaned = false;
          for (const [id] of Object.entries(this.customConfigs)) {
            const eff = this.getEffectiveConfig(id);
            if (eff && eff.broker.mcpRemotePkg && !eff.hasOverride) {
              delete this.customConfigs[id];
              cleaned = true;
            }
          }
          if (cleaned) this.saveConfig();
        }
      }
    } catch {
      // ignore corrupt config
    }
  }

  saveConfig() {
    try {
      const stripped = {};
      // Never leak raw authHeader back in public API responses, persist only when user set it on local AppData
      for (const [k, v] of Object.entries(this.customConfigs)) {
        stripped[k] = {
          transport: v.transport,
          url: v.url || '',
          command: v.command || '',
          authHeader: v.authHeader || '',
        };
      }
      fs.writeFileSync(
        CONFIG_FILE,
        JSON.stringify({ activeBrokerId: this.activeBrokerId, customConfigs: stripped }, null, 2),
        'utf8'
      );
    } catch {
      // ignore fs errors
    }
  }

  getActiveBroker() {
    return findBrokerMcp(this.activeBrokerId) || BROKER_MCPS[0];
  }

  getEffectiveConfig(brokerId = this.activeBrokerId) {
    const spec = findBrokerMcp(brokerId);
    if (!spec) return null;
    const saved = this.customConfigs[brokerId] || {};
    // Auto-ignore stale unpinned `npx mcp-remote <defaultUrl>` overrides saved before v1.7.3 so official mcpRemotePkg pins (e.g. Groww) always apply
    const isStaleOfficialOverride =
      Boolean(spec.mcpRemotePkg && spec.defaultUrl && saved.transport === 'stdio') &&
      new RegExp(`^npx(\\.cmd)?\\s+(-y\\s+)?mcp-remote\\s+${spec.defaultUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`, 'i').test(
        String(saved.command || '').trim()
      );
    const activeSaved = isStaleOfficialOverride ? {} : saved;
    const transport = activeSaved.transport || spec.transport || 'remote-http';
    const url = activeSaved.url || spec.defaultUrl || '';
    const command = activeSaved.command || spec.defaultCommand || '';
    const authHeader = activeSaved.authHeader || '';
    return {
      broker: spec,
      transport,
      url,
      command,
      hasAuthHeader: Boolean(authHeader),
      authHeader,
      hasOverride: !isStaleOfficialOverride && Boolean(saved.url || saved.command),
    };
  }

  listBrokers() {
    return BROKER_MCPS.map((b) => {
      const eff = this.getEffectiveConfig(b.id);
      return {
        id: b.id,
        name: b.name,
        shortName: b.shortName,
        vendor: b.vendor,
        status: b.status,
        builtin: b.builtin,
        supportsMCX: b.supportsMCX,
        supportsOptions: b.supportsOptions,
        transport: eff.transport,
        authGroup: b.authGroup || null,
        url: eff.url,
        command: eff.command,
        hasAuthHeader: eff.hasAuthHeader,
        hasOverride: eff.hasOverride,
        docsUrl: b.docsUrl,
        note: b.note,
      };
    });
  }

  selectBroker(brokerId, overrideConfig = null) {
    const spec = findBrokerMcp(brokerId);
    if (!spec) return { ok: false, error: `Unknown broker MCP: ${brokerId}` };

    if (overrideConfig && overrideConfig.resetDefault) {
      delete this.customConfigs[brokerId];
    } else if (overrideConfig && !spec.builtin) {
      const checked = validateMcpConfig({
        transport: overrideConfig.transport || spec.transport,
        url: overrideConfig.url ?? spec.defaultUrl,
        command: overrideConfig.command ?? spec.defaultCommand,
        authHeader: overrideConfig.authHeader ?? this.customConfigs[brokerId]?.authHeader ?? '',
      });
      if (!checked.ok) return checked;
      this.customConfigs[brokerId] = {
        transport: checked.transport,
        url: checked.url,
        command: checked.command,
        authHeader: checked.authHeader,
      };
    }

    if (this.procBrokerId && this.procBrokerId !== brokerId) {
      this.stop();
    }
    this.activeBrokerId = brokerId;
    this.saveConfig();
    return { ok: true, activeBroker: this.getActiveBroker(), status: this.getStatusSync() };
  }

  getStatusSync() {
    const eff = this.getEffectiveConfig();
    const isBuiltin = Boolean(eff?.broker?.builtin);
    const activeTools = this.procBrokerId === this.activeBrokerId ? this.tools : [];
    const caps = evaluateToolCapabilities(activeTools);
    const marketDataWarning =
      !isBuiltin && this.ready && !caps.hasMarketDataTools
        ? `${eff.broker.name}: no live market quotes, candles, or option chain tools detected.`
        : !isBuiltin && this.ready && caps.hasMarketDataTools && !caps.hasOptionChainTool
          ? `${eff.broker.name} has live quote/market tools, but no option chain tool — showing real NSE/BSE chart alongside it.`
          : null;
    return {
      ok: true,
      activeBrokerId: this.activeBrokerId,
      activeBroker: eff?.broker || BROKER_MCPS[0],
      builtin: isBuiltin,
      connected: isBuiltin ? false : this.ready && this.procBrokerId === this.activeBrokerId,
      configured: isBuiltin || Boolean(eff?.url || eff?.command),
      transport: eff?.transport || 'remote-http',
      url: eff?.url || '',
      command: eff?.command || '',
      hasAuthHeader: Boolean(eff?.hasAuthHeader),
      tools: activeTools.map((t) => t.name),
      hasMarketDataTools: isBuiltin ? true : caps.hasMarketDataTools,
      hasOptionChainTool: isBuiltin ? true : caps.hasOptionChainTool,
      hasQuoteTool: isBuiltin ? true : caps.hasQuoteTool,
      hasHistoryTool: isBuiltin ? true : caps.hasHistoryTool,
      hasLoginTool: caps.hasLoginTool,
      optionChainTool: this.lastOptionChainTool,
      authUrl: this.lastAuthUrl,
      marketDataWarning,
      lastError: this.lastError,
    };
  }

  rawRequest(method, params, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.proc.killed) return reject(new Error('Broker MCP process is not running'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Broker MCP timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async connect(brokerId = this.activeBrokerId, overrideConfig = null) {
    const sel = this.selectBroker(brokerId, overrideConfig);
    if (!sel.ok) return sel;

    const eff = this.getEffectiveConfig(brokerId);
    if (eff.broker.builtin) {
      return { ok: true, builtin: true, activeBrokerId: brokerId, message: 'Use Kite login button below.' };
    }

    const validated = validateMcpConfig(eff);
    if (!validated.ok) return validated;

    this.stop();
    this.procBrokerId = brokerId;

    this.initPromise = new Promise((resolve, reject) => {
      const authDir = getBrokerAuthDir(brokerId);
      const env = { ...process.env, MCP_REMOTE_CONFIG_DIR: authDir };
      let bin;
      let args;

      if (validated.transport === 'remote-http') {
        bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
        const remotePkg = eff.broker.mcpRemotePkg || 'mcp-remote';
        // Omit --silent so we can capture the real OAuth login URL and surface a clickable fallback link in UI
        args = ['-y', remotePkg, validated.url];
        if (validated.authHeader) {
          args.push('--header', process.platform === 'win32' ? `"Authorization:${validated.authHeader}"` : `Authorization:${validated.authHeader}`);
        }
      } else {
        bin = validated.args[0];
        if (process.platform === 'win32' && bin === 'npx') bin = 'npx.cmd';
        args = validated.args.slice(1);
      }

      const useShell = process.platform === 'win32' && /\.cmd$/i.test(bin);
      const proc = spawn(bin, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: useShell,
        windowsHide: true,
        env,
      });
      this.proc = proc;

      let stderrTail = '';
      this.lastAuthUrl = null;
      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        stderrTail = `${stderrTail}${text}`.slice(-900);
        if (this.proc === proc && !this.lastAuthUrl) {
          const m = stderrTail.match(/https:\/\/[^\s"'<>]+(?:oauth|authorize|login|auth)[^\s"'<>]*/i);
          if (m) this.lastAuthUrl = m[0];
        }
      });

      const rl = readline.createInterface({ input: proc.stdout, terminal: false });
      rl.on('line', (line) => {
        if (this.proc !== proc) return;
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        try {
          const msg = JSON.parse(trimmed);
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        } catch {
          // ignore non-JSON output
        }
      });

      proc.on('exit', () => {
        if (this.proc !== proc) return;
        this.ready = false;
        this.initPromise = null;
        this.tools = [];
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error(stderrTail.trim() || `${eff.broker.name} process exited`));
        }
        this.pending.clear();
      });

      proc.on('error', (err) => {
        if (this.proc !== proc) return;
        this.lastError = err.message;
        this.ready = false;
        this.initPromise = null;
        reject(err);
      });

      this.rawRequest(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'pulseflow', version: '1.7.6' },
        },
        180_000 // Allow up to 3 minutes for interactive browser OAuth sign-in
      )
        .then(async () => {
          if (this.proc !== proc || proc.killed) {
            throw new Error(`${eff.broker.name} connection superseded`);
          }
          proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          const listed = await this.rawRequest('tools/list', {}, 15000).catch(() => ({ tools: [] }));
          if (this.proc !== proc) {
            throw new Error(`${eff.broker.name} connection superseded`);
          }
          this.tools = Array.isArray(listed?.tools) ? listed.tools : [];
          this.ready = true;
          this.lastError = null;
          this.lastAuthUrl = null;
          resolve(this.tools);
        })
        .catch((err) => {
          const cleanErr = summarizeMcpError(err?.message || stderrTail || err, eff.broker.name);
          if (this.proc === proc) {
            this.lastError = cleanErr;
            this.initPromise = null;
            this.stop();
          }
          reject(new Error(cleanErr));
        });
    });

    try {
      await this.initPromise;
      const status = this.getStatusSync();
      return {
        ...status,
        message: status.marketDataWarning
          ? `Connected to ${eff.broker.name} (${this.tools.length} account tools; no live market feed tools).`
          : `Connected to ${eff.broker.name} (${this.tools.length} tools discovered).`,
      };
    } catch (err) {
      return {
        ok: false,
        connected: false,
        activeBrokerId: brokerId,
        error: summarizeMcpError(err instanceof Error ? err.message : String(err), eff.broker.name),
      };
    }
  }

  async ensureConnected() {
    if (this.ready && this.procBrokerId === this.activeBrokerId) return;
    if (this.initPromise) {
      await this.initPromise;
      return;
    }
    const res = await this.connect(this.activeBrokerId);
    if (!res.ok || !this.ready) throw new Error(res.error || 'Broker MCP not connected.');
  }

  async callTool(name, args, timeoutMs = 16000) {
    await this.ensureConnected();
    const result = await this.rawRequest('tools/call', { name, arguments: args }, timeoutMs);
    const text = result?.content?.[0]?.text || '';
    if (result?.isError) throw new Error(text || `Tool ${name} failed`);
    return parseMaybeJson(text) ?? { raw: text };
  }

  findToolByPattern(patterns) {
    for (const pat of patterns) {
      const found = this.tools.find((t) => {
        const n = String(t?.name || '');
        return pat.test(n) && !NON_MARKET_NAME_RE.test(n);
      });
      if (found) return found;
    }
    return null;
  }

  async resolveRequiredExpiry(optionTool, payload) {
    if (payload?.expiry) return String(payload.expiry);
    const required = Array.isArray(optionTool?.inputSchema?.required) ? optionTool.inputSchema.required : [];
    const needsExpiry = required.some((k) => /^(expiry|expiry_date|expiryDate|Expiry)$/.test(String(k)));
    if (!needsExpiry) return '';

    const sym = String(payload?.symbol || payload?.underlying || 'NIFTY').toUpperCase();
    const cacheKey = `${this.activeBrokerId}:${sym}`;
    const cached = this.expiryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 5 * 60_000) return cached.expiry;

    const expTool = this.findToolByPattern([/expir/i, /option.?contract/i]);
    if (!expTool) return '';
    try {
      const expArgs = buildOptionChainArgs(expTool, {
        brokerId: this.activeBrokerId,
        symbol: sym,
        exchange: payload?.exchange || 'NFO',
      });
      const expRes = await this.callTool(expTool.name, expArgs, 12000);
      const nearest = extractNearestExpiry(expRes);
      if (nearest) this.expiryCache.set(cacheKey, { ts: Date.now(), expiry: nearest });
      return nearest;
    } catch {
      return '';
    }
  }

  /**
   * Attempts a schema-aware live market call on any connected broker MCP.
   * Reads `inputSchema.properties` via brokerOptionAdapter so FYERS, Upstox, DhanHQ,
   * Groww, Quantplay, Flattrade, and Kite-like MCPs receive the exact arguments they expect.
   */
  async callMarketAction(mode, payload = {}) {
    await this.ensureConnected();
    const marketTool = this.tools.find((t) => t.name === 'market');
    if (marketTool) {
      if (mode === 'option_chain') this.lastOptionChainTool = 'market';
      return this.callTool('market', { mode, ...payload });
    }
    if (mode === 'quote') {
      const t = this.findToolByPattern([/quote/i, /ltp/i, /price/i, /ticker/i]);
      if (!t) throw new Error(`${this.getActiveBroker().name} does not expose a quote/price tool.`);
      const props = t.inputSchema?.properties || {};
      const key = ['instruments', 'symbols', 'tickers', 'instrument_key', 'symbol'].find((k) => k in props) || 'instruments';
      const val = key === 'symbol' || key === 'instrument_key' ? payload.instruments?.[0] : payload.instruments;
      return this.callTool(t.name, { [key]: val });
    }
    if (mode === 'historical') {
      const t = this.findToolByPattern([/hist/i, /candle/i, /ohlc/i, /intraday/i]);
      if (!t) throw new Error(`${this.getActiveBroker().name} does not expose a historical candle tool.`);
      const args = buildHistoricalArgs(t, {
        brokerId: this.activeBrokerId,
        symbol: payload.symbol || payload.underlying || 'NIFTY',
        exchange: payload.exchange || 'NSE',
        tf: payload.tf || '5m',
      });
      return this.callTool(t.name, args);
    }
    if (mode === 'option_chain') {
      const t = this.findToolByPattern([/option.?chain/i, /optionchain/i, /chain/i]);
      if (!t) throw new Error(`${this.getActiveBroker().name} does not expose an option chain tool.`);
      this.lastOptionChainTool = t.name;
      const expiry = await this.resolveRequiredExpiry(t, payload);
      const args = buildOptionChainArgs(t, {
        brokerId: this.activeBrokerId,
        symbol: payload.symbol || payload.underlying || 'NIFTY',
        exchange: payload.exchange || 'NFO',
        strikeCount: payload.strikeCount || 15,
        expiry,
      });
      return this.callTool(t.name, args);
    }
    if (mode === 'search') {
      const t = this.findToolByPattern([/search/i, /instrument/i, /find/i]);
      if (!t) throw new Error(`${this.getActiveBroker().name} does not expose an instrument search tool.`);
      return this.callTool(t.name, payload);
    }
    throw new Error(`Unsupported MCP action: ${mode}`);
  }

  disconnect(clearAuth = false, brokerId = this.activeBrokerId) {
    const id = brokerId || this.activeBrokerId;
    const targetSpec = findBrokerMcp(id);
    const activeSpec = findBrokerMcp(this.procBrokerId);
    const sameGroup = Boolean(targetSpec?.authGroup && activeSpec?.authGroup === targetSpec.authGroup);
    if (this.procBrokerId === id || sameGroup) {
      this.stop();
    }
    if (clearAuth && id && id !== 'zerodha-kite') {
      if (this.customConfigs[id]?.authHeader) {
        this.customConfigs[id] = { ...this.customConfigs[id], authHeader: '' };
        this.saveConfig();
      }
      try {
        const dir = getBrokerAuthDir(id);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    const label = targetSpec?.authGroup === 'quantplay'
      ? 'shared Quantplay login (Angel One / Kotak Neo / Alice Blue / Shoonya)'
      : targetSpec?.shortName || 'broker MCP';
    return { ok: true, connected: false, message: `Signed out of ${label}.` };
  }

  stop() {
    const oldProc = this.proc;
    this.proc = null;
    this.procBrokerId = null;
    this.ready = false;
    this.initPromise = null;
    this.tools = [];
    this.lastAuthUrl = null;
    this.lastOptionChainTool = null;
    this.expiryCache.clear();
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Broker MCP connection cancelled'));
    }
    this.pending.clear();
    killProcessTree(oldProc);
  }
}

export const universalMcpClient = new UniversalMcpClient();
process.once('exit', () => universalMcpClient.stop());
