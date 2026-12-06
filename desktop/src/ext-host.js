// O "navegador" das extensões no processo main: serve os arquivos (pihext://), guarda o
// storage.local em disco, roteia runtime/tabs.sendMessage entre conta, popup e background,
// e faz o fetch das extensões fora da CSP da página.
'use strict';
const { protocol, ipcMain, BrowserWindow, WebContentsView, webFrameMain, shell, app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEME = 'pihext';
const NO_RECEIVER = 'Could not establish connection. Receiving end does not exist.';
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.webp': 'image/webp', '.woff2': 'font/woff2',
};

function registerSchemePrivileges() {
  protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, allowServiceWorkers: false },
  }]);
}

class ExtStorage {
  constructor(file) {
    this.file = file;
    this.timer = null;
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.data = {}; }
  }
  get(keys) {
    const d = this.data;
    if (keys == null) return structuredClone(d);
    if (typeof keys === 'string') keys = [keys];
    if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in d).map((k) => [k, structuredClone(d[k])]));
    return Object.fromEntries(Object.entries(keys).map(([k, def]) => [k, k in d ? structuredClone(d[k]) : def]));
  }
  set(items) {
    const changes = {};
    for (const [k, v] of Object.entries(items || {})) {
      if (v === undefined) continue;
      if (k in this.data && JSON.stringify(this.data[k]) === JSON.stringify(v)) continue; // igual: nada a salvar/avisar
      changes[k] = { oldValue: this.data[k], newValue: v };
      this.data[k] = v;
    }
    if (Object.keys(changes).length) this.save();
    return changes;
  }
  remove(keys) {
    const changes = {};
    for (const k of [].concat(keys || [])) {
      if (!(k in this.data)) continue;
      changes[k] = { oldValue: this.data[k] };
      delete this.data[k];
    }
    this.save();
    return changes;
  }
  clear() { return this.remove(Object.keys(this.data)); }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }
  flush() {
    clearTimeout(this.timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

class ExtHost {
  /**
   * @param {object} o
   * @param {string} o.root     pasta com extensions/ e build/
   * @param {object} o.accounts { tabFor(id), allTabs(), accountForWebContents(wc) }
   */
  constructor({ root, accounts }) {
    this.root = root;
    this.accounts = accounts;
    this.plan = JSON.parse(fs.readFileSync(path.join(root, 'build', 'plan.json'), 'utf8'));
    this.exts = new Map(this.plan.map((e) => [e.extId, e]));
    this.manifests = new Map(this.plan.map((e) => [e.extId, JSON.parse(fs.readFileSync(path.join(root, e.dir, 'manifest.json'), 'utf8').replace(/^﻿/, ''))]));
    this.storages = new Map();
    this.contexts = new Map(); // `${wcId}|${extId}` -> { wc, extId, role, accountId }
    this.extPages = new Map(); // wcId -> { extId, role, accountId }
    this.pending = new Map();
    this.mainCode = this.loadMainCode();
    this.backgrounds = [];
  }

  extDir(extId) { return path.join(this.root, this.exts.get(extId).dir); }
  preloadPath(name) { return path.join(this.root, 'build', name); }

  loadMainCode() {
    const out = {};
    for (const ext of this.plan) {
      for (const s of ext.scripts) {
        if (s.world !== 'MAIN') continue;
        for (const f of s.js) out[`${ext.extId}|${f}`] = fs.readFileSync(path.join(this.root, ext.dir, f), 'utf8').replace(/^﻿/, '');
      }
    }
    return out;
  }

  storage(extId) {
    if (!this.storages.has(extId)) {
      this.storages.set(extId, new ExtStorage(path.join(app.getPath('userData'), 'ext-storage', `${extId}.json`)));
    }
    return this.storages.get(extId);
  }

  flush() { for (const s of this.storages.values()) try { s.flush(); } catch (e) { console.error(e); } }

  // ---- protocolo pihext:// --------------------------------------------------------------
  serveProtocol(ses) {
    ses.protocol.handle(SCHEME, async (req) => {
      const u = new URL(req.url);
      const extId = u.hostname;
      if (!this.exts.has(extId)) return new Response('not found', { status: 404 });
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      if (rel === '__pih_background.html') {
        const scripts = this.exts.get(extId).background.map((f) => `<script src="/${f}"></script>`).join('');
        return new Response(`<!doctype html><meta charset="utf-8">${scripts}`, { headers: { 'content-type': 'text/html' } });
      }
      const base = this.extDir(extId);
      const file = path.resolve(base, rel);
      if (!file.startsWith(base + path.sep) || !fs.existsSync(file)) return new Response('not found', { status: 404 });
      return new Response(fs.readFileSync(file), { headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' } });
    });
  }

  // ---- páginas de extensão (popup / background) --------------------------------------------
  createExtPageView({ extId, page, role, accountId }) {
    const view = new WebContentsView({
      webPreferences: {
        preload: this.preloadPath('desktop-extpage-preload.js'),
        contextIsolation: false, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
      },
    });
    this.attachExtPage(view.webContents, { extId, role, accountId });
    view.webContents.loadURL(`${SCHEME}://${extId}/${page}`);
    return view;
  }

  attachExtPage(wc, { extId, role, accountId }) {
    this.extPages.set(wc.id, { extId, role, accountId });
    // Só vira destino de mensagens depois do load, quando popup.js/background.js já registraram
    // os ouvintes (no navegador o background está sempre pronto antes dos content scripts).
    const key = `${wc.id}|${extId}`;
    wc.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) this.contexts.delete(key); });
    wc.on('did-finish-load', () => this.contexts.set(key, { wc, extId, role, accountId }));
    wc.once('destroyed', () => this.dropWebContents(wc.id));
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    // Content scripts dentro de iframes da página da extensão (ex.: o guia de hunts no popup).
    wc.on('did-frame-finish-load', (_e, isMainFrame, processId, routingId) => {
      if (isMainFrame) return;
      const frame = webFrameMain.fromId(processId, routingId);
      if (frame) this.injectIntoFrame(frame);
    });
  }

  injectIntoFrame(frame) {
    const url = frame.url;
    for (const ext of this.plan) {
      for (const s of ext.scripts) {
        const hit = s.matches.some((re) => new RegExp(re).test(url)) && !s.excludeMatches.some((re) => new RegExp(re).test(url));
        if (!hit) continue;
        for (const f of s.js) {
          const code = fs.readFileSync(path.join(this.root, ext.dir, f), 'utf8');
          frame.executeJavaScript(`(function(){\n${code}\n})();\n//# sourceURL=${SCHEME}://${ext.extId}/${f}`).catch((e) => console.warn('[pih] frame', f, e.message));
        }
      }
    }
  }

  startBackgrounds() {
    for (const ext of this.plan) {
      if (!ext.background.length) continue;
      const win = new BrowserWindow({
        show: false,
        webPreferences: { preload: this.preloadPath('desktop-extpage-preload.js'), contextIsolation: false, sandbox: true, backgroundThrottling: false },
      });
      this.attachExtPage(win.webContents, { extId: ext.extId, role: 'background', accountId: null });
      win.loadURL(`${SCHEME}://${ext.extId}/__pih_background.html`);
      this.backgrounds.push(win);
    }
  }

  // ---- contas -----------------------------------------------------------------------------
  attachAccount(wc) {
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.dropWebContents(wc.id, 'content');
    });
    wc.once('destroyed', () => this.dropWebContents(wc.id));
  }

  dropWebContents(wcId, onlyRole) {
    for (const [key, ctx] of this.contexts) {
      if (ctx.wc.id === wcId && (!onlyRole || ctx.role === onlyRole)) this.contexts.delete(key);
    }
    if (!onlyRole) this.extPages.delete(wcId);
  }

  // ---- IPC --------------------------------------------------------------------------------
  installIpc() {
    ipcMain.on('pih:frame-init', (e, { isTop }) => {
      const accountId = this.accounts.accountForWebContents(e.sender);
      e.returnValue = accountId == null || !isTop ? { enabled: false } : { enabled: true, mainCode: this.mainCode, platformOs: process.platform === 'win32' ? 'win' : process.platform };
    });
    ipcMain.on('pih:extpage-init', (e) => {
      const page = this.extPages.get(e.sender.id);
      e.returnValue = page ? { ...page, manifest: this.manifests.get(page.extId), platformOs: process.platform === 'win32' ? 'win' : process.platform } : null;
    });
    ipcMain.handle('pih:call', (e, method, args) => this.handle(e.sender, method, args || {}));
  }

  callerOf(wc, extId) {
    const ctx = this.contexts.get(`${wc.id}|${extId}`);
    if (ctx) return ctx;
    const page = this.extPages.get(wc.id);
    if (page && page.extId === extId) return { wc, ...page };
    const accountId = this.accounts.accountForWebContents(wc);
    return { wc, extId, role: accountId != null ? 'content' : 'unknown', accountId };
  }

  senderFor(ctx) {
    const url = ctx.wc.getURL();
    if (ctx.role === 'content') return { id: ctx.extId, url, origin: safeOrigin(url), frameId: 0, tab: this.accounts.tabFor(ctx.accountId) };
    return { id: ctx.extId, url, origin: `${SCHEME}://${ctx.extId}` };
  }

  async handle(wc, method, args) {
    const { extId } = args;
    if (!this.exts.has(extId)) throw new Error(`extensão desconhecida: ${extId}`);
    const caller = this.callerOf(wc, extId);
    switch (method) {
      case 'ctx.register':
        if (caller.role === 'content') this.contexts.set(`${wc.id}|${extId}`, { wc, extId, role: 'content', accountId: caller.accountId });
        return true;
      case 'storage.get': return this.storage(extId).get(args.keys);
      case 'storage.set': return this.broadcastChanges(extId, this.storage(extId).set(args.items));
      case 'storage.remove': return this.broadcastChanges(extId, this.storage(extId).remove(args.keys));
      case 'storage.clear': return this.broadcastChanges(extId, this.storage(extId).clear());
      case 'runtime.sendMessage': {
        await this.waitForBackground(extId);
        const targets = [...this.contexts.values()].filter((c) => c.extId === extId && (c.role === 'background' || c.role === 'popup') && c.wc.id !== wc.id && !c.wc.isDestroyed());
        if (!targets.length) return { error: NO_RECEIVER };
        return this.firstResponse(targets, args.msg, this.senderFor(caller));
      }
      case 'tabs.sendMessage': {
        const target = [...this.contexts.values()].find((c) => c.extId === extId && c.role === 'content' && c.accountId === args.tabId && !c.wc.isDestroyed());
        if (!target) return { error: NO_RECEIVER };
        return this.firstResponse([target], args.msg, this.senderFor(caller));
      }
      case 'tabs.query': {
        let tabs = caller.role === 'popup' && caller.accountId != null ? [this.accounts.tabFor(caller.accountId)] : this.accounts.allTabs();
        const q = args.query || {};
        if (q.url) {
          const pats = [].concat(q.url).map(globToRegex);
          tabs = tabs.filter((t) => pats.some((re) => re.test(t.url)));
        }
        if (q.active === true && caller.role !== 'popup') tabs = tabs.filter((t) => t.active);
        return tabs;
      }
      case 'tabs.get': return this.accounts.tabFor(args.tabId) || null;
      case 'tabs.create':
        if (/^https?:/.test(args.props?.url || '')) shell.openExternal(args.props.url);
        return null;
      case 'runtime.reply': {
        const p = this.pending.get(args.reqId);
        if (p) { this.pending.delete(args.reqId); clearTimeout(p.timer); p.resolve(args); }
        return true;
      }
      case 'net.fetch': return this.fetch(wc, args);
      default: throw new Error(`método não suportado: ${method}`);
    }
  }

  /** Se a extensão declara background, espera (até 10 s) ele ficar pronto antes de entregar. */
  async waitForBackground(extId) {
    if (!this.exts.get(extId).background.length) return;
    const ready = () => [...this.contexts.values()].some((c) => c.extId === extId && c.role === 'background' && !c.wc.isDestroyed());
    for (let i = 0; i < 100 && !ready(); i++) await new Promise((r) => setTimeout(r, 100));
  }

  broadcastChanges(extId, changes) {
    if (!Object.keys(changes).length) return true;
    const sent = new Set();
    for (const c of this.contexts.values()) {
      if (c.extId !== extId || c.wc.isDestroyed() || sent.has(c.wc.id)) continue;
      sent.add(c.wc.id);
      c.wc.send('pih:event', { extId, kind: 'storageChanged', changes });
    }
    return true;
  }

  deliver(ctx, msg, sender) {
    return new Promise((resolve) => {
      const reqId = crypto.randomUUID();
      const timer = setTimeout(() => { this.pending.delete(reqId); resolve({ noResponse: true }); }, 30000);
      this.pending.set(reqId, { resolve, timer });
      ctx.wc.send('pih:event', { extId: ctx.extId, kind: 'deliver', reqId, msg, sender });
    });
  }

  async firstResponse(targets, msg, sender) {
    const results = targets.map((t) => this.deliver(t, msg, sender));
    return new Promise((resolve) => {
      let left = results.length;
      for (const p of results) {
        p.then((r) => {
          if (!r.noResponse) return resolve(r.error ? { error: r.error } : { response: r.response });
          if (--left === 0) resolve({ response: undefined });
        });
      }
    });
  }

  async fetch(wc, { url, method, headers, body }) {
    try {
      if (!/^https:\/\//.test(url)) return { error: 'só https' };
      const res = await wc.session.fetch(url, { method, headers, body: body ?? undefined, credentials: 'omit', cache: 'no-store' });
      return { status: res.status, statusText: res.statusText, headers: Object.fromEntries(res.headers.entries()), body: await res.text() };
    } catch (e) {
      return { error: String(e?.message ?? e) };
    }
  }
}

function safeOrigin(url) { try { return new URL(url).origin; } catch { return ''; } }
function globToRegex(p) {
  if (p === '<all_urls>') return /^https?:/;
  const m = /^(\*|https?):\/\/([^/]*)(\/.*)$/.exec(p);
  if (!m) return /$^/;
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const host = m[2] === '*' ? '[^/]*' : m[2].startsWith('*.') ? `([^/]*\\.)?${esc(m[2].slice(2))}` : esc(m[2]);
  return new RegExp(`^${m[1] === '*' ? 'https?' : m[1]}://${host}${m[3].split('*').map(esc).join('.*')}$`);
}

module.exports = { ExtHost, registerSchemePrivileges, SCHEME };
