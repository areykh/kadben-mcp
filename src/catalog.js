// The tool list: src/site.json `tools` of the site repo, English names from
// src/i18n/en/tools/<id>.json (or the older single src/i18n/en.json).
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
    });
  }
  return tools;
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
