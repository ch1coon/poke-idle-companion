'use strict';
const { app, BaseWindow, WebContentsView, session, ipcMain, shell, Menu, dialog, powerSaveBlocker } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { ExtHost, registerSchemePrivileges } = require('./ext-host');
const { autoUpdater } = require('electron-updater');

const GAME_URL = 'https://pokeidle.io/app';
const MAX_ACCOUNTS = 4;
const TOP = 42;        // barra superior do shell
const HEAD = 30;       // cabeçalho de cada conta
const GAP = 6;
const PANEL = 430;     // largura do painel do Assistente (o popup tem 410px + barra de rolagem)
const BASE_WIDTH = 1366; // largura em que o jogo fica em 100% no zoom automático

const ROOT = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..', '..');

registerSchemePrivileges();
app.setName('PokeIdle Companion');
if (!app.requestSingleInstanceLock()) app.quit();

// ---- configuração persistida ---------------------------------------------------------------
const CONFIG_FILE = () => path.join(app.getPath('userData'), 'config.json');
const defaultConfig = () => ({
  count: 4,
  layout: 'grid',
  focused: 1,
  keepAwake: false,
  bounds: { width: 1600, height: 960 },
  accounts: Array.from({ length: MAX_ACCOUNTS }, (_, i) => ({ id: i + 1, name: `Conta ${i + 1}`, muted: i > 0, zoom: 1 })),
});
let cfg;
function loadConfig() {
  const def = defaultConfig();
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
    cfg = { ...def, ...saved, accounts: def.accounts.map((a) => ({ ...a, ...(saved.accounts || []).find((s) => s.id === a.id) })) };
  } catch { cfg = def; }
  cfg.count = Math.min(MAX_ACCOUNTS, Math.max(1, Number(cfg.count) || 4));
  if (cfg.focused > cfg.count) cfg.focused = 1;
}
let saveTimer;
function saveConfig() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
    fs.writeFileSync(CONFIG_FILE(), JSON.stringify(cfg, null, 2));
  }, 300);
}

// ---- estado de janela e contas ---------------------------------------------------------------
let win, shellView, extHost, keepAwakeId = null;
const startedAt = Date.now();
const views = new Map();        // accountId -> WebContentsView
const status = new Map();       // accountId -> { title, loading, crashed }
let panel = null;               // { accountId, extId, view }
let overlayOpen = false;        // painel de configurações do shell aberto (esconde as views nativas)
let memory = { total: 0, perAccount: {} }; // MB, atualizado a cada 30 s
let update = null;              // { version, ready } quando há atualização
const preparedSessions = new Set();

const accountsApi = {
  accountForWebContents(wc) {
    for (const [id, v] of views) if (v.webContents.id === wc.id) return id;
    return null;
  },
  tabFor(id) {
    const v = views.get(id);
    if (!v) return undefined;
    const wc = v.webContents;
    return {
      id, index: id - 1, windowId: 1, active: cfg.layout === 'grid' || cfg.focused === id, highlighted: cfg.focused === id,
      url: wc.getURL(), title: wc.getTitle(), status: wc.isLoading() ? 'loading' : 'complete',
      cookieStoreId: `pih-account-${id}`, incognito: false, pinned: false, discarded: false,
    };
  },
  allTabs() { return [...views.keys()].sort().map((id) => accountsApi.tabFor(id)); },
};

function partitionFor(id) { return `persist:pokeidle-account-${id}`; }

function prepareSession(ses) {
  if (preparedSessions.has(ses)) return;
  preparedSessions.add(ses);
  // O UA padrão do Electron fica: o Turnstile (Cloudflare) do login compara o UA com os Client
  // Hints e trava com erro 600010 se o UA for "limpo". Só o login do Google, que recusa
  // navegadores embutidos, recebe um UA de Chrome comum.
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details, cb) => {
    cb({ requestHeaders: { ...details.requestHeaders, 'User-Agent': chromeUA(ses) } });
  });
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(['notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(permission)));
}

function chromeUA(ses) {
  return ses.getUserAgent().replace(/\s+Electron\/\S+/, '').replace(/\s+(pokeidle-companion|PokeIdle Companion)\/\S+/i, '');
}
function isGoogleLogin(url) { try { return new URL(url).hostname === 'accounts.google.com'; } catch { return false; } }
// Aplica o UA de Chrome só enquanto a janela/aba está no login do Google.
function followGoogleUA(wc) {
  const def = wc.session.getUserAgent();
  wc.on('did-start-navigation', ({ url, isMainFrame }) => {
    if (isMainFrame) wc.setUserAgent(isGoogleLogin(url) ? chromeUA(wc.session) : def);
  });
}

function isInAppUrl(url) {
  try {
    const h = new URL(url).hostname;
    return /(^|\.)pokeidle\.io$/.test(h) || /(^|\.)google\.com$/.test(h) || /(^|\.)discord\.com$/.test(h) || h === 'challenges.cloudflare.com';
  } catch { return false; }
}

function createAccountView(id) {
  const ses = session.fromPartition(partitionFor(id));
  prepareSession(ses);
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      preload: path.join(ROOT, 'build', 'desktop-preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, // as 4 contas continuam rodando mesmo fora de foco/escondidas
    },
  });
  view.setBackgroundColor('#0d1117');
  const wc = view.webContents;
  views.set(id, view);
  status.set(id, { title: '', loading: true, crashed: false });
  extHost.attachAccount(wc);
  followGoogleUA(wc);
  wc.on('did-create-window', (child) => followGoogleUA(child.webContents));

  const acc = cfg.accounts[id - 1];
  wc.setAudioMuted(!!acc.muted);
  wc.setWindowOpenHandler(({ url }) => {
    // Login social e afins abrem numa janela que herda a sessão (cookies) desta conta.
    if (isInAppUrl(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true } };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (!isInAppUrl(url) && /^https?:/.test(url)) { e.preventDefault(); shell.openExternal(url); }
  });
  wc.on('page-title-updated', (_e, title) => { status.get(id).title = title; pushState(); });
  wc.on('did-start-loading', () => { status.get(id).loading = true; pushState(); });
  wc.on('did-stop-loading', () => { status.get(id).loading = false; status.get(id).crashed = false; pushState(); });
  wc.on('did-finish-load', () => applyZoom(id));
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = abortado (navegação substituída)
    console.warn(`[conta ${id}] falha ao carregar ${url}: ${desc}; nova tentativa em 10s`);
    setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 10000);
  });
  wc.on('render-process-gone', (_e, details) => {
    status.get(id).crashed = true;
    pushState();
    if (details.reason !== 'clean-exit') setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 3000);
  });
  wc.on('before-input-event', (e, input) => { if (handleShortcut(input, id)) e.preventDefault(); });
  const delay = Math.max(0, (id - 1) * 4000 - (Date.now() - startedAt));
  setTimeout(() => { if (!wc.isDestroyed()) wc.loadURL(GAME_URL); }, delay);
  return view;
}

function destroyAccountView(id) {
  const v = views.get(id);
  if (!v) return;
  win.contentView.removeChildView(v);
  v.webContents.close();
  views.delete(id);
  status.delete(id);
  if (panel?.accountId === id) closePanel();
}

function syncAccountViews() {
  for (let id = 1; id <= MAX_ACCOUNTS; id++) {
    if (id <= cfg.count && !views.has(id)) {
      const v = createAccountView(id);
      win.contentView.addChildView(v);
    } else if (id > cfg.count && views.has(id)) {
      destroyAccountView(id);
    }
  }
  if (panel) win.contentView.addChildView(panel.view); // painel sempre por cima
}

// ---- layout ----------------------------------------------------------------------------------
function computeLayout() {
  const [W, H] = win.getContentSize();
  const panelW = panel ? PANEL : 0;
  const area = { x: 0, y: TOP, w: Math.max(200, W - panelW), h: Math.max(200, H - TOP) };
  const ids = cfg.layout === 'grid' ? [...views.keys()].sort() : [cfg.focused];
  const n = ids.length;
  const cols = n === 1 ? 1 : 2;
  const rows = n <= 2 ? 1 : 2;
  const cw = Math.floor((area.w - GAP * (cols + 1)) / cols);
  const ch = Math.floor((area.h - GAP * (rows + 1)) / rows);
  const cells = ids.map((id, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    const x = area.x + GAP + c * (cw + GAP);
    const y = area.y + GAP + r * (ch + GAP);
    return { id, x, y, w: cw, h: ch, view: { x, y: y + HEAD, width: cw, height: ch - HEAD } };
  });
  const panelRect = panel ? { x: W - PANEL, y: TOP, w: PANEL, h: H - TOP, view: { x: W - PANEL, y: TOP + HEAD, width: PANEL, height: H - TOP - HEAD } } : null;
  return { W, H, cells, panel: panelRect };
}

let lastLayout = null;
function relayout() {
  if (!win) return;
  const L = computeLayout();
  lastLayout = L;
  shellView.setBounds({ x: 0, y: 0, width: L.W, height: L.H });
  const shown = new Set(L.cells.map((c) => c.id));
  for (const [id, v] of views) {
    const cell = L.cells.find((c) => c.id === id);
    if (cell) { v.setBounds(cell.view); v.setVisible(!overlayOpen); } else { v.setVisible(false); }
    if (shown.has(id)) applyZoom(id);
  }
  if (panel && L.panel) panel.view.setBounds(L.panel.view);
  pushState();
}

function autoZoom(id) {
  const cell = lastLayout?.cells.find((c) => c.id === id);
  if (!cell) return null;
  const base = Math.min(1, Math.max(0.5, cell.w / BASE_WIDTH));
  return Math.min(2, Math.max(0.3, base * (cfg.accounts[id - 1].zoom || 1)));
}
function applyZoom(id) {
  const v = views.get(id);
  const z = autoZoom(id);
  if (v && z) v.webContents.setZoomFactor(z);
}

// ---- painel do Assistente (popup da extensão) -------------------------------------------------
function popupExtensions() { return extHost.plan.filter((e) => e.popup); }

function openPanel(accountId, extId) {
  extId = extId || popupExtensions()[0]?.extId;
  if (!extId || !views.has(accountId)) return;
  if (panel && panel.accountId === accountId && panel.extId === extId) return closePanel();
  closePanel(false);
  const ext = extHost.exts.get(extId);
  const view = extHost.createExtPageView({ extId, page: ext.popup, role: 'popup', accountId });
  view.setBackgroundColor('#10151d');
  view.webContents.on('before-input-event', (e, input) => { if (handleShortcut(input, accountId)) e.preventDefault(); });
  panel = { accountId, extId, view };
  win.contentView.addChildView(view);
  relayout();
}
function closePanel(doLayout = true) {
  if (!panel) return;
  win.contentView.removeChildView(panel.view);
  panel.view.webContents.close();
  panel = null;
  if (doLayout) relayout();
}

// ---- estado para o shell ---------------------------------------------------------------------
function pushState() {
  if (!shellView || shellView.webContents.isDestroyed()) return;
  const L = lastLayout || computeLayout();
  shellView.webContents.send('shell:state', {
    layout: cfg.layout, focused: cfg.focused, count: cfg.count, max: MAX_ACCOUNTS, keepAwake: cfg.keepAwake,
    top: TOP, head: HEAD,
    update, appVersion: app.getVersion(), memTotal: memory.total,
    popupExts: popupExtensions().map((e) => ({ extId: e.extId, name: e.name })),
    extensions: extHost.plan.map((e) => ({ extId: e.extId, name: e.name, version: e.version })),
    accounts: cfg.accounts.slice(0, cfg.count).map((a) => {
      const s = status.get(a.id) || {};
      return { ...a, memMb: memory.perAccount[a.id] || 0, title: s.title, loading: s.loading, crashed: s.crashed, zoomPct: Math.round((autoZoom(a.id) || 0) * 100) };
    }),
    cells: L.cells.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
    panel: panel && L.panel ? { accountId: panel.accountId, extId: panel.extId, x: L.panel.x, y: L.panel.y, w: L.panel.w, h: L.panel.h } : null,
  });
}

// ---- ações -----------------------------------------------------------------------------------
function focusAccount(id, forceFocusLayout = false) {
  if (!views.has(id)) return;
  cfg.focused = id;
  if (forceFocusLayout) cfg.layout = 'focus';
  saveConfig();
  relayout();
  views.get(id).webContents.focus();
}

const actions = {
  focus: ({ id }) => focusAccount(id),
  maximize: ({ id }) => {
    if (cfg.layout === 'focus' && cfg.focused === id) { cfg.layout = 'grid'; saveConfig(); relayout(); return; }
    focusAccount(id, true);
  },
  setLayout: ({ layout }) => { cfg.layout = layout === 'focus' ? 'focus' : 'grid'; saveConfig(); relayout(); },
  reload: ({ id }) => views.get(id)?.webContents.reload(),
  home: ({ id }) => views.get(id)?.webContents.loadURL(GAME_URL),
  toggleMute: ({ id }) => {
    const a = cfg.accounts[id - 1];
    a.muted = !a.muted;
    views.get(id)?.webContents.setAudioMuted(a.muted);
    saveConfig(); pushState();
  },
  zoom: ({ id, delta }) => {
    const a = cfg.accounts[id - 1];
    a.zoom = delta === 0 ? 1 : Math.min(2, Math.max(0.5, Math.round(((a.zoom || 1) + delta) * 10) / 10));
    saveConfig(); applyZoom(id); pushState();
  },
  rename: ({ id, name }) => { cfg.accounts[id - 1].name = String(name || '').trim().slice(0, 32) || `Conta ${id}`; saveConfig(); pushState(); },
  setCount: ({ count }) => { cfg.count = Math.min(MAX_ACCOUNTS, Math.max(1, Number(count) || 1)); if (cfg.focused > cfg.count) cfg.focused = 1; saveConfig(); syncAccountViews(); relayout(); },
  openPanel: ({ id, extId }) => openPanel(id, extId),
  closePanel: () => closePanel(),
  devtools: ({ id }) => views.get(id)?.webContents.openDevTools({ mode: 'detach' }),
  panelDevtools: () => panel?.view.webContents.openDevTools({ mode: 'detach' }),
  moreMenu: ({ id }) => {
    Menu.buildFromTemplate([
      { label: 'Voltar à página inicial do jogo', click: () => actions.home({ id }) },
      { label: 'Recarregar', accelerator: 'F5', click: () => actions.reload({ id }) },
      { type: 'separator' },
      { label: 'DevTools da conta', accelerator: 'F12', click: () => actions.devtools({ id }) },
      { type: 'separator' },
      { label: 'Sair desta conta (limpar cookies)…', click: () => actions.logout({ id }) },
    ]).popup({ window: win });
  },
  overlay: ({ open }) => {
    overlayOpen = !!open;
    if (overlayOpen) { for (const v of views.values()) v.setVisible(false); panel?.view.setVisible(false); }
    else { panel?.view.setVisible(true); relayout(); }
  },
  // Só para desenvolvimento: memória por processo, com o dono de cada um.
  debugMetrics: () => {
    const dir = process.env.PIH_DEBUG_SNAPSHOT_DIR;
    if (!dir) return;
    const owner = new Map();
    for (const [id, v] of views) {
      owner.set(v.webContents.getOSProcessId(), `conta ${id}`);
      for (const f of v.webContents.mainFrame.framesInSubtree) {
        if (!owner.has(f.osProcessId)) owner.set(f.osProcessId, `conta ${id} iframe ${f.origin}`);
      }
    }
    owner.set(shellView.webContents.getOSProcessId(), 'shell');
    for (const w of extHost.backgrounds) owner.set(w.webContents.getOSProcessId(), 'background da extensão');
    if (panel) owner.set(panel.view.webContents.getOSProcessId(), 'painel');
    const rows = app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, who: owner.get(m.pid) || m.serviceName || m.name || '', mb: Math.round(m.memory.workingSetSize / 1024), privMb: Math.round((m.memory.privateBytes || 0) / 1024) }));
    fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(rows, null, 1));
  },
  // Só para desenvolvimento: PIH_DEBUG_SNAPSHOT_DIR=/pasta grava cada view + posições.
  debugSnapshot: async () => {
    const dir = process.env.PIH_DEBUG_SNAPSHOT_DIR;
    if (!dir) return;
    const parts = [{ name: 'shell', view: shellView }, ...[...views].map(([id, v]) => ({ name: `account-${id}`, view: v })), ...(panel ? [{ name: 'panel', view: panel.view }] : [])];
    const out = [];
    for (const p of parts) {
      if (!p.view.getVisible?.() && p.name !== 'shell') continue;
      const img = await p.view.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${p.name}.png`), img.toPNG());
      out.push({ name: p.name, bounds: p.view.getBounds() });
    }
    fs.writeFileSync(path.join(dir, 'layout.json'), JSON.stringify(out));
  },
  installUpdate: () => { if (update?.ready) { extHost?.flush(); autoUpdater.quitAndInstall(); } },
  keepAwake: ({ on }) => { cfg.keepAwake = !!on; saveConfig(); applyKeepAwake(); pushState(); },
  logout: async ({ id }) => {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['Cancelar', 'Sair e limpar'], defaultId: 0, cancelId: 0,
      message: `Sair da ${cfg.accounts[id - 1].name}?`, detail: 'Apaga cookies e dados do site desta conta (as outras não são afetadas). As configurações do Assistente são mantidas.',
    });
    if (response !== 1) return;
    await session.fromPartition(partitionFor(id)).clearStorageData();
    views.get(id)?.webContents.loadURL(GAME_URL);
  },
};

function applyKeepAwake() {
  if (cfg.keepAwake && keepAwakeId == null) keepAwakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!cfg.keepAwake && keepAwakeId != null) { powerSaveBlocker.stop(keepAwakeId); keepAwakeId = null; }
}

function handleShortcut(input, sourceId) {
  if (input.type !== 'keyDown') return false;
  const ctrl = input.control || input.meta;
  const id = sourceId || cfg.focused;
  if (ctrl && !input.shift && /^[1-4]$/.test(input.key)) {
    const n = Number(input.key);
    if (n <= cfg.count) { cfg.layout === 'focus' ? focusAccount(n) : actions.maximize({ id: n }); }
    return true;
  }
  if (ctrl && !input.shift && input.key.toLowerCase() === 'g') { actions.setLayout({ layout: cfg.layout === 'grid' ? 'focus' : 'grid' }); return true; }
  if (ctrl && input.shift && input.key.toLowerCase() === 'a') { openPanel(id); return true; }
  if (input.key === 'F5') { actions.reload({ id }); return true; }
  if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) { actions.devtools({ id }); return true; }
  if (ctrl && (input.key === '=' || input.key === '+')) { actions.zoom({ id, delta: 0.1 }); return true; }
  if (ctrl && input.key === '-') { actions.zoom({ id, delta: -0.1 }); return true; }
  if (ctrl && input.key === '0') { actions.zoom({ id, delta: 0 }); return true; }
  return false;
}

// ---- memória (para acompanhar se alguma conta cresce sem parar) -----------------------------
function measureMemory() {
  // Privada no Windows (como o Gerenciador de Tarefas mostra); no Linux/macOS, working set.
  const mb = (m) => Math.round((m.memory.privateBytes || m.memory.workingSetSize) / 1024);
  const byPid = new Map(app.getAppMetrics().map((m) => [m.pid, mb(m)]));
  const perAccount = {};
  for (const [id, v] of views) {
    if (v.webContents.isDestroyed()) continue;
    const pids = new Set([v.webContents.getOSProcessId(), ...v.webContents.mainFrame.framesInSubtree.map((f) => f.osProcessId)]);
    perAccount[id] = [...pids].reduce((sum, pid) => sum + (byPid.get(pid) || 0), 0);
  }
  memory = { total: [...byPid.values()].reduce((a, b) => a + b, 0), perAccount };
  pushState();
}

// ---- atualização automática (releases do GitHub) -------------------------------------------
// Só no instalador do Windows: baixa sozinho e instala ao fechar, ou na hora pelo botão do shell.
function setupUpdater() {
  if (!app.isPackaged || process.platform !== 'win32' || process.env.PORTABLE_EXECUTABLE_DIR) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (info) => { update = { version: info.version, ready: false }; pushState(); });
  autoUpdater.on('update-downloaded', (info) => { update = { version: info.version, ready: true }; pushState(); });
  autoUpdater.on('error', (e) => console.warn('[atualização]', e?.message || e));
  const check = () => autoUpdater.checkForUpdates().catch((e) => console.warn('[atualização]', e?.message || e));
  setTimeout(check, 15000);
  setInterval(check, 6 * 3600 * 1000);
}

// ---- inicialização ---------------------------------------------------------------------------
function createWindow() {
  win = new BaseWindow({
    width: cfg.bounds.width, height: cfg.bounds.height, x: cfg.bounds.x, y: cfg.bounds.y,
    minWidth: 900, minHeight: 600, backgroundColor: '#0d1117', title: 'PokeIdle Companion',
    icon: path.join(__dirname, 'shell', 'icon.png'),
  });
  if (cfg.bounds.maximized) win.maximize();
  Menu.setApplicationMenu(null);

  shellView = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload-shell.js'), sandbox: true, contextIsolation: true },
  });
  shellView.setBackgroundColor('#0d1117');
  shellView.webContents.on('before-input-event', (e, input) => { if (handleShortcut(input, null)) e.preventDefault(); });
  win.contentView.addChildView(shellView);
  shellView.webContents.loadFile(path.join(__dirname, 'shell', 'index.html'));
  shellView.webContents.on('did-finish-load', pushState);

  syncAccountViews();
  relayout();
  win.on('resize', relayout);
  win.on('maximize', relayout);
  win.on('unmaximize', relayout);
  const remember = () => { cfg.bounds = { ...win.getNormalBounds(), maximized: win.isMaximized() }; saveConfig(); };
  win.on('resized', remember);
  win.on('moved', remember);
  win.on('close', remember);
  win.on('closed', () => { win = null; app.quit(); });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

if (process.env.PIH_DEBUG_SNAPSHOT_DIR) {
  process.on('SIGUSR2', () => actions.debugSnapshot());
  // <dir>/probe.js aparecendo: avalia em cada conta e grava <dir>/probe.json (só desenvolvimento).
  setInterval(async () => {
    const dir = process.env.PIH_DEBUG_SNAPSHOT_DIR;
    const actionFile = path.join(dir, 'action.json');
    if (fs.existsSync(actionFile)) {
      const { name, payload } = JSON.parse(fs.readFileSync(actionFile, 'utf8'));
      fs.unlinkSync(actionFile);
      await actions[name]?.(payload || {});
    }
    const file = path.join(dir, 'probe.js');
    if (!fs.existsSync(file)) return;
    const code = fs.readFileSync(file, 'utf8');
    fs.unlinkSync(file);
    const out = {};
    for (const [id, v] of views) {
      out[id] = await Promise.race([v.webContents.executeJavaScript(code).catch((e) => `erro: ${e.message}`), new Promise((r) => setTimeout(() => r('timeout'), 3000))]);
    }
    if (panel) out.panel = await panel.view.webContents.executeJavaScript(code).catch((e) => `erro: ${e.message}`);
    fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify(out, null, 1));
  }, 700);
}

app.whenReady().then(() => {
  loadConfig();
  extHost = new ExtHost({ root: ROOT, accounts: accountsApi });
  extHost.serveProtocol(session.defaultSession);
  extHost.installIpc();
  extHost.startBackgrounds();
  ipcMain.on('shell:action', (_e, name, payload) => {
    const fn = actions[name];
    if (fn) Promise.resolve(fn(payload || {})).catch((e) => console.error('[shell]', name, e));
  });
  applyKeepAwake();
  createWindow();
  setupUpdater();
  setTimeout(measureMemory, 5000);
  setInterval(measureMemory, 30000);
});

app.on('before-quit', () => {
  extHost?.flush();
  clearTimeout(saveTimer);
  try { fs.writeFileSync(CONFIG_FILE(), JSON.stringify(cfg, null, 2)); } catch {}
});
app.on('window-all-closed', () => app.quit());
