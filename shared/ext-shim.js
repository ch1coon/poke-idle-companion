// Emulação mínima da API de extensões (chrome.* / browser.*) para rodar as extensões
// sem navegador: storage.local, runtime (mensagens, getURL, getManifest) e tabs.
//
// É agnóstica de plataforma: quem cria a API entrega um `transport` com
//   call(method, args) -> Promise   (fala com o host: processo main do Electron ou nativo Android)
//   onEvent(handler)                 (o host empurra eventos: mensagens entregues, storage alterado)
//
// Define globalThis.__pihCreateExtApi(opts). Não toca em mais nada do escopo global.
(function (root) {
  'use strict';
  if (root.__pihCreateExtApi) return;

  function makeEvent() {
    const listeners = new Set();
    return {
      addListener(fn) { if (typeof fn === 'function') listeners.add(fn); },
      removeListener(fn) { listeners.delete(fn); },
      hasListener(fn) { return listeners.has(fn); },
      hasListeners() { return listeners.size > 0; },
      _listeners: listeners,
    };
  }

  root.__pihCreateExtApi = function createExtApi(opts) {
    const { extId, manifest, role, transport } = opts;
    const baseUrl = opts.baseUrl || `chrome-extension://${extId}/`;
    const preinjected = new Set(opts.preinjected || []);
    const call = (method, args) => transport.call(method, { extId, ...args });

    const onMessage = makeEvent();
    const onChanged = makeEvent();
    const localOnChanged = makeEvent();

    const self = {};
    // chrome-style (callback no último argumento) e browser-style (Promise) ao mesmo tempo.
    const dual = (fn) => function (...args) {
      const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
      const p = Promise.resolve().then(() => fn.apply(this, args));
      if (!cb) return p;
      p.then((r) => cb(r), (err) => {
        self.runtime.lastError = { message: String(err?.message ?? err) };
        try { cb(undefined); } finally { self.runtime.lastError = undefined; }
      });
      return undefined;
    };

    self.runtime = {
      id: extId,
      lastError: undefined,
      getURL(path) {
        const clean = String(path || '').replace(/^\/+/, '');
        // Recursos que o host já injetou no mundo da página: devolvemos um endereço inerte
        // para que o <script src> criado pela extensão não rode o arquivo uma segunda vez.
        if (preinjected.has(clean)) return `about:blank#pih-preinjected/${clean}`;
        return baseUrl + clean;
      },
      getManifest() { return JSON.parse(JSON.stringify(manifest)); },
      sendMessage: dual(async (...args) => {
        // sendMessage([extensionId,] message [, options])
        const msg = args.length >= 2 && typeof args[0] === 'string' ? args[1] : args[0];
        const res = await call('runtime.sendMessage', { msg: clone(msg) });
        if (res && res.error) throw new Error(res.error);
        return res ? res.response : undefined;
      }),
      onMessage,
      onInstalled: makeEvent(),
      onStartup: makeEvent(),
      onConnect: makeEvent(),
      connect() { throw new Error('runtime.connect não é suportado neste host'); },
      getPlatformInfo: dual(async () => ({ os: opts.platformOs || 'linux', arch: 'x86-64' })),
    };

    self.storage = {
      local: {
        get: dual(async (keys) => (await call('storage.get', { keys: keys === undefined ? null : clone(keys) })) || {}),
        set: dual(async (items) => { await call('storage.set', { items: clone(items) }); }),
        remove: dual(async (keys) => { await call('storage.remove', { keys: clone(keys) }); }),
        clear: dual(async () => { await call('storage.clear', {}); }),
        onChanged: localOnChanged,
      },
      onChanged,
    };
    // storage.sync/session caem no local: suficiente para extensões pessoais.
    self.storage.sync = self.storage.local;
    self.storage.session = self.storage.local;

    if (role !== 'content') {
      self.tabs = {
        query: dual(async (q) => (await call('tabs.query', { query: clone(q || {}) })) || []),
        get: dual(async (tabId) => {
          const tab = await call('tabs.get', { tabId });
          if (!tab) throw new Error(`No tab with id: ${tabId}.`);
          return tab;
        }),
        sendMessage: dual(async (tabId, msg) => {
          const res = await call('tabs.sendMessage', { tabId, msg: clone(msg) });
          if (res && res.error) throw new Error(res.error);
          return res ? res.response : undefined;
        }),
        create: dual(async (props) => call('tabs.create', { props: clone(props) })),
        onUpdated: makeEvent(),
        onActivated: makeEvent(),
        onRemoved: makeEvent(),
      };
    }

    self.i18n = { getMessage: (k) => k, getUILanguage: () => 'pt-BR' };

    // fetch "de extensão": passa pelo host, fora da CSP da página (como no mundo isolado do Chrome).
    self.__fetch = async function pihFetch(input, init = {}) {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      let headers = init.headers || {};
      if (typeof Headers !== 'undefined' && headers instanceof Headers) headers = Object.fromEntries(headers.entries());
      const body = init.body == null ? null : String(init.body);
      const res = await call('net.fetch', { url, method: init.method || 'GET', headers, body });
      if (!res || res.error) throw new TypeError(`Failed to fetch: ${res?.error ?? 'host indisponível'}`);
      return new Response(res.status === 204 || res.status === 304 ? null : res.body, {
        status: res.status, statusText: res.statusText || '', headers: res.headers || {},
      });
    };

    transport.onEvent(async (ev) => {
      if (!ev || ev.extId !== extId) return;
      if (ev.kind === 'storageChanged') {
        for (const fn of onChanged._listeners) try { fn(ev.changes, 'local'); } catch (e) { console.error(e); }
        for (const fn of localOnChanged._listeners) try { fn(ev.changes); } catch (e) { console.error(e); }
        return;
      }
      if (ev.kind === 'deliver') {
        const result = await dispatchMessage(onMessage, ev.msg, ev.sender);
        call('runtime.reply', { reqId: ev.reqId, ...result }).catch(() => {});
      }
    });

    return self;
  };

  // Mesmo contrato do Chrome/Firefox: o primeiro que responder ganha; um ouvinte responde
  // devolvendo uma Promise, chamando sendResponse na hora, ou devolvendo true e chamando depois.
  function dispatchMessage(event, msg, sender) {
    return new Promise((resolve) => {
      let done = false;
      let waiting = 0;
      const finish = (r) => { if (!done) { done = true; resolve(r); } };
      const sendResponse = (response) => finish({ response: clone(response) });
      for (const fn of [...event._listeners]) {
        let out;
        try { out = fn(msg, sender, sendResponse); } catch (e) { console.error('[pih] onMessage', e); continue; }
        if (done) return;
        if (out && typeof out.then === 'function') {
          waiting++;
          out.then((r) => finish({ response: clone(r) }), (e) => finish({ error: String(e?.message ?? e) }));
        } else if (out === true) {
          waiting++;
        }
      }
      if (!waiting) finish({ noResponse: true });
    });
  }

  function clone(v) {
    if (v === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
  }

  // Globais "de extensão" para um script embrulhado: chrome/browser apontam para a API e o
  // resto cai na window real. Funções minúsculas (setTimeout, fetch...) saem ligadas à window
  // para não dar "Illegal invocation" quando chamadas como globalThis.algo().
  root.__pihMakeScope = function makeScope(extApi) {
    const own = { chrome: extApi, browser: extApi, fetch: extApi.__fetch };
    const win = root.window || root;
    const g = new Proxy(win, {
      get(t, k) {
        if (k in own) return own[k];
        if (k === 'globalThis' || k === 'self' || k === 'window') return g;
        const v = Reflect.get(t, k);
        return typeof v === 'function' && typeof k === 'string' && /^[a-z]/.test(k) ? v.bind(t) : v;
      },
      has(t, k) { return k in own || k in t; },
    });
    return { chrome: extApi, browser: extApi, fetch: extApi.__fetch, global: g, window: win };
  };
})(globalThis);
