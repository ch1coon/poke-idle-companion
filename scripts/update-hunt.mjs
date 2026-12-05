#!/usr/bin/env node
// Baixa a versão atual do "/hunt for PokeIdle" da Chrome Web Store para extensions/hunt-for-pokeidle.
// Depois rode o build de novo (npm start no desktop, ou o build do Android) para empacotar.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ID = 'mhnplloljgchpfpcpbhmcokmnefodjnh';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, 'extensions', 'hunt-for-pokeidle');
const url = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0&acceptformat=crx2,crx3&x=id%3D${ID}%26uc`;

const res = await fetch(url);
if (!res.ok) throw new Error(`download falhou: HTTP ${res.status}`);
const crx = Buffer.from(await res.arrayBuffer());
if (crx.toString('latin1', 0, 4) !== 'Cr24') throw new Error('arquivo não é um CRX');
const version = crx.readUInt32LE(4);
const zipStart = version === 3 ? 12 + crx.readUInt32LE(8) : 16 + crx.readUInt32LE(8) + crx.readUInt32LE(12);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pih-hunt-'));
const zip = path.join(tmp, 'hunt.zip');
const out = path.join(tmp, 'x');
fs.writeFileSync(zip, crx.subarray(zipStart));
fs.mkdirSync(out);
// unzip no Linux/macOS; tar (bsdtar) já vem no Windows 10+ e abre .zip
if (process.platform === 'win32') execFileSync('tar', ['-xf', zip, '-C', out]);
else execFileSync('unzip', ['-q', '-o', zip, '-d', out]);
fs.rmSync(path.join(out, '_metadata'), { recursive: true, force: true });

const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
const old = fs.existsSync(path.join(DEST, 'manifest.json')) ? JSON.parse(fs.readFileSync(path.join(DEST, 'manifest.json'), 'utf8')).version : '(nenhuma)';
fs.rmSync(DEST, { recursive: true, force: true });
fs.cpSync(out, DEST, { recursive: true });
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`/hunt for PokeIdle: ${old} -> ${manifest.version}`);
