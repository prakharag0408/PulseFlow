#!/usr/bin/env node
/**
 * Standalone NSE India MCP Server (Model Context Protocol over stdio JSON-RPC 2.0)
 * Exposes live NSE India option chain, market quotes, and indices snapshot as MCP tools.
 *
 * Add to your MCP client config:
 * {
 *   "mcpServers": {
 *     "nse-india": {
 *       "command": "node",
 *       "args": ["D:/PulseFlow/mcp/nse-mcp-server.js"]
 *     }
 *   }
 * }
 */

import readline from 'readline';
import { nseClient } from '../server/nseClient.js';

const SERVER_INFO = {
  name: 'nse-india-mcp',
  version: '1.0.0',
};

const TOOLS = [
  {
    name: 'get_option_chain',
    description:
      'Fetch live NSE India option chain for an index (NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY) or F&O equity.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'NSE symbol e.g. NIFTY, BANKNIFTY, RELIANCE' },
      },
      required: ['symbol'],
    },
  },
  {
    name: 'get_all_indices',
    description: 'Fetch live snapshot of all NSE India indices including NIFTY 50, BANK NIFTY, INDIA VIX.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_equity_quote',
    description: 'Fetch live NSE equity quote, price info, and intraday range.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'NSE stock symbol e.g. RELIANCE, HDFCBANK, DLF' },
      },
      required: ['symbol'],
    },
  },
];

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function respondError(id, code, message) {
  process.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n'
  );
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    return respond(id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'tools/list') {
    return respond(id, { tools: TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    try {
      let data;
      if (toolName === 'get_option_chain') {
        data = await nseClient.getOptionChain(args.symbol || 'NIFTY');
      } else if (toolName === 'get_all_indices') {
        data = await nseClient.getAllIndices();
      } else if (toolName === 'get_equity_quote') {
        data = await nseClient.getQuote(args.symbol || 'RELIANCE');
      } else {
        return respondError(id, -32601, `Unknown tool: ${toolName}`);
      }
      return respond(id, {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
      });
    } catch (err) {
      return respond(id, {
        isError: true,
        content: [
          {
            type: 'text',
            text: `NSE MCP Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      });
    }
  }

  if (id !== undefined) {
    respondError(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed);
    handleRequest(msg).catch((err) => {
      respondError(msg?.id ?? null, -32603, err instanceof Error ? err.message : 'Internal error');
    });
  } catch {
    respondError(null, -32700, 'Parse error');
  }
});
