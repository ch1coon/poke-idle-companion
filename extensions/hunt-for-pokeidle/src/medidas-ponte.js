// A ponte das medidas coletivas. Os scripts que leem o jogo rodam dentro da página (world: MAIN), e a CSP dela
// (connect-src) barraria um fetch deles; este roda no mundo isolado, como a ponte da WishList, e só fala com um
// endereço fixo, sem cookie.
//
// Duas coisas passam por aqui:
// - as MEDIANAS (todo mundo): uma vez por dia, o ritmo e a onda que os jogadores mediram em cada hunt. É dado, como a
//   lista da WishList; não leva nada do jogador.
// - o ENVIO de uma sessão (sempre, só o que falta medir; ver medidas.js): hunt, mapa, onda, abates/h e as condições
//   (um golpe, bike, AoE, extras do Prey). Sem nick, sem conta, sem nada que identifique o jogador. O corpo vai como
//   text/plain para a requisição não precisar de preflight (metade das requisições no servidor).
//
// No Firefox o ENVIO fica desligado e só as medianas passam. Lá a coleta teria de ir declarada no manifesto
// (`data_collection_permissions`), e o Firefox segura a atualização até o jogador aceitar a permissão nova: o dono não
// quer pedir nada a ninguém (03/12/2026), e os jogadores do Chrome já medem as hunts para todos.
(function () {
  'use strict';
  const BASE = 'https://api.hunt-medidas.workers.dev';
  const versaoExtensao = (() => { try { return chrome.runtime.getManifest().version; } catch { return null; } })();
  const envia = (() => { try { return !chrome.runtime.getURL('').startsWith('moz-extension:'); } catch { return false; } })();
  // O que o servidor aceita (o Worker valida de novo; aqui só para não mandar lixo).
  const CAMPOS = ['v', 'jogo', 'ext', 'slug', 'mapa', 'onda', 'extras', 'kph', 'minutos', 'umGolpe', 'bike', 'aoe'];

  const responder = (tipo, id, conteudo) => postMessage({ tipo, id, ...conteudo }, location.origin);

  addEventListener('message', async (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (d?.tipo === 'pih:medidas:medianas') {
      try {
        const r = await fetch(`${BASE}/v1/medianas`, { credentials: 'omit', signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        responder('pih:medidas:medianas:resp', d.id, { dados: await r.json(), coleta: envia });
      } catch (e) {
        responder('pih:medidas:medianas:resp', d.id, { erro: String(e?.message ?? e), coleta: envia });
      }
      return;
    }
    if (d?.tipo === 'pih:medidas:enviar') {
      if (!envia || !d.registro || typeof d.registro !== 'object') {
        return responder('pih:medidas:enviar:resp', d.id, { ok: false, motivo: 'indisponivel' });
      }
      const registro = { ...d.registro, ext: versaoExtensao };
      const corpo = JSON.stringify(Object.fromEntries(CAMPOS.filter((k) => k in registro).map((k) => [k, registro[k]])));
      if (corpo.length > 1500) return responder('pih:medidas:enviar:resp', d.id, { ok: false, motivo: 'grande' });
      try {
        const r = await fetch(`${BASE}/v1/sessao`, {
          // keepalive: a sessão também fecha quando a aba fecha, e o envio tem de sobreviver a isso.
          method: 'POST', credentials: 'omit', keepalive: true, headers: { 'content-type': 'text/plain' }, body: corpo, signal: AbortSignal.timeout(10000),
        });
        responder('pih:medidas:enviar:resp', d.id, { ok: r.ok, status: r.status });
      } catch (e) {
        responder('pih:medidas:enviar:resp', d.id, { ok: false, motivo: String(e?.message ?? e) });
      }
    }
  });
})();
