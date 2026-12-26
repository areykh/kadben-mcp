// describe_tool and run_tool: open the tool's English page, read or drive
// its form, wait until the page has finished, save what it offers.
import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { call, clickButton, clickSave, collectResult, describeForm, pageState, setFields, watchMutations } from './page-scripts.js';

export class ToolError extends Error {}

const DEFAULT_MAX_MB = Number(process.env.KADBEN_MAX_MB) || 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function checkFile(path, maxMB) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new ToolError(`file path must be absolute: ${JSON.stringify(path)}`);
  let st;
  try { st = statSync(path); accessSync(path, constants.R_OK); } catch { throw new ToolError(`file not found or not readable: ${path}`); }
  if (!st.isFile()) throw new ToolError(`not a file: ${path}`);
  const limit = maxMB ?? DEFAULT_MAX_MB;
  if (st.size > limit * 1048576) throw new ToolError(`${basename(path)} is ${(st.size / 1048576).toFixed(1)} MB; this tool takes at most ${limit} MB`);
}

function checkField(f, value) {
  if (f.options) {
    if (!f.options.some((o) => o.value === String(value))) throw new ToolError(`field ${f.id}: ${JSON.stringify(value)} is not one of ${f.options.map((o) => o.value).join(', ')}`);
  } else if (f.type === 'checkbox') {
    if (typeof value !== 'boolean') throw new ToolError(`field ${f.id}: true or false expected`);
  } else if (!['string', 'number'].includes(typeof value)) {
    throw new ToolError(`field ${f.id}: a string or number expected`);
  }
}

export class Runner {
  constructor(browser, catalog) {
    this.browser = browser;
    this.catalog = catalog;
    this.forms = new Map();
  }

  tool(id) {
    const t = this.catalog.get(id);
    if (!t) throw new ToolError(`unknown tool id: ${JSON.stringify(id)} (list_tools shows the ids)`);
    // A few tools exist only in other languages; the runner opens English pages.
    if (!existsSync(join(this.browser.docsDir, 'tools', id, 'index.html'))) throw new ToolError(`${id} has no English page in the site build`);
    return t;
  }

  async withPage(downloadDir, timeoutS, work) {
    const page = await this.browser.openPage(downloadDir);
    let timer;
    const expired = new Promise((_, reject) => { timer = setTimeout(() => reject(new ToolError(`timed out after ${timeoutS} s`)), timeoutS * 1000); });
    const job = work(page);
    job.catch(() => {}); // after a timeout it fails on the closed page; nobody waits for it then
    try {
      return await Promise.race([job, expired]);
    } finally {
      clearTimeout(timer);
      await page.close();
    }
  }

  async describe(id, timeoutS = 60) {
    const t = this.tool(id);
    if (!this.forms.has(id)) {
      const form = await this.withPage(null, timeoutS, async (page) => {
        await page.goto(`/tools/${id}/`);
        return page.evaluate(call(describeForm));
      });
      this.forms.set(id, form);
    }
    const { name, short, input, maxMB } = t;
    return { id, name, short, input, in: t.in, out: t.out, maxMB, ...this.forms.get(id) };
  }

  async run({ id, files = [], fields = {}, actions = [], out_dir: outDir, timeout_s: timeoutS = 120 }) {
    const t = this.tool(id);
    if (!Array.isArray(files)) throw new ToolError('files must be an array of absolute paths');
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new ToolError('fields must be an object {fieldId: value}');
    if (!Array.isArray(actions) || actions.some((a) => typeof a !== 'string')) throw new ToolError('actions must be an array of button ids');
    if (!(timeoutS > 0 && timeoutS <= 3600)) throw new ToolError('timeout_s must be above 0 and at most 3600');
    for (const f of files) checkFile(f, t.maxMB);
    await this.describe(id);
    const form = this.forms.get(id);
    if (files.length && !form.files.length) throw new ToolError(`${id} takes no files; use fields (describe_tool shows them)`);
    const fileFields = [];
    const valueFields = [];
    for (const [key, value] of Object.entries(fields)) {
      if (form.files.some((f) => f.id === key)) {
        const list = Array.isArray(value) ? value : [value];
        for (const f of list) checkFile(f, t.maxMB);
        fileFields.push([key, list]);
        continue;
      }
      const f = form.fields.find((x) => x.id === key);
      if (!f) throw new ToolError(`unknown field ${JSON.stringify(key)} for ${id}; fields: ${form.fields.map((x) => x.id).join(', ') || 'none'}`);
      checkField(f, value);
      valueFields.push([key, value, f.type]);
    }
    for (const a of actions) if (!form.buttons.some((b) => b.id === a)) throw new ToolError(`unknown button ${JSON.stringify(a)} for ${id}`);
    if (files.length) fileFields.unshift([form.files[0].id, files]);

    const dir = outDir || join(homedir(), 'kadben-mcp-out', new Date().toISOString().replace(/[:.]/g, '-'));
    if (!isAbsolute(dir)) throw new ToolError('out_dir must be an absolute path');
    mkdirSync(dir, { recursive: true });

    return this.withPage(dir, timeoutS, async (page) => {
      await page.goto(`/tools/${id}/`);
      await page.evaluate(call(watchMutations));
      if (valueFields.length) await page.evaluate(call(setFields, valueFields));
      for (const [inputId, list] of fileFields) await page.setFiles('#' + cssId(inputId), list);
      if (actions.length) await this.settle(page, fileFields.length > 0);
      for (const [i, a] of actions.entries()) {
        // A later button often needs what the earlier one loaded (sample, then a preset).
        if (i > 0) await this.quiet(page);
        if (!(await page.evaluate(call(clickButton, a)))) throw new ToolError(`button ${a} is disabled`);
      }
      await this.settle(page, fileFields.length > 0 || actions.length > 0);
      const res = await page.evaluate(call(collectResult));
      // Downloads an action button started count; else press the page's save controls.
      if (!page.downloads.size) for (let i = 0; i < res.saves; i++) await this.save(page, i);
      while ([...page.downloads.values()].some((d) => d.state === 'started')) await sleep(100);
      const done = [...page.downloads.values()].filter((d) => d.state === 'completed');
      const files = done.map((d) => ({ path: d.path, bytes: statSync(d.path).size }));
      const errors = [...res.errors, ...[...page.downloads.values()].filter((d) => d.state === 'canceled').map((d) => `download canceled: ${d.name}`)];
      return { tool: id, texts: res.texts, errors, files, page_errors: page.errors.slice(-5) };
    });
  }

  // Waits until no Cancel button shows and the DOM has been quiet; presses a
  // go button once; ends on a result or an error, or after 5 s of quiet.
  async settle(page, needResult) {
    const started = Date.now();
    let last = -1;
    let quietSince = Date.now();
    let pressed = false;
    for (;;) {
      await sleep(150);
      const s = await page.evaluate(call(pageState));
      if (s.mutations !== last) { last = s.mutations; quietSince = Date.now(); }
      const quiet = Date.now() - quietSince;
      if (s.busy || quiet < 700) continue;
      if (s.go && !pressed) {
        pressed = true;
        await page.evaluate(call(clickButton, s.go));
        quietSince = Date.now();
        continue;
      }
      if (s.result || s.error) return;
      if (!needResult && !pressed && Date.now() - started > 1500) return;
      if (quiet > 5000) return;
    }
  }

  // Waits until the page is idle for 700 ms, without pressing anything.
  async quiet(page) {
    let last = -1;
    let quietSince = Date.now();
    for (;;) {
      await sleep(150);
      const s = await page.evaluate(call(pageState));
      if (s.mutations !== last) { last = s.mutations; quietSince = Date.now(); }
      if (!s.busy && Date.now() - quietSince >= 700) return;
    }
  }

  // Presses one save control and waits up to 5 s for its download to begin.
  async save(page, i) {
    const before = page.downloads.size;
    await page.evaluate(call(clickSave, i));
    const t0 = Date.now();
    while (page.downloads.size === before && Date.now() - t0 < 5000) await sleep(100);
  }
}

function cssId(id) { return id.replace(/[^\w-]/g, (c) => '\\' + c); }
