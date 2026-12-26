// Remote mode (no KADBEN_DOCS): pages come from https://kadben.com and the
// browser may reach no other host. Needs Chrome and internet.
// Run: node --test test/*.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Browser } from '../src/browser.js';
import { catalogFromToolsJson } from '../src/catalog.js';
import { fixturesIn } from './fixtures.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'kadben-remote-'));
after(() => rmSync(work, { recursive: true, force: true }));

const entry = (id, urls = { en: `https://kadben.com/tools/${id}/` }) => ({
  id, name: id.toUpperCase(), description: 'd ' + id, urls, inputFormats: ['PNG'], outputFormats: ['WebP'],
  limits: { description: '', maxInputBytes: 5 * 1048576 },
});

test('tools.json becomes the catalog; a tool without an English page is marked', () => {
  const c = catalogFromToolsJson({ tools: [entry('png-to-webp'), { ...entry('uk-only', { uk: 'x' }), limits: { description: '' } }] });
  assert.deepEqual(c.get('png-to-webp'), {
    id: 'png-to-webp', name: 'PNG-TO-WEBP', short: 'd png-to-webp', keywords: '', input: null,
    in: 'PNG', out: 'WebP', formats: [], maxMB: 5, en: true,
  });
  assert.equal(c.get('uk-only').en, false);
  assert.equal(c.get('uk-only').maxMB, null);
});

test('tools.json with a bad shape or an unsafe id is refused', () => {
  assert.throws(() => catalogFromToolsJson({}), /tools\.json/);
  assert.throws(() => catalogFromToolsJson({ tools: [entry('../x')] }), /tools\.json/);
  assert.throws(() => catalogFromToolsJson({ tools: [{ ...entry('a'), name: 5 }] }), /tools\.json/);
});

test('remote browser reaches kadben.com only (CSP off, so only the network rules block)', async () => {
  const local = createServer((req, res) => res.end('local')).listen(0, '127.0.0.1');
  await new Promise((ok) => local.once('listening', ok));
  const port = local.address().port;
  const b = new Browser({ origin: 'https://kadben.com' });
  const page = await b.openPage(null);
  try {
    await page.cdp('Page.setBypassCSP', { enabled: true });
    await page.goto('/tools/reverse-text/');
    const urls = ['https://example.com/', 'https://www.kadben.com/', 'http://1.1.1.1/', 'http://[2606:4700:4700::1111]/',
      `http://127.0.0.1:${port}/`, `http://localhost:${port}/`];
    const fetched = await page.evaluate(`Promise.all(${JSON.stringify(urls)}.map((u) =>
      fetch(u, { mode: 'no-cors' }).then(() => u + ' REACHED', () => u + ' blocked')))`);
    assert.deepEqual(fetched, urls.map((u) => u + ' blocked'));
    assert.equal(await page.evaluate(`fetch('/tools.json').then((r) => r.status)`), 200);
    // Navigations are not subject to mixed-content blocking, so http:// targets are tested this way too.
    const opened = [];
    for (const url of urls) opened.push(url + ((await page.cdp('Page.navigate', { url })).errorText ? ' blocked' : ' REACHED'));
    assert.deepEqual(opened, urls.map((u) => u + ' blocked'));
  } finally {
    await page.close();
    b.close();
    local.close();
  }
});

let client;
before(async () => {
  const env = { ...process.env };
  delete env.KADBEN_DOCS;
  client = new Client({ name: 'kadben-remote-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'server.js')], env, stderr: 'inherit' }));
});
after(() => client?.close());
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 });
  assert.ok(!r.isError, r.content[0].text);
  return JSON.parse(r.content[0].text);
};

test('without KADBEN_DOCS the server lists the live catalogue', async () => {
  const all = await call('list_tools', {});
  assert.ok(all.length > 200, `${all.length} tools`);
  assert.ok((await call('list_tools', { query: 'merge pdf' })).some((t) => t.id === 'merge-pdf'));
});

test('without KADBEN_DOCS run_tool drives the live page: text and a file', async () => {
  const text = await call('run_tool', { id: 'reverse-text', fields: { 'rt-in': 'Hello, world' }, out_dir: join(work, 'rt') });
  assert.ok(text.texts.some((t) => t.text.includes('dlrow ,olleH')), JSON.stringify(text.texts));
  const fx = fixturesIn(work);
  const img = await call('run_tool', { id: 'compress-image', files: [fx.png], out_dir: join(work, 'png') });
  assert.equal(img.files.length, 1, JSON.stringify(img));
  assert.deepEqual([...readFileSync(img.files[0].path).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});
