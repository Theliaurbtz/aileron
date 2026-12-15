// Trouver, vérifier et installer BizHawk (EmuHawk.exe). Version conseillée : 2.11.1 (celle que demande Archipelago
// pour Pokémon Noir/Blanc : la 2.11 ne marche pas, et jusqu'à la 2.10 il faut couper AutoSaveRam).
import { existsSync, readdirSync, statSync, mkdirSync, createWriteStream, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import os from 'node:os';

export const WANTED = '2.11.1';
export const DOWNLOAD_URL = `https://github.com/TASEmulators/BizHawk/releases/download/${WANTED}/BizHawk-${WANTED}-win-x64.zip`;
export const PREREQS_URL = 'https://github.com/TASEmulators/BizHawk-Prereqs/releases/latest';

const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

/** Les dossiers où BizHawk se trouve souvent. `extra`: d'autres chemins d'EmuHawk.exe à essayer en premier. */
export function candidates(extra = [], installDir = '') {
  const home = os.homedir();
  const roots = ['C:\\', join(home, 'Downloads'), join(home, 'Desktop'), join(home, 'Documents'), home, 'C:\\Program Files', 'C:\\Games', 'D:\\'];
  const out = [...extra.filter(Boolean)];
  if (installDir) out.push(join(installDir, 'EmuHawk.exe'));
  for (const r of roots) {
    let names = [];
    try {
      names = readdirSync(r);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!/bizhawk/i.test(n)) continue;
      const p = join(r, n);
      out.push(join(p, 'EmuHawk.exe'));
      // (une archive décompressée dans un dossier du même nom)
      try {
        for (const m of readdirSync(p)) if (/bizhawk/i.test(m)) out.push(join(p, m, 'EmuHawk.exe'));
      } catch {
        // pas un dossier
      }
    }
  }
  return [...new Set(out)];
}

export function findAll(extra = [], installDir = '') {
  return candidates(extra, installDir).filter((p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  });
}

/** La version d'un EmuHawk.exe (« 2.11.1 »), ou '' si on ne peut pas la lire. */
export async function versionOf(exe) {
  if (!exe || !existsSync(exe)) return '';
  if (process.platform === 'win32') {
    const ps = `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo | ForEach-Object { $_.ProductVersion + '|' + $_.FileVersion }`;
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    const m = /(\d+\.\d+(?:\.\d+)?)/.exec(stdout);
    if (m) return m[1].replace(/\.0$/, '') === '2.11' && /2\.11\.1/.test(stdout) ? '2.11.1' : m[1];
  }
  // à défaut : le nom du dossier (BizHawk-2.11.1-win-x64)
  const m = /(\d+\.\d+(?:\.\d+)?)/.exec(dirname(exe));
  return m ? m[1] : '';
}

/** Ce que l'appli dit d'une version : ok, ou ce qui ne va pas. */
export function versionVerdict(v) {
  if (!v) return { ok: null, text: 'Version inconnue : vérifie que c\'est bien la 2.11.1.' };
  if (v === WANTED) return { ok: true, text: `BizHawk ${v} : parfait.` };
  const [a, b, c = 0] = v.split('.').map(Number);
  if (a === 2 && b === 11 && c === 0) return { ok: false, text: 'BizHawk 2.11 ne marche pas avec Archipelago pour Noir/Blanc. Installe la 2.11.1.' };
  if (a < 2 || (a === 2 && b <= 10)) return { ok: false, text: `BizHawk ${v} est trop ancien : avec Archipelago, coupe « AutoSaveRam » (Config > Customize > Advanced) ou installe la 2.11.1.` };
  return { ok: null, text: `BizHawk ${v} est plus récent que la 2.11.1 conseillée : ça devrait aller.` };
}

/**
 * Télécharge et décompresse BizHawk 2.11.1 dans `dir`. `onProgress(fraction, text)`. → chemin d'EmuHawk.exe.
 */
export async function install(dir, onProgress = () => {}) {
  mkdirSync(dir, { recursive: true });
  const zip = join(os.tmpdir(), `BizHawk-${WANTED}-${Date.now()}.zip`);
  onProgress(0, 'Téléchargement de BizHawk…');
  const res = await fetch(DOWNLOAD_URL, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Téléchargement impossible (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  const count = new Transform({
    transform(chunk, _enc, cb) {
      got += chunk.length;
      if (total) onProgress(Math.min(0.9, (got / total) * 0.9), `Téléchargement… ${Math.round(got / 1048576)} / ${Math.round(total / 1048576)} Mo`);
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), count, createWriteStream(zip));
  onProgress(0.92, 'Décompression…');
  if (process.platform === 'win32') {
    const ps = `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`;
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 600000 });
    if (r.err) throw new Error(`Décompression impossible : ${r.stderr.trim() || r.err.message}`);
  } else {
    const r = await run('unzip', ['-o', '-q', zip, '-d', dir], { timeout: 600000 });
    if (r.err) throw new Error(`Décompression impossible : ${r.stderr.trim() || r.err.message}`);
  }
  rmSync(zip, { force: true });
  const exe = findAll([], dir)[0] || join(dir, 'EmuHawk.exe');
  if (!existsSync(exe)) throw new Error('EmuHawk.exe introuvable après la décompression');
  onProgress(1, 'BizHawk est installé.');
  return exe;
}

/** Le dossier de BizHawk (celui d'EmuHawk.exe), où sont SaveRAM et State. */
export const homeOf = (exe) => (exe ? dirname(exe) : '');

/** Lit config.ini de BizHawk si on en a besoin (chemins personnalisés). null si absent ou illisible. */
export function readConfig(exe) {
  try {
    return JSON.parse(readFileSync(join(homeOf(exe), 'config.ini'), 'utf8'));
  } catch {
    return null;
  }
}
