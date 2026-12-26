#!/usr/bin/env node
// kadben-mcp: an MCP server on stdio (newline-delimited JSON-RPC 2.0) that
// runs kadben.com tools from a local copy of the site in headless Chrome.
// Hand-written: three tools need initialize, ping, tools/list and tools/call
// only, and the official SDK would add 17 runtime dependencies for that.
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Browser } from './src/browser.js';
import { loadCatalog, searchCatalog } from './src/catalog.js';
import { Runner, ToolError } from './src/runner.js';

const DOCS = process.env.KADBEN_DOCS || join(homedir(), 'research/business-100/ideas/tool-site-converters/docs');
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const catalog = loadCatalog(DOCS);
const browser = new Browser(DOCS);
const runner = new Runner(browser, catalog);

const TOOLS = [
  {
    name: 'list_tools',
    description: `List the ${catalog.size} kadben.com tools (file converters and compressors, PDF, image, audio/video, calculators, text and developer tools). They run locally; files never leave this machine. Returns id, name, short description, input kind, input/output formats.`,
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words that must all appear (id, name, description, formats). Empty: all tools.' } } },
  },
  {
    name: 'describe_tool',
    description: 'Read a tool page\'s form: field ids with label, type, allowed values and defaults; file inputs (accept, multiple); buttons. Call before run_tool.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  },
  {
    name: 'run_tool',
    description: 'Run a tool: set fields, give files, wait until the page finishes, save its downloads to out_dir. Returns the texts the page shows (result, status, errors) and the saved file paths.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        files: { type: 'array', items: { type: 'string' }, description: 'Absolute paths for the page\'s first file input.' },
        fields: { type: 'object', description: '{fieldId: value} from describe_tool, set in this order. A file-input id takes an array of absolute paths.' },
        actions: { type: 'array', items: { type: 'string' }, description: 'Button ids to click after the fields (e.g. a PNG/SVG save button). A "...-go" button is pressed automatically.' },
        out_dir: { type: 'string', description: 'Absolute folder for output files; default ~/kadben-mcp-out/<timestamp>.' },
        timeout_s: { type: 'number', description: 'Default 120.' },
      },
      required: ['id'],
    },
  },
];

async function callTool(name, args = {}) {
  if (name === 'list_tools') return searchCatalog(catalog, args.query);
  if (name === 'describe_tool') return runner.describe(args.id);
  if (name === 'run_tool') return runner.run(args);
  throw new ToolError(`unknown tool: ${name}`);
}

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });

async function handle(msg) {
  const { id, method, params = {} } = msg;
  if (method === 'initialize') {
    const protocolVersion = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
    return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'kadben', version: '0.1.0' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    try {
      const out = await callTool(params.name, params.arguments);
      return text(out, !!(out?.errors?.length && !out.files?.length));
    } catch (e) {
      if (!(e instanceof ToolError)) process.stderr.write(`kadben-mcp: ${e.stack}\n`);
      return text(e instanceof ToolError ? e.message : 'internal error: ' + e.message, true);
    }
  }
  if (id === undefined) return undefined;
  throw Object.assign(new Error('method not found: ' + method), { code: -32601 });
}

const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'parse error' } }); return; }
  try {
    const result = await handle(msg);
    if (msg.id !== undefined && msg.method) send({ id: msg.id, result });
  } catch (e) {
    if (msg.id !== undefined) send({ id: msg.id, error: { code: e.code || -32603, message: e.message } });
  }
});
const stop = () => { browser.close(); process.exit(0); };
rl.on('close', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('exit', () => browser.close());
