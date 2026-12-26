// One shared headless Chrome, started on first use and stopped on exit. Local
// mode serves the site's docs/ from 127.0.0.1; remote mode opens the live site. Each tool call gets its own
// browser context (own storage, own download folder), disposed afterwards.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};
const CHROME = process.env.KADBEN_CHROME || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

function startServer(docsDir) {
  const root = resolve(docsDir);
  const server = createServer((req, res) => {
    let path;
    try { path = resolve(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))); } catch { res.writeHead(400); res.end(); return; }
    if (path !== root && !path.startsWith(root + sep)) { res.writeHead(403); res.end(); return; }
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
    if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[extname(path)] || 'application/octet-stream' });
    res.end(readFileSync(path));
  });
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok(server));
  });
}

class Chrome {
  // allowedHost: the only host the pages may reach (127.0.0.1 or kadben.com).
  constructor(work, allowedHost) {
    if (!CHROME) throw new Error('Chrome not found (set KADBEN_CHROME)');
    // All traffic except allowedHost goes to a dead proxy port and every other
    // name resolves to nothing, so the pages cannot reach any other host (IP
    // literals and workers included); <-loopback> removes Chrome's implicit
    // proxy bypass for localhost; WebRTC may not use UDP outside the proxy.
    const bypass = allowedHost === '127.0.0.1' ? '127.0.0.1' : `${allowedHost};<-loopback>`;
    this.proc = spawn(CHROME, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${join(work, 'profile')}`,
      '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
      '--disable-sync', '--disable-component-update', '--mute-audio', '--proxy-server=http://127.0.0.1:9', `--proxy-bypass-list=${bypass}`,
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${allowedHost}`, '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', 'about:blank'],
    // Chrome's own temporary folders go into the work folder, removed on close.
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, TMPDIR: join(work, 'tmp') } });
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.dead = null;
    let buf = '';
    this.proc.stdio[4].on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\0')) !== -1) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        const waiter = msg.id && this.pending.get(msg.id);
        if (waiter) {
          this.pending.delete(msg.id);
          if (msg.error) waiter.reject(new Error(msg.error.message)); else waiter.resolve(msg.result);
        } else {
          for (const l of this.listeners) l(msg);
        }
      }
    });
    this.proc.stdio[3].on('error', () => {});
    this.proc.on('exit', () => {
      this.dead = new Error('Chrome exited');
      for (const w of this.pending.values()) w.reject(this.dead);
      this.pending.clear();
    });
  }

  send(method, params = {}, sessionId) {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    this.proc.stdio[3].write(JSON.stringify(msg) + '\0');
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  kill() { try { process.kill(-this.proc.pid, 'SIGKILL'); } catch {} }
}

export class Browser {
  // site: { docsDir } (local) or { origin } (remote, e.g. https://kadben.com).
  constructor({ docsDir, origin }) {
    this.docsDir = docsDir;
    this.remoteOrigin = origin;
    this.started = null;
  }

  start() {
    if (!this.started || this.chrome?.dead) {
      this.started = (async () => {
        this.close();
        this.work = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'kadben-mcp-'));
        mkdirSync(join(this.work, 'tmp'));
        if (this.remoteOrigin) {
          this.origin = this.remoteOrigin;
        } else {
          this.server = await startServer(this.docsDir);
          this.origin = `http://127.0.0.1:${this.server.address().port}`;
        }
        this.chrome = new Chrome(this.work, new URL(this.origin).hostname);
        await this.chrome.send('Browser.getVersion');
      })();
      this.started.catch(() => { this.started = null; });
    }
    return this.started;
  }

  // A fresh browser context with one page; downloads go to downloadDir.
  async openPage(downloadDir) {
    await this.start();
    const c = this.chrome;
    const { browserContextId } = await c.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
    if (downloadDir) await c.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, browserContextId, eventsEnabled: true });
    return new Page(c, this.origin, targetId, sessionId, browserContextId);
  }

  close() {
    this.chrome?.kill();
    this.server?.close();
    if (this.work) rmSync(this.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    this.chrome = this.server = this.work = null;
  }
}

export class Page {
  constructor(chrome, origin, targetId, sessionId, contextId) {
    Object.assign(this, { chrome, origin, targetId, sessionId, contextId });
    this.errors = [];
    this.downloads = new Map();
    this.onMessage = (m) => {
      if (m.method === 'Browser.downloadWillBegin' && m.params.frameId === targetId) {
        this.downloads.set(m.params.guid, { name: m.params.suggestedFilename, state: 'started' });
      }
      if (m.method === 'Browser.downloadProgress' && this.downloads.has(m.params.guid) && m.params.state !== 'inProgress') {
        Object.assign(this.downloads.get(m.params.guid), { state: m.params.state, path: m.params.filePath });
      }
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') this.errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    };
    chrome.listeners.add(this.onMessage);
  }

  cdp(method, params) { return this.chrome.send(method, params, this.sessionId); }

  async evaluate(expression) {
    // userGesture: Chrome holds back script-started downloads without one.
    const r = await this.cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }

  async goto(path) {
    await this.cdp('Page.enable');
    await this.cdp('Runtime.enable');
    const loaded = new Promise((ok) => {
      const l = (m) => { if (m.sessionId === this.sessionId && m.method === 'Page.loadEventFired') { this.chrome.listeners.delete(l); ok(); } };
      this.chrome.listeners.add(l);
    });
    const nav = await this.cdp('Page.navigate', { url: this.origin + path });
    if (nav.errorText) throw new Error('page did not open: ' + nav.errorText);
    await loaded;
  }

  async setFiles(selector, files) {
    const { root } = await this.cdp('DOM.getDocument', { depth: 0 });
    const { nodeId } = await this.cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) throw new Error('no file input ' + selector);
    await this.cdp('DOM.setFileInputFiles', { nodeId, files });
  }

  async close() {
    this.chrome.listeners.delete(this.onMessage);
    await this.chrome.send('Target.disposeBrowserContext', { browserContextId: this.contextId }).catch(() => {});
  }
}
