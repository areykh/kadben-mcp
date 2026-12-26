// The tool list. Local mode: src/site.json `tools` of the site repo, English
// names from src/i18n/en/tools/<id>.json (or the older single src/i18n/en.json).
// Remote mode: the site's public catalogue <origin>/tools.json.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadCatalog(docsDir) {
  const srcDir = join(docsDir, '..', 'src');
  const site = JSON.parse(readFileSync(join(srcDir, 'site.json'), 'utf8'));
  const oldTexts = join(srcDir, 'i18n', 'en.json');
  const oldTools = existsSync(oldTexts) ? JSON.parse(readFileSync(oldTexts, 'utf8')).tools || {} : {};
  const tools = new Map();
  for (const t of site.tools) {
    const file = join(srcDir, 'i18n', 'en', 'tools', t.id + '.json');
    const text = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).tool : oldTools[t.id];
    tools.set(t.id, {
      id: t.id,
      name: text?.name || t.id,
      short: text?.short || '',
      keywords: text?.keywords || '',
      input: t.input,
      in: t.in,
      out: t.out,
      formats: t.fmt || [],
      maxMB: t.maxMB ?? null,
      en: existsSync(join(docsDir, 'tools', t.id, 'index.html')),
    });
  }
  return tools;
}

const ID = /^[a-z0-9][a-z0-9-]{0,80}$/;
const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

// tools.json comes over the network: its shape is checked before ids reach page paths.
export function catalogFromToolsJson(json) {
  if (!Array.isArray(json?.tools)) throw new Error('tools.json: no tools list');
  const tools = new Map();
  for (const t of json.tools) {
    const ok = ID.test(t?.id) && typeof t.name === 'string' && typeof t.description === 'string' && t.urls && typeof t.urls === 'object'
      && strings(t.inputFormats) && strings(t.outputFormats);
    if (!ok) throw new Error(`tools.json: bad entry ${JSON.stringify(t?.id)}`);
    const bytes = t.limits?.maxInputBytes;
    tools.set(t.id, {
      id: t.id,
      name: t.name,
      short: t.description,
      keywords: '',
      input: null,
      in: t.inputFormats.join(', '),
      out: t.outputFormats.join(', '),
      formats: [],
      maxMB: Number.isFinite(bytes) && bytes > 0 ? bytes / 1048576 : null,
      en: typeof t.urls.en === 'string',
    });
  }
  return tools;
}

export async function loadRemoteCatalog(origin) {
  const res = await fetch(origin + '/tools.json', { signal: AbortSignal.timeout(30000), redirect: 'error' });
  if (!res.ok) throw new Error(`${origin}/tools.json: HTTP ${res.status}`);
  const body = await res.text();
  if (body.length > 10e6) throw new Error(`${origin}/tools.json: too large`);
  return catalogFromToolsJson(JSON.parse(body));
}

export function searchCatalog(tools, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [];
  for (const t of tools.values()) {
    const hay = `${t.id} ${t.name} ${t.short} ${t.keywords} ${t.in} ${t.out}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) {
      rows.push({ id: t.id, name: t.name, short: t.short, input: t.input, in: t.in, out: t.out, formats: t.formats, maxMB: t.maxMB });
    }
  }
  return rows;
}
