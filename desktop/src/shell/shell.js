'use strict';
const $ = (id) => document.getElementById(id);
const act = (name, payload) => window.companion.action(name, payload);
let S = null;
let renaming = null;

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v; // CSSOM: a CSP do shell bloqueia atributo style
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) e.append(c);
  return e;
}

function dotClass(a) { return 'dot' + (a.crashed ? ' crashed' : a.loading ? ' loading' : ''); }

function render() {
  if (!S) return;
  // abas
  const tabs = $('tabs');
  tabs.replaceChildren(...S.accounts.map((a) => el('button', {
    class: 'tab' + (S.focused === a.id ? ' active' : ''), title: a.title || a.name,
    onclick: () => act(S.layout === 'grid' ? 'focus' : 'focus', { id: a.id }),
    ondblclick: () => act('maximize', { id: a.id }),
  }, el('span', { class: dotClass(a) }), a.name, el('kbd', {}, `^${a.id}`))));
  document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.layout === S.layout));

  // cabeçalho de cada conta visível
  const cells = $('cells');
  const nodes = [];
  for (const c of S.cells) {
    const a = S.accounts.find((x) => x.id === c.id);
    if (!a) continue;
    const isMax = S.layout === 'focus';
    const panelOn = S.panel?.accountId === a.id;
    const name = renaming === a.id
      ? el('input', { value: a.name, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { renaming = null; render(); } }, onblur: (e) => { renaming = null; act('rename', { id: a.id, name: e.target.value }); } })
      : el('span', { class: 'name', title: 'Duplo clique para renomear', ondblclick: () => { renaming = a.id; render(); } }, a.name);
    nodes.push(el('div', {
      class: 'cell-head' + (S.focused === a.id && S.layout === 'grid' && S.cells.length > 1 ? ' focused' : ''),
      style: `left:${c.x}px;top:${c.y}px;width:${c.w}px`,
      onmousedown: (e) => { if (e.target.tagName !== 'BUTTON' && e.target.tagName !== 'INPUT') act('focus', { id: a.id }); },
    },
    el('span', { class: dotClass(a) }),
    name,
    el('span', { class: 'sub' }, a.crashed ? 'travou — recarregando…' : a.loading ? 'carregando…' : (a.title || '')),
    a.memMb ? el('span', { class: 'mem', title: 'Memória desta conta (página do jogo + iframes)' }, `${a.memMb} MB`) : null,
    ...S.popupExts.map((x) => el('button', { class: panelOn && S.panel.extId === x.extId ? 'on' : '', title: `${x.name} desta conta (Ctrl+Shift+A)`, onclick: () => act('openPanel', { id: a.id, extId: x.extId }) }, '🛒 Assistente')),
    el('button', { title: 'Diminuir zoom (Ctrl+-)', onclick: () => act('zoom', { id: a.id, delta: -0.1 }) }, '−'),
    el('button', { title: 'Zoom automático (Ctrl+0)', onclick: () => act('zoom', { id: a.id, delta: 0 }) }, `${a.zoomPct}%`),
    el('button', { title: 'Aumentar zoom (Ctrl+=)', onclick: () => act('zoom', { id: a.id, delta: 0.1 }) }, '+'),
    el('button', { title: a.muted ? 'Ativar som' : 'Silenciar', onclick: () => act('toggleMute', { id: a.id }) }, a.muted ? '🔇' : '🔊'),
    el('button', { title: 'Recarregar (F5)', onclick: () => act('reload', { id: a.id }) }, '⟳'),
    el('button', { title: isMax ? 'Voltar para a grade' : 'Maximizar', onclick: () => act('maximize', { id: a.id }) }, isMax ? '▦' : '⤢'),
    el('button', { title: 'Mais', onclick: (e) => moreMenu(e, a) }, '⋯'),
    ));
  }
  cells.replaceChildren(...nodes);

  // cabeçalho do painel
  const ph = $('panelHead');
  if (S.panel) {
    const a = S.accounts.find((x) => x.id === S.panel.accountId);
    const ext = S.popupExts.find((x) => x.extId === S.panel.extId);
    ph.hidden = false;
    ph.style.cssText = `left:${S.panel.x}px;top:${S.panel.y}px;width:${S.panel.w}px`;
    ph.replaceChildren(
      el('span', { class: 't' }, `${ext?.name || 'Extensão'} — ${a?.name || ''}`),
      el('button', { title: 'DevTools do painel', onclick: () => act('panelDevtools') }, '🛠'),
      el('button', { title: 'Fechar', onclick: () => act('closePanel') }, '✕'));
  } else ph.hidden = true;

  // configurações
  const sel = $('countSel');
  if (sel.options.length !== S.max) sel.replaceChildren(...Array.from({ length: S.max }, (_, i) => el('option', { value: i + 1 }, String(i + 1))));
  sel.value = String(S.count);
  $('keepAwake').checked = !!S.keepAwake;
  $('appVersion').textContent = `Versão ${S.appVersion}`;
  $('memTotal').textContent = S.memTotal ? `${(S.memTotal / 1024).toFixed(2)} GB` : '';
  const up = $('updateBtn');
  up.hidden = !S.update;
  if (S.update) {
    up.textContent = S.update.ready ? `⬆ Reiniciar e atualizar para v${S.update.version}` : `Baixando v${S.update.version}…`;
    up.disabled = !S.update.ready;
  }
  $('extList').replaceChildren(...S.extensions.map((x) => el('li', {}, `${x.name} `, el('span', { style: 'color:#7d8da1' }, `v${x.version}`))));
}

function moreMenu(_ev, a) { act('moreMenu', { id: a.id }); }

$('updateBtn').addEventListener('click', () => act('installUpdate'));
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => act('setLayout', { layout: b.dataset.layout })));
$('settingsBtn').addEventListener('click', () => { const s = $('settings'); s.hidden = !s.hidden; act('overlay', { open: !s.hidden }); });
$('closeSettings').addEventListener('click', () => { $('settings').hidden = true; act('overlay', { open: false }); });
$('countSel').addEventListener('change', (e) => act('setCount', { count: Number(e.target.value) }));
$('keepAwake').addEventListener('change', (e) => act('keepAwake', { on: e.target.checked }));

window.companion.onState((s) => { S = s; if (renaming == null) render(); });
