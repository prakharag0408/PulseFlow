/**
 * Registry of verified hosted Indian broker & market-data MCP servers.
 * Every official/gateway broker ships with its live HTTPS MCP endpoint baked in
 * so the user only picks their broker and clicks Login (zero URL/command typing).
 */

export const BROKER_MCPS = [
  {
    id: 'zerodha-kite',
    name: 'Zerodha Kite MCP',
    shortName: 'Kite MCP',
    vendor: 'Zerodha',
    status: 'official',
    authMode: 'oauth',
    builtin: true,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.kite.trade/mcp',
    defaultCommand: '',
    docsUrl: 'https://github.com/zerodha/kite-mcp-server',
    note: 'Built-in Zerodha OAuth login with zero-delay NSE, BSE & MCX live quotes/candles.',
  },
  {
    id: 'dhan-mcp',
    name: 'DhanHQ MCP',
    shortName: 'Dhan MCP',
    vendor: 'Dhan',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.dhan.co/mcp',
    defaultCommand: '',
    docsUrl: 'https://dhanhq.co',
    note: 'Official Dhan OAuth MCP — just click Login and sign into your Dhan account.',
  },
  {
    id: 'upstox',
    name: 'Upstox MCP',
    shortName: 'Upstox MCP',
    vendor: 'Upstox',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.upstox.com/mcp',
    defaultCommand: '',
    docsUrl: 'https://upstox.com/developer/',
    note: 'Official Upstox OAuth MCP — click Login to authorize in your browser.',
  },
  {
    id: 'groww',
    name: 'Groww MCP',
    shortName: 'Groww MCP',
    vendor: 'Groww',
    status: 'official',
    authMode: 'oauth',
    // shortcut: Groww returns issuer 'https://groww.in' vs expected 'https://api.groww.in/', which newer mcp-remote rejects (track CVE-2026-52001 & unpin once Groww fixes metadata)
    mcpRemotePkg: 'mcp-remote@0.1.18',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.groww.in/mcp',
    defaultCommand: '',
    docsUrl: 'https://groww.in/trade-api',
    note: 'Official Groww OAuth MCP — click Login to sign into your Groww account (uses mcp-remote@0.1.18 compatibility mode for Groww OAuth).',
  },
  {
    id: 'fyers',
    name: 'FYERS MCP',
    shortName: 'FYERS MCP',
    vendor: 'FYERS',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.fyers.in/mcp',
    defaultCommand: '',
    docsUrl: 'https://myapi.fyers.in',
    note: 'Official FYERS OAuth MCP — click Login to authorize in your browser.',
  },
  {
    id: 'indmoney',
    name: 'INDmoney MCP',
    shortName: 'INDmoney MCP',
    vendor: 'INDmoney',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: false,
    supportsOptions: false,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.indmoney.com/mcp',
    defaultCommand: '',
    docsUrl: 'https://www.indmoney.com',
    note: 'Official INDmoney OAuth MCP — click Login to connect your account.',
  },
  {
    id: 'flattrade',
    name: 'Flattrade MCP',
    shortName: 'Flattrade MCP',
    vendor: 'Flattrade',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.flattrade.in/mcp',
    defaultCommand: '',
    docsUrl: 'https://pi.flattrade.in/docs',
    note: 'Official Flattrade OAuth MCP — click Login to authorize in your browser.',
  },
  {
    id: 'sharekhan',
    name: 'Sharekhan MCP',
    shortName: 'Sharekhan MCP',
    vendor: 'Sharekhan',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.sharekhan.com/mcp',
    defaultCommand: '',
    docsUrl: 'https://www.sharekhan.com',
    note: 'Official Sharekhan MCP — click Login to connect your account.',
  },
  {
    id: 'angel-one',
    name: 'Angel One SmartAPI',
    shortName: 'Angel One',
    vendor: 'Angel One (via Quantplay)',
    status: 'gateway',
    authMode: 'oauth',
    authGroup: 'quantplay',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.quantplay.tech/mcp',
    defaultCommand: '',
    docsUrl: 'https://quantplay.tech',
    note: 'Angel One has no direct hosted MCP, so Login opens Quantplay Connect (free read-only gateway for quotes & option chains) — link Angel One once inside Quantplay.',
  },
  {
    id: 'kotak-neo',
    name: 'Kotak Neo',
    shortName: 'Kotak Neo',
    vendor: 'Kotak Securities (via Quantplay)',
    status: 'gateway',
    authMode: 'oauth',
    authGroup: 'quantplay',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.quantplay.tech/mcp',
    defaultCommand: '',
    docsUrl: 'https://quantplay.tech',
    note: 'Kotak Neo has no direct hosted MCP, so Login opens Quantplay Connect (free read-only gateway for quotes & option chains) — shares one login across Angel/Kotak/Alice/Shoonya.',
  },
  {
    id: 'alice-blue',
    name: 'Alice Blue ANT',
    shortName: 'Alice Blue',
    vendor: 'Alice Blue (via Quantplay)',
    status: 'gateway',
    authMode: 'oauth',
    authGroup: 'quantplay',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.quantplay.tech/mcp',
    defaultCommand: '',
    docsUrl: 'https://quantplay.tech',
    note: 'Alice Blue has no direct hosted MCP, so Login opens Quantplay Connect (free read-only gateway for quotes & option chains) — shares one login across Angel/Kotak/Alice/Shoonya.',
  },
  {
    id: 'shoonya',
    name: 'Shoonya (Finvasia)',
    shortName: 'Shoonya',
    vendor: 'Finvasia (via Quantplay)',
    status: 'gateway',
    authMode: 'oauth',
    authGroup: 'quantplay',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.quantplay.tech/mcp',
    defaultCommand: '',
    docsUrl: 'https://quantplay.tech',
    note: 'Shoonya has no direct hosted MCP, so Login opens Quantplay Connect (free read-only gateway for quotes & option chains) — shares one login across Angel/Kotak/Alice/Shoonya.',
  },
  {
    id: 'indianapi',
    name: 'IndianAPI Market Data MCP',
    shortName: 'IndianAPI',
    vendor: 'IndianAPI',
    status: 'official',
    authMode: 'oauth',
    builtin: false,
    supportsMCX: false,
    supportsOptions: false,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.indianapi.in/mcp',
    defaultCommand: '',
    docsUrl: 'https://indianapi.in',
    note: 'Official read-only NSE/BSE market data MCP — click Login to sign in.',
  },
  {
    id: 'custom',
    name: 'Custom Broker MCP (Advanced)',
    shortName: 'Custom MCP',
    vendor: 'Any Provider',
    status: 'custom',
    authMode: 'custom',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://modelcontextprotocol.io',
    note: 'Optional: connect any self-hosted or newly launched broker MCP URL / local stdio command.',
  },
];

export function findBrokerMcp(id) {
  return BROKER_MCPS.find((b) => b.id === id) || null;
}

const PRIVATE_HOST_RE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[(::|::1|::ffff:|fc|fd|fe[89ab]))/i;

/**
 * Validates user-provided MCP endpoints against SSRF and command injection.
 * Allows remote HTTPS URLs (rejecting plain HTTP & private/metadata IPs incl. IPv6)
 * or clean single-binary stdio args without shell metacharacters.
 */
export function validateMcpConfig({ transport = 'remote-http', url = '', command = '', authHeader = '' }) {
  const mode = transport === 'stdio' ? 'stdio' : 'remote-http';
  const cleanHeader = String(authHeader || '').trim();
  if (cleanHeader && /[\r\n\0;|&`$<>()%^"]/.test(cleanHeader)) {
    return { ok: false, error: 'Auth header contains invalid control or shell characters.' };
  }

  if (mode === 'remote-http') {
    const raw = String(url || '').trim();
    if (!raw) return { ok: false, error: 'Enter the broker MCP HTTPS URL.' };
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return { ok: false, error: 'Invalid MCP URL format.' };
    }
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: 'Remote MCP URL must start with https://.' };
    }
    if (PRIVATE_HOST_RE.test(parsed.hostname)) {
      return { ok: false, error: 'Private/loopback hosts are blocked for remote HTTPS MCP URLs. Use Local stdio for local servers.' };
    }
    if (/[&%^!"<>()|;`$]/.test(parsed.toString())) {
      return { ok: false, error: 'Remote MCP URL contains unsafe query or shell characters.' };
    }
    return { ok: true, transport: mode, url: parsed.toString(), command: '', authHeader: cleanHeader };
  }

  const cmd = String(command || '').trim();
  if (!cmd) return { ok: false, error: 'Enter the local MCP command (e.g. npx -y @broker/mcp-server).' };
  if (/[;&|`$<>()%^"\r\n\0]/.test(cmd)) {
    return { ok: false, error: 'Local command cannot include shell chaining, quotes, expansion, or redirection characters.' };
  }
  const tokens = cmd.split(/\s+/).filter(Boolean);
  if (!tokens.length) return { ok: false, error: 'Invalid local command.' };
  const bin = tokens[0].toLowerCase().replace(/\.exe$|\.cmd$/i, '');
  const allowedBins = new Set(['npx', 'node', 'python', 'python3', 'py', 'uv', 'uvx', 'deno', 'bun']);
  if (!allowedBins.has(bin)) {
    return { ok: false, error: `Command must start with one of: ${[...allowedBins].join(', ')}.` };
  }
  return { ok: true, transport: mode, url: '', command: cmd, args: tokens, authHeader: '' };
}
