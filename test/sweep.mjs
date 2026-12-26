// Every tool once with its own "Try a sample" button through MCP: which
// tools give a result (file or text) through the generic runner.
// Run: node test/sweep.mjs [id,id,...] > sweep.tsv   (all tools: about 25 min)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'kadben-sweep-'));
const client = new Client({ name: 'kadben-sweep', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'server.js')], env: { KADBEN_DOCS: join(ROOT, '../tool-site-converters/docs'), ...process.env } }));
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
  return { isError: !!r.isError, text: r.content[0].text };
};
const only = process.argv[2]?.split(',');
const tools = JSON.parse((await call('list_tools', {})).text).filter((t) => !only || only.includes(t.id));
console.log(['id', 'input', 'sample', 'outcome', 'files', 'text_chars', 'seconds', 'note'].join('\t'));
for (const t of tools) {
  const t0 = Date.now();
  const d = await call('describe_tool', { id: t.id });
  const sample = d.isError ? null : JSON.parse(d.text).buttons.find((b) => b.id.endsWith('sample') && b.visible)?.id;
  const r = await call('run_tool', { id: t.id, actions: sample ? [sample] : [], out_dir: join(work, t.id), timeout_s: 90 });
  let outcome = 'error', files = 0, chars = 0, note = '';
  if (!r.isError || r.text.startsWith('{')) {
    const j = JSON.parse(r.text);
    files = j.files.length;
    chars = j.texts.reduce((n, x) => n + x.text.length, 0);
    outcome = files ? 'file' : chars ? 'text' : 'nothing';
    note = (j.errors[0] || j.page_errors[0] || '').slice(0, 120);
  } else note = r.text.slice(0, 120);
  console.log([t.id, t.input, sample || '-', outcome, files, chars, ((Date.now() - t0) / 1000).toFixed(1), note.replace(/\s+/g, ' ')].join('\t'));
}
await client.close();
rmSync(work, { recursive: true, force: true });
