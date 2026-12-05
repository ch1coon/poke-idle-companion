#!/usr/bin/env node
// Lê o manifest.json de cada extensão em extensions/ e gera os pacotes de injeção usados
// pelo app desktop (Electron) e pelo Android. Nada das extensões é editado: basta trocar a
// pasta por uma versão nova e rodar este script de novo.
//
// Saídas (build/):
//   plan.json             metadados (manifest, scripts por mundo/momento, recursos pré-injetados)
//   isolated-bundle.js    scripts do mundo ISOLATED embrulhados como funções (sem eval)
//   desktop-preload.js    shim + runner + isolated-bundle + cola do Electron (preload das contas)
//   android-inject.js     tudo num arquivo só para addDocumentStartJavaScript no Android
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = path.join(ROOT, 'extensions');
const OUT = path.join(ROOT, 'build');
const ANDROID_ASSETS = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets');

const read = (p) => fs.readFileSync(p, 'utf8');
const stripBom = (s) => s.replace(/^﻿/, '');

/** Padrão de match do Chrome -> RegExp (fonte). Cobre o que extensões comuns usam. */
function matchToRegex(pattern) {
  if (pattern === '<all_urls>') return '^(https?|file|ftp)://.*$';
  const m = /^(\*|https?|wss?|file|ftp):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) throw new Error(`padrão de match não suportado: ${pattern}`);
  const [, scheme, host, p] = m;
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const schemeRe = scheme === '*' ? 'https?' : esc(scheme);
  let hostRe;
  if (host === '*') hostRe = '[^/]*';
  else if (host.startsWith('*.')) hostRe = `([^/]*\\.)?${esc(host.slice(2))}`;
  else hostRe = esc(host);
  const pathRe = p.split('*').map(esc).join('.*');
  return `^${schemeRe}://${hostRe}${pathRe}$`;
}

function loadExtension(dirName) {
  const dir = path.join(EXT_DIR, dirName);
  const manifest = JSON.parse(stripBom(read(path.join(dir, 'manifest.json'))));
  const extId = dirName;
  const war = (manifest.web_accessible_resources || []).flatMap((w) =>
    typeof w === 'string' ? [{ file: w, matches: ['<all_urls>'] }] : (w.resources || []).map((file) => ({ file, matches: w.matches || ['<all_urls>'] })));

  const scripts = [];
  // Scripts acessíveis pela página que a extensão injeta com <script src=getURL(...)>:
  // o host os roda direto no mundo da página, antes de tudo, e getURL devolve um endereço inerte.
  const contentSource = (manifest.content_scripts || []).flatMap((cs) => cs.js || []).map((f) => read(path.join(dir, f))).join('\n');
  const preinjected = war.filter((w) => w.file.endsWith('.js') && contentSource.includes(w.file.split('/').pop()));
  for (const w of preinjected) {
    scripts.push({ matches: w.matches.map(matchToRegex), excludeMatches: [], world: 'MAIN', runAt: 'document_start', allFrames: false, js: [w.file], css: [] });
  }
  for (const cs of manifest.content_scripts || []) {
    scripts.push({
      matches: (cs.matches || []).map(matchToRegex),
      excludeMatches: (cs.exclude_matches || []).map(matchToRegex),
      world: cs.world === 'MAIN' ? 'MAIN' : 'ISOLATED',
      runAt: cs.run_at || 'document_idle',
      allFrames: !!cs.all_frames,
      js: cs.js || [],
      css: cs.css || [],
    });
  }
  const bg = manifest.background || {};
  const background = bg.service_worker ? [bg.service_worker] : (bg.scripts || []);
  const popup = manifest.action?.default_popup || manifest.browser_action?.default_popup || null;
  const icons = manifest.icons || manifest.action?.default_icon || {};
  return { extId, dir, manifest, scripts, preinjected: preinjected.map((w) => w.file), background, popup, icons };
}

const exts = fs.readdirSync(EXT_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(EXT_DIR, d.name, 'manifest.json')))
  .map((d) => loadExtension(d.name));

// Embrulho de um arquivo para rodar com chrome/browser/fetch/globalThis de extensão.
// A função interna preserva as declarações de topo do arquivo (const browser = ...) sem colidir.
function wrapIsolated(code, name) {
  return `function (__pih) {\n  const chrome = __pih.chrome, browser = __pih.browser, fetch = __pih.fetch, globalThis = __pih.global, self = __pih.global;\n  return (function () {\n// ---- ${name} ----\n${code}\n;\n  }).call(__pih.window);\n}`;
}
function wrapMain(code, name) {
  return `function () {\n// ---- ${name} ----\n${code}\n;\n}`;
}

function bundleFor({ mainAs }) {
  const parts = [];
  for (const ext of exts) {
    const files = [];
    const css = [];
    const seen = new Set();
    for (const s of ext.scripts) {
      for (const f of s.js) {
        const key = `${s.world}:${f}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const code = stripBom(read(path.join(ext.dir, f)));
        let value;
        if (s.world === 'ISOLATED') value = wrapIsolated(code, f);
        else value = mainAs === 'function' ? wrapMain(code, f) : 'null';
        files.push(`    ${JSON.stringify(key)}: ${value}`);
      }
      for (const f of s.css) {
        if (seen.has(`css:${f}`)) continue;
        seen.add(`css:${f}`);
        css.push(`    ${JSON.stringify(f)}: ${JSON.stringify(stripBom(read(path.join(ext.dir, f))))}`);
      }
    }
    parts.push(`  {
  extId: ${JSON.stringify(ext.extId)},
  manifest: ${JSON.stringify(ext.manifest)},
  preinjected: ${JSON.stringify(ext.preinjected)},
  scripts: ${JSON.stringify(ext.scripts)},
  files: {
${files.join(',\n')}
  },
  css: {
${css.join(',\n')}
  }
  }`);
  }
  return `// GERADO por scripts/build-inject.mjs a partir de extensions/*/manifest.json — NÃO EDITAR.\n(globalThis.__pihBundle ||= []).push(\n${parts.join(',\n')}\n);\n`;
}

fs.mkdirSync(OUT, { recursive: true });

const plan = exts.map(({ extId, dir, manifest, scripts, preinjected, background, popup, icons }) =>
  ({ extId, dir: path.relative(ROOT, dir), name: manifest.name, version: manifest.version, scripts, preinjected, background, popup, icons }));
fs.writeFileSync(path.join(OUT, 'plan.json'), JSON.stringify(plan, null, 2));

const isolated = bundleFor({ mainAs: 'string' });
fs.writeFileSync(path.join(OUT, 'isolated-bundle.js'), isolated);

const shim = read(path.join(ROOT, 'shared', 'ext-shim.js'));
const runner = read(path.join(ROOT, 'shared', 'ext-runner.js'));

const desktopGlue = read(path.join(ROOT, 'desktop', 'src', 'preload-game.js'));
fs.writeFileSync(path.join(OUT, 'desktop-preload.js'),
  `// GERADO — preload das contas no Electron.\n${shim}\n${runner}\n${isolated}\n${desktopGlue}\n`);
fs.writeFileSync(path.join(OUT, 'desktop-extpage-preload.js'),
  `// GERADO — preload das páginas de extensão (popup/background) no Electron.\n${shim}\n${read(path.join(ROOT, 'desktop', 'src', 'preload-extpage.js'))}\n`);

const androidGlue = read(path.join(ROOT, 'shared', 'android-glue.js'));
const androidBundle = `// GERADO — injetado no início de cada documento pelo app Android.\n(function () {\nif (window.__pihAndroidLoaded) return;\nwindow.__pihAndroidLoaded = true;\n${shim}\n${runner}\n${bundleFor({ mainAs: 'function' })}\n${androidGlue}\n})();\n`;
fs.writeFileSync(path.join(OUT, 'android-inject.js'), androidBundle);
if (fs.existsSync(path.dirname(ANDROID_ASSETS))) {
  fs.mkdirSync(ANDROID_ASSETS, { recursive: true });
  fs.writeFileSync(path.join(ANDROID_ASSETS, 'android-inject.js'), androidBundle);
  fs.writeFileSync(path.join(ANDROID_ASSETS, 'plan.json'), JSON.stringify(plan));
  // A página de configurações do Android reaproveita o popup das extensões.
  for (const ext of exts) {
    const dest = path.join(ANDROID_ASSETS, 'ext', ext.extId);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(ext.dir, dest, { recursive: true });
    if (ext.background.length) {
      fs.writeFileSync(path.join(dest, '__pih_background.html'),
        `<!doctype html><meta charset="utf-8">${ext.background.map((f) => `<script src="${f}"></script>`).join('')}`);
    }
  }
  fs.writeFileSync(path.join(ANDROID_ASSETS, 'ext-shim.js'), shim);
}

console.log(`build-inject: ${exts.map((e) => `${e.extId}@${e.manifest.version}`).join(', ')}`);
