// End-to-end: the official MCP SDK client talks to server.js over stdio and
// runs real tools on real files; every output file is checked by content.
// Run: node test/e2e.mjs   (needs Chrome, pdfinfo, ffprobe; KADBEN_DOCS optional)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser } from '../src/browser.js';
import { fixturesIn } from './fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = process.env.KADBEN_DOCS || join(ROOT, '../tool-site-converters/docs');
const work = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'kadben-e2e-'));
const fx = fixturesIn(work);
const out = (name) => join(work, 'out-' + name);

const MAGIC = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], pdf: [0x25, 0x50, 0x44, 0x46] };
const isA = (kind, path) => MAGIC[kind].every((b, i) => readFileSync(path)[i] === b);
const pdfPages = (path) => Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [path], { encoding: 'utf8' }))[1]);
const probe = (path) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name', '-of', 'json', path], { encoding: 'utf8' }));
const allText = (r) => r.texts.map((t) => t.text).join('\n');
function one(r, kind) {
  if (r.files.length !== 1) throw new Error(`expected 1 file, got ${r.files.length}: ${JSON.stringify(r).slice(0, 400)}`);
  const { path, bytes } = r.files[0];
  if (kind && !isA(kind, path)) throw new Error(`${path} is not ${kind}`);
  return { path, bytes };
}
function check(ok, msg) { if (!ok) throw new Error(msg); }

const client = new Client({ name: 'kadben-e2e', version: '1' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'server.js')], env: { ...process.env, KADBEN_DOCS: DOCS }, stderr: 'inherit' }));
async function mcp(name, args) {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
  const text = r.content[0].text;
  return { isError: !!r.isError, text, json: r.isError ? null : JSON.parse(text) };
}
const run = async (args) => {
  const r = await mcp('run_tool', args);
  if (r.isError) throw new Error('run_tool failed: ' + r.text.slice(0, 500));
  return r.json;
};

let qrPng;
const cases = [
  ['list_tools', async () => {
    const all = (await mcp('list_tools', {})).json;
    const pdf = (await mcp('list_tools', { query: 'merge pdf' })).json;
    check(all.length > 200 && pdf.some((t) => t.id === 'merge-pdf'), 'catalog');
    return `${all.length} tools; "merge pdf" → ${pdf.map((t) => t.id).join(', ')}`;
  }],
  ['compress-image PNG', async () => {
    const f = one(await run({ id: 'compress-image', files: [fx.png], out_dir: out('png') }), 'png');
    return `${readFileSync(fx.png).length} → ${f.bytes} B, PNG`;
  }],
  ['compress-image JPG q40', async () => {
    const f = one(await run({ id: 'compress-image', files: [fx.jpg], fields: { 'opt-quality': 40 }, out_dir: out('jpg') }), 'jpg');
    check(f.bytes < readFileSync(fx.jpg).length, 'JPEG not smaller');
    return `${readFileSync(fx.jpg).length} → ${f.bytes} B, JPEG`;
  }],
  ['merge-pdf', async () => {
    const f = one(await run({ id: 'merge-pdf', files: [fx.pdfA, fx.pdfB], out_dir: out('merge') }), 'pdf');
    check(pdfPages(f.path) === 2, 'pages ' + pdfPages(f.path));
    return `2 PDFs → ${f.bytes} B, pdfinfo: 2 pages`;
  }],
  ['compress-pdf', async () => {
    const f = one(await run({ id: 'compress-pdf', files: [fx.pdfA], fields: { 'opt-level': 'strong' }, out_dir: out('cpdf') }), 'pdf');
    check(pdfPages(f.path) === 1, 'pages');
    return `${f.bytes} B, pdfinfo: 1 page`;
  }],
  ['csv-to-json', async () => {
    const r = await run({ id: 'csv-to-json', fields: { paste: 'name,age\nAnn,31\nBo,7\n' }, out_dir: out('csv') });
    const data = JSON.parse(readFileSync(one(r).path, 'utf8'));
    check(JSON.stringify(data) === '[{"name":"Ann","age":31},{"name":"Bo","age":7}]', JSON.stringify(data));
    return 'JSON file parses: ' + JSON.stringify(data);
  }],
  ['json-formatter (sort keys)', async () => {
    const r = await run({ id: 'json-formatter', fields: { 'u-input': '{"b":1,"a":[1,2]}', 'opt-sort': true }, out_dir: out('jf') });
    const s = readFileSync(one(r).path, 'utf8');
    check(JSON.stringify(JSON.parse(s)) === '{"a":[1,2],"b":1}' && s.indexOf('"a"') < s.indexOf('"b"'), s);
    return 'sorted, valid JSON, ' + s.split('\n').length + ' lines';
  }],
  ['wav-to-mp3', async () => {
    const f = one(await run({ id: 'wav-to-mp3', files: [fx.wav], out_dir: out('mp3') }));
    const p = probe(f.path);
    check(p.streams[0].codec_name === 'mp3' && Math.abs(p.format.duration - 1) < 0.1, JSON.stringify(p));
    return `1 s WAV → ${f.bytes} B, ffprobe: mp3 ${Number(p.format.duration).toFixed(2)} s`;
  }],
  ['crop-video (sample, then a preset)', async () => {
    const f = one(await run({ id: 'crop-video', actions: ['k-sample', 'vf-half'], out_dir: out('crop') }));
    const v = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=codec_name,width', '-of', 'json', f.path], { encoding: 'utf8' })).streams[0];
    check(v.codec_name === 'h264' && v.width > 0, JSON.stringify(v));
    return `MP4 ${f.bytes} B, h264 ${v.width} px wide`;
  }],
  ['bmi-calculator 180 cm 81 kg', async () => {
    const r = await run({ id: 'bmi-calculator', fields: { 'bmi-cm': 180, 'bmi-kg': 81 }, out_dir: out('bmi') });
    check(/\b25(\.0)?\b/.test(allText(r)), allText(r));
    return 'text: ' + allText(r).replace(/\s+/g, ' ').slice(0, 70);
  }],
  ['age-calculator', async () => {
    const r = await run({ id: 'age-calculator', fields: { 'ag-birth': '2000-06-15', 'ag-on': '2026-12-22' }, out_dir: out('age') });
    check(/\b26\b/.test(allText(r)), allText(r));
    return 'text: ' + allText(r).replace(/\s+/g, ' ').slice(0, 70);
  }],
  ['qr-code-generator', async () => {
    const r = await run({ id: 'qr-code-generator', fields: { 'f-url-url': 'https://example.org/kadben-e2e' }, actions: ['qr-png'], out_dir: out('qr') });
    qrPng = one(r, 'png');
    return `PNG ${qrPng.bytes} B`;
  }],
  ['qr-code-reader (reads it back)', async () => {
    const r = await run({ id: 'qr-code-reader', files: [qrPng.path], out_dir: out('qrr') });
    check(allText(r).includes('https://example.org/kadben-e2e'), allText(r));
    return 'decoded the URL from the generated PNG';
  }],
  ['error: bad id', async () => {
    const r = await mcp('run_tool', { id: 'no-such-tool' });
    check(r.isError && /unknown tool id/.test(r.text), r.text);
    return r.text;
  }],
  ['error: missing file', async () => {
    const r = await mcp('run_tool', { id: 'compress-image', files: [join(work, 'missing.png')] });
    check(r.isError && /not found/.test(r.text), r.text);
    return r.text.replace(work, '<tmp>');
  }],
  ['error: unknown field', async () => {
    const r = await mcp('run_tool', { id: 'reverse-text', fields: { nope: 1 } });
    check(r.isError && /unknown field/.test(r.text), r.text);
    return r.text;
  }],
  ['error: timeout', async () => {
    const r = await mcp('run_tool', { id: 'merge-pdf', files: [fx.pdfA, fx.pdfB], timeout_s: 0.3, out_dir: out('to') });
    check(r.isError && /timed out/.test(r.text), r.text);
    return r.text;
  }],
  ['reverse-text (after the timeout)', async () => {
    const r = await run({ id: 'reverse-text', fields: { 'rt-in': 'Hello, world' }, out_dir: out('rt') });
    check(allText(r).includes('dlrow ,olleH'), allText(r));
    return 'text: dlrow ,olleH';
  }],
  ['network: only 127.0.0.1', async () => {
    const b = new Browser({ docsDir: DOCS });
    const page = await b.openPage(null);
    try {
      // CSP off, so only the network rules can block
      await page.cdp('Page.setBypassCSP', { enabled: true });
      await page.goto('/tools/reverse-text/');
      const res = await page.evaluate(`Promise.all(['https://example.com/', 'http://1.1.1.1/', 'http://[2606:4700:4700::1111]/'].map((u) =>
        fetch(u, { mode: 'no-cors' }).then(() => u + ' REACHED', () => u + ' blocked')))`);
      const local = await page.evaluate(`fetch('/tools/reverse-text/').then((r) => r.status)`);
      check(res.every((s) => s.endsWith('blocked')) && local === 200, res.join(', ') + ' local ' + local);
      return res.join('; ') + '; local 200';
    } finally { await page.close(); b.close(); }
  }],
];

let failed = 0;
for (const [name, fn] of cases) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${detail}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s): ${e.message.slice(0, 600)}`);
  }
}
await client.close();
rmSync(work, { recursive: true, force: true });
console.log(failed ? `${failed} of ${cases.length} FAILED` : `all ${cases.length} passed`);
process.exit(failed ? 1 : 0);
