/**
 * Registry of Indian broker & market-data MCP servers.
 * Only verified official hosted URLs are pre-filled; other brokers accept any user-supplied
 * official/community HTTPS MCP endpoint or local stdio command without inventing URLs.
 */

export const BROKER_MCPS = [
  {
    id: 'zerodha-kite',
    name: 'Zerodha Kite MCP',
    shortName: 'Kite MCP',
    vendor: 'Zerodha',
    status: 'official',
    builtin: true,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.kite.trade/mcp',
    defaultCommand: '',
    docsUrl: 'https://github.com/zerodha/kite-mcp-server',
    note: 'Built-in default. Isolated per-user OAuth login with zero-delay NSE, BSE & MCX quotes/candles.',
  },
  {
    id: 'dhan-mcp',
    name: 'DhanHQ MCP',
    shortName: 'Dhan MCP',
    vendor: 'Dhan',
    status: 'official',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.dhan.co/mcp',
    defaultCommand: '',
    docsUrl: 'https://dhanhq.co',
    note: 'Official hosted Dhan MCP endpoint. Supports NSE, BSE & MCX commodities.',
  },
  {
    id: 'upstox',
    name: 'Upstox MCP',
    shortName: 'Upstox MCP',
    vendor: 'Upstox',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://upstox.com/developer/',
    note: 'Paste your Upstox MCP HTTPS URL or local npx/node command.',
  },
  {
    id: 'angel-one',
    name: 'Angel One SmartAPI MCP',
    shortName: 'Angel MCP',
    vendor: 'Angel One',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://smartapi.angelbroking.com',
    note: 'Connect any Angel One SmartAPI MCP server via HTTPS URL or local command.',
  },
  {
    id: 'fyers',
    name: 'Fyers MCP',
    shortName: 'Fyers MCP',
    vendor: 'Fyers',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://myapi.fyers.in',
    note: 'Connect your Fyers MCP endpoint (HTTPS URL or local command).',
  },
  {
    id: 'groww',
    name: 'Groww MCP',
    shortName: 'Groww MCP',
    vendor: 'Groww',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://groww.in/trade-api',
    note: 'Connect Groww Trade API MCP URL or local bridge command.',
  },
  {
    id: 'kotak-neo',
    name: 'Kotak Neo MCP',
    shortName: 'Kotak MCP',
    vendor: 'Kotak Securities',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://www.kotaksecurities.com/platform/kotak-neo-trade-api/',
    note: 'Connect your Kotak Neo MCP server via URL or local command.',
  },
  {
    id: '5paisa',
    name: '5paisa MCP',
    shortName: '5paisa MCP',
    vendor: '5paisa',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://www.5paisa.com/developerapi',
    note: 'Connect a 5paisa Xstream/Developer API MCP endpoint or command.',
  },
  {
    id: 'alice-blue',
    name: 'Alice Blue ANT MCP',
    shortName: 'AliceBlue MCP',
    vendor: 'Alice Blue',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://v2api.aliceblueonline.com',
    note: 'Connect Alice Blue ANT API MCP server via HTTPS URL or local command.',
  },
  {
    id: 'icici-breeze',
    name: 'ICICI Direct Breeze MCP',
    shortName: 'Breeze MCP',
    vendor: 'ICICI Direct',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: false,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://api.icicidirect.com',
    note: 'Connect ICICI Breeze MCP server via HTTPS URL or local command.',
  },
  {
    id: 'shoonya',
    name: 'Shoonya (Finvasia) MCP',
    shortName: 'Shoonya MCP',
    vendor: 'Finvasia',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://shoonya.com/api-documentation',
    note: 'Connect Shoonya Noren API MCP server (NSE, BSE, MCX).',
  },
  {
    id: 'samco',
    name: 'Samco Trade API MCP',
    shortName: 'Samco MCP',
    vendor: 'Samco',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://developers.stocknote.com',
    note: 'Connect Samco Trade API MCP endpoint or local command.',
  },
  {
    id: 'motilal-oswal',
    name: 'Motilal Oswal MCP',
    shortName: 'MOFSL MCP',
    vendor: 'Motilal Oswal',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://invest.motilaloswal.com/mo-api/',
    note: 'Connect Motilal Oswal MO API MCP endpoint or local command.',
  },
  {
    id: 'flattrade',
    name: 'Flattrade MCP',
    shortName: 'Flattrade MCP',
    vendor: 'Flattrade',
    status: 'byo-endpoint',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'stdio',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://pi.flattrade.in/docs',
    note: 'Connect Flattrade Pi API MCP endpoint or local command.',
  },
  {
    id: 'indianapi',
    name: 'IndianAPI Market Data MCP',
    shortName: 'IndianAPI MCP',
    vendor: 'IndianAPI',
    status: 'official',
    builtin: false,
    supportsMCX: false,
    supportsOptions: false,
    transport: 'remote-http',
    defaultUrl: 'https://mcp.indianapi.in/mcp',
    defaultCommand: '',
    docsUrl: 'https://indianapi.in',
    note: 'Read-only NSE/BSE market data MCP (requires IndianAPI account/API key header).',
  },
  {
    id: 'custom',
    name: 'Custom Broker MCP (Any URL / Command)',
    shortName: 'Custom MCP',
    vendor: 'Any Provider',
    status: 'custom',
    builtin: false,
    supportsMCX: true,
    supportsOptions: true,
    transport: 'remote-http',
    defaultUrl: '',
    defaultCommand: '',
    docsUrl: 'https://modelcontextprotocol.io',
    note: 'Plug in any remote HTTPS MCP URL (via mcp-remote) or local stdio MCP command.',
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
