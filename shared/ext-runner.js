// Executa os content_scripts empacotados em globalThis.__pihBundle (gerado por
// scripts/build-inject.mjs) do jeito que o navegador faria: mesma ordem do manifest,
// run_at respeitado, um contexto de extensão (chrome.*) por extensão e por documento.
//
// O host da plataforma entrega:
//   transport           ver ext-shim.js
//   isTop               se este documento é o frame principal
//   execMain(ext, file, fn)  roda um script do mundo MAIN (Electron: webFrame; Android: fn())
//   insertCSS(text)
(function (root) {
  'use strict';
  if (root.__pihRunner) return;

  function matches(entry, url) {
    const hit = (list) => list.some((re) => new RegExp(re).test(url));
    return hit(entry.matches) && !hit(entry.excludeMatches || []);
  }

  function whenDocumentElement(cb) {
    if (document.documentElement) return cb();
    const mo = new MutationObserver(() => {
      if (!document.documentElement) return;
      mo.disconnect();
      cb();
    });
    mo.observe(document, { childList: true });
  }

  function whenPhase(runAt, cb) {
    if (runAt === 'document_start') return whenDocumentElement(cb);
    const afterDcl = runAt === 'document_end' ? cb : () => setTimeout(cb, 0);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', afterDcl, { once: true });
    else afterDcl();
  }

  function start(host) {
    const url = host.url || location.href;
    const bundle = root.__pihBundle || [];
    for (const ext of bundle) {
      const entries = ext.scripts.filter((s) => (host.isTop || s.allFrames) && matches(s, url));
      if (!entries.length) continue;

      let api = null;
      const getApi = () => {
        if (!api) {
          api = root.__pihCreateExtApi({
            extId: ext.extId, manifest: ext.manifest, role: 'content', transport: host.transport,
            preinjected: ext.preinjected, baseUrl: host.baseUrlFor ? host.baseUrlFor(ext.extId) : undefined,
            platformOs: host.platformOs,
          });
          host.transport.call('ctx.register', { extId: ext.extId, role: 'content', url }).catch(() => {});
        }
        return api;
      };
      // Só cria o contexto chrome.* se a extensão tiver algo no mundo isolado (é lá que ele existe).
      if (entries.some((s) => s.world === 'ISOLATED' && s.js.length)) getApi();

      for (const s of entries) {
        const runJs = () => {
          for (const f of s.js) {
            const key = `${s.world}:${f}`;
            if (s.world === 'MAIN') {
              try { host.execMain(ext, f, ext.files[key]); } catch (e) { console.error('[pih]', ext.extId, f, e); }
              continue;
            }
            const fn = ext.files[key];
            if (typeof fn !== 'function') continue;
            try { fn(root.__pihMakeScope(getApi())); } catch (e) { console.error('[pih]', ext.extId, f, e); }
          }
        };
        if (s.css.length) whenPhase('document_start', () => s.css.forEach((c) => host.insertCSS(ext.css[c] || '', `${ext.extId}/${c}`)));
        // MAIN em document_start roda já: precisa chegar antes do cliente do jogo abrir o WebSocket.
        if (s.world === 'MAIN' && s.runAt === 'document_start') runJs();
        else whenPhase(s.runAt, runJs);
      }
    }
  }

  root.__pihRunner = { start, matches };
})(globalThis);
