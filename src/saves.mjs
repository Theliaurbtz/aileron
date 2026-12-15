// Les sauvegardes, rangées là où BizHawk les range lui-même : tes sauvegardes BizHawk existantes restent valables, et
// celles faites avec l'appli marchent aussi dans BizHawk seul.
//   - Sauvegarde « en jeu » (pile) : <BizHawk>/<Console>/SaveRAM/<nom du jeu>.SaveRAM
//   - Sauvegardes d'état rapides  : <BizHawk>/<Console>/State/<nom du jeu>.<cœur>.QuickSave<N>.State
//   - Sauvegardes nommées (appli) : <données de l'appli>/saves/<jeu>/<nom>.State (format BizHawk, chargées par Lua)
//   - Sauvegardes automatiques    : <données de l'appli>/autosave/<empreinte>_auto<1-3>.State
// L'émulateur intégré (DeSmuME) a ses propres fichiers, dans le dossier de l'appli :
//   - Sauvegarde en jeu (brute)  : <données>/sram/<jeu>.sav (reprise de BizHawk au premier lancement)
//   - Sauvegardes d'état         : <données>/etats/<jeu>/rapide-<N>.state, auto-<1-3>.state, <date>_<nom>.state
import { readdirSync, statSync, readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, renameSync, rmSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { normalizeSave, saveFamily, familySize, sizeText } from '../vendor/souldew/shared/savefile.mjs';

export const SYSTEM_DIRS = { nds: 'NDS', gba: 'GBA', gb: 'Gameboy', gbc: 'Gameboy', sgb: 'Gameboy' };

/** Le nom de fichier que BizHawk tire du nom du jeu (Extensions.FilesystemSafeName). */
export function safeName(name) {
  return String(name || '')
    .replace(/\//g, '+')
    .replace(/\|/g, '+')
    .replace(/:/g, ' -')
    .replace(/"/g, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\.+$/, '');
}

const loose = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// Les fichiers d'un dossier et de ses sous-dossiers (profondeur limitée : le dossier de BizHawk n'est pas immense).
function walk(dir, depth, out = []) {
  let names = [];
  try {
    names = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of names) {
    const p = join(dir, d.name);
    if (d.isDirectory()) {
      if (depth > 0 && !/^(dll|Firmware|Lua|gamedb|overlay|Shaders|NuGet|ExternalTools|Movies|Screenshots|Cheats|Tools)$/i.test(d.name)) walk(p, depth - 1, out);
    } else out.push(p);
  }
  return out;
}

// ---- miniatures : l'image d'écran rangée dans l'état BizHawk (un .zip avec Framebuffer.bmp) -------------------------

/** Lit un fichier d'une archive zip (sans dépendance). null s'il n'y est pas. */
export function zipEntry(buf, wanted) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  // fin du répertoire central
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= b.length; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) return null;
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const nlen = b.readUInt16LE(p + 28);
    const xlen = b.readUInt16LE(p + 30);
    const clen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nlen);
    if (wanted(name)) {
      const ln = b.readUInt16LE(local + 26);
      const lx = b.readUInt16LE(local + 28);
      const start = local + 30 + ln + lx;
      const data = b.subarray(start, start + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      return null;
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}

function thumbFromState(file) {
  try {
    const bmp = zipEntry(readFileSync(file), (n) => /^framebuffer\.bmp$/i.test(n));
    return bmp ? `data:image/bmp;base64,${bmp.toString('base64')}` : null;
  } catch {
    return null;
  }
}

function thumbFromPng(file) {
  try {
    return existsSync(file) ? `data:image/png;base64,${readFileSync(file).toString('base64')}` : null;
  } catch {
    return null;
  }
}

// ---- liste des sauvegardes d'un jeu -----------------------------------------------------------------------------

/**
 * Toutes les sauvegardes d'état d'un jeu. `game` = l'entrée de la bibliothèque (bizName : le nom que BizHawk donne au
 * jeu, appris au premier lancement), `bizHome` = dossier de BizHawk, `dataDir` = dossier de l'appli.
 * → [{ kind: 'slot'|'named'|'auto', slot?, label, file, mtime, thumb }]
 */
export function listStates(game, bizHome, dataDir, { thumbs = true } = {}) {
  const out = [];
  const labels = readLabels(dataDir, game.id);
  const thumbsDir = join(dataDir, 'thumbs');
  if (bizHome && game.bizName) {
    const want = loose(safeName(game.bizName));
    const sysDir = SYSTEM_DIRS[game.system];
    const roots = [sysDir ? join(bizHome, sysDir) : null, bizHome].filter(Boolean);
    const seen = new Set();
    for (const root of roots) {
      for (const f of walk(root, root === bizHome ? 3 : 2)) {
        if (seen.has(f)) continue;
        seen.add(f);
        const m = /^(.*)\.([^.]+)\.QuickSave(\d)\.State$/i.exec(basename(f));
        if (!m || loose(m[1]) !== want) continue;
        const slot = Number(m[3]) === 0 ? 10 : Number(m[3]);
        const st = statSync(f);
        const png = join(thumbsDir, `${game.romHash || ''}_QuickSave${m[3]}.png`);
        out.push({
          kind: 'slot', slot, core: m[2], file: f, mtime: st.mtimeMs,
          label: labels[f] || `Emplacement ${slot}`,
          thumb: thumbs ? (existsSync(png) && statSync(png).mtimeMs >= st.mtimeMs - 5000 ? thumbFromPng(png) : null) || thumbFromState(f) : null,
        });
      }
    }
  }
  const named = join(dataDir, 'saves', game.id);
  for (const f of walk(named, 0)) {
    if (!/\.State$/i.test(f)) continue;
    const st = statSync(f);
    out.push({ kind: 'named', file: f, mtime: st.mtimeMs, label: labels[f] || basename(f, '.State'), thumb: thumbs ? thumbFromPng(f.replace(/\.State$/i, '.png')) || thumbFromState(f) : null });
  }
  if (game.romHash) {
    for (const n of [1, 2, 3]) {
      const f = join(dataDir, 'autosave', `${game.romHash}_auto${n}.State`);
      if (!existsSync(f)) continue;
      const st = statSync(f);
      out.push({ kind: 'auto', file: f, mtime: st.mtimeMs, label: n === 1 ? 'Sauvegarde auto (la plus récente)' : `Sauvegarde auto ${n}`, thumb: thumbs ? thumbFromPng(f.replace(/\.State$/i, '.png')) || thumbFromState(f) : null });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

const labelsFile = (dataDir, gameId) => join(dataDir, 'saves', gameId, 'labels.json');
function readLabels(dataDir, gameId) {
  try {
    return JSON.parse(readFileSync(labelsFile(dataDir, gameId), 'utf8'));
  } catch {
    return {};
  }
}

export function setLabel(dataDir, gameId, file, label) {
  const f = labelsFile(dataDir, gameId);
  mkdirSync(dirname(f), { recursive: true });
  const l = readLabels(dataDir, gameId);
  if (label) l[file] = String(label).slice(0, 80);
  else delete l[file];
  writeFileSync(f, JSON.stringify(l, null, 2));
}

/** Un nom de fichier sûr pour une nouvelle sauvegarde nommée. */
export function namedPath(dataDir, gameId, label) {
  const dir = join(dataDir, 'saves', gameId);
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = `${stamp}_${String(label || 'sauvegarde').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 40) || 'sauvegarde'}`;
  return join(dir, `${base}.State`);
}

export function deleteState(file, dataDir) {
  const inApp = ['saves', 'autosave', 'etats'].some((d) => file.startsWith(join(dataDir, d)));
  // (une sauvegarde de BizHawk n'est jamais effacée : elle est mise de côté dans la corbeille de l'appli)
  const bin = join(dataDir, 'corbeille');
  mkdirSync(bin, { recursive: true });
  const to = join(bin, `${Date.now()}_${basename(file)}`);
  if (inApp) {
    renameSync(file, to);
    const png = file.replace(/\.state$/i, '.png');
    if (existsSync(png)) rmSync(png, { force: true });
  } else {
    copyFileSync(file, to);
    rmSync(file);
  }
  return to;
}

// ---- sauvegarde en jeu (SaveRAM) --------------------------------------------------------------------------------

/** Où BizHawk garde la sauvegarde en jeu de ce jeu : le fichier existant s'il y en a un, sinon l'endroit par défaut. */
export function saveRamPath(game, bizHome) {
  if (!bizHome || !game.bizName) return null;
  const name = `${safeName(game.bizName)}.SaveRAM`;
  const sysDir = SYSTEM_DIRS[game.system];
  for (const f of walk(sysDir ? join(bizHome, sysDir) : bizHome, 2)) if (basename(f).toLowerCase() === name.toLowerCase()) return f;
  for (const f of walk(bizHome, 3)) if (basename(f).toLowerCase() === name.toLowerCase()) return f;
  return join(bizHome, sysDir || game.system.toUpperCase(), 'SaveRAM', name);
}

const NOTES = {
  dsv: 'Le bloc de fin de DeSmuME a été retiré.',
  padded: 'Le fichier était un peu court : complété comme une puce vide.',
  padTrimmed: 'Le remplissage en trop a été retiré.',
  gbaClockDropped: 'L\'horloge ajoutée par un autre émulateur a été retirée.',
  clockKept: 'L\'horloge du jeu est gardée.',
  clockWidened: 'L\'horloge du jeu a été convertie.',
  clockDropped: 'L\'horloge inutile a été retirée.',
};

/**
 * Vérifie un fichier de sauvegarde (.sav, .srm, .dsv…) pour ce jeu, sans rien écrire.
 * → { ok, bytes, size, notes: [texte], warn: texte|null, target }
 */
export function checkSaveImport(game, bizHome, file) {
  const raw = new Uint8Array(readFileSync(file));
  let norm;
  try {
    norm = normalizeSave(raw, game.system === 'sgb' ? 'gb' : game.system, { expected: familySize(game.baseId) });
  } catch (e) {
    const msg = {
      saveImportSize: `Cette taille (${sizeText(raw.length)}) ne correspond pas à une sauvegarde de cette console.`,
      saveImportEmpty: 'Ce fichier ne contient aucune sauvegarde.',
      saveImportNocash: 'Format de No$GBA : exporte d\'abord une sauvegarde brute (.sav).',
      saveImportSystem: 'Les sauvegardes de cette console ne peuvent pas être importées.',
    }[e?.code] || e?.message || 'Fichier illisible.';
    return { ok: false, error: msg };
  }
  const fam = saveFamily(norm.bytes, game.system);
  let warn = null;
  if (game.gen === 5 && fam && !['bw', 'b2w2', 'gen5'].includes(fam)) warn = 'Ce fichier ressemble à la sauvegarde d\'un autre jeu.';
  if (game.gen === 5 && fam === 'b2w2' && /black-2|white-2/.test(game.baseId || '') === false) warn = 'Ce fichier ressemble à une sauvegarde de Noir 2 / Blanc 2.';
  const target = saveRamPath(game, bizHome);
  return { ok: true, size: norm.size, notes: norm.notes.map((n) => NOTES[n]).filter(Boolean), warn, target, bytes: norm.bytes, needsLaunch: !target };
}

/** Remplace la sauvegarde en jeu (une copie de l'ancienne est gardée). BizHawk doit être fermé. */
export function importSaveRam(game, bizHome, dataDir, file, target = null) {
  const c = checkSaveImport(game, bizHome, file);
  if (!c.ok) throw new Error(c.error);
  if (target) c.target = target;
  if (!c.target) throw new Error('Lance le jeu une fois avec l\'appli pour que BizHawk lui donne un nom, puis recommence.');
  mkdirSync(dirname(c.target), { recursive: true });
  let backup = null;
  if (existsSync(c.target)) {
    const dir = join(dataDir, 'backups', game.id);
    mkdirSync(dir, { recursive: true });
    backup = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${basename(c.target)}`);
    copyFileSync(c.target, backup);
  }
  writeFileSync(c.target, c.bytes);
  return { target: c.target, backup, notes: c.notes, warn: c.warn };
}

/** Copie la sauvegarde en jeu vers un fichier .sav (pour l'utiliser ailleurs). */
export function exportSaveRam(game, bizHome, to) {
  const src = saveRamPath(game, bizHome);
  if (!src || !existsSync(src)) throw new Error('Aucune sauvegarde en jeu pour ce jeu pour l\'instant.');
  copyFileSync(src, to);
  return to;
}

export function saveRamInfo(game, bizHome) {
  const p = saveRamPath(game, bizHome);
  if (!p || !existsSync(p)) return { path: p, exists: false };
  const st = statSync(p);
  return { path: p, exists: true, size: st.size, mtime: st.mtimeMs };
}

// ---- émulateur intégré ------------------------------------------------------------------------------------------

export const statesDir = (dataDir, gameId) => join(dataDir, 'etats', gameId);
export const sramFile = (dataDir, gameId) => join(dataDir, 'sram', `${gameId}.sav`);

/** Chemin d'une sauvegarde d'état de l'émulateur intégré. kind : 'slot' (slot 1-10) | 'auto' | 'named'. */
export function integratedStatePath(dataDir, gameId, { kind, slot = 1, label = '' }) {
  const dir = statesDir(dataDir, gameId);
  mkdirSync(dir, { recursive: true });
  if (kind === 'slot') return join(dir, `rapide-${Math.max(1, Math.min(10, Number(slot) || 1))}.state`);
  if (kind === 'auto') return join(dir, 'auto-1.state');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = `${stamp}_${String(label || 'sauvegarde').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 40) || 'sauvegarde'}`;
  return join(dir, `${base}.state`);
}

/** Écrit une sauvegarde d'état (et sa miniature) ; les sauvegardes auto tournent sur 3 fichiers. */
export function writeIntegratedState(dataDir, gameId, { kind, slot, label }, state, png) {
  const file = integratedStatePath(dataDir, gameId, { kind, slot, label });
  if (kind === 'auto') {
    const dir = dirname(file);
    for (const n of [2, 1]) {
      for (const ext of ['state', 'png']) {
        const from = join(dir, `auto-${n}.${ext}`);
        if (existsSync(from)) renameSync(from, join(dir, `auto-${n + 1}.${ext}`));
      }
    }
  }
  writeFileSync(`${file}.tmp`, state);
  renameSync(`${file}.tmp`, file);
  const pngFile = file.replace(/\.state$/i, '.png');
  if (png?.length) writeFileSync(pngFile, png);
  else rmSync(pngFile, { force: true });
  if (kind === 'named' && label) setLabel(dataDir, gameId, file, label);
  return file;
}

export function listIntegrated(game, dataDir, { thumbs = true } = {}) {
  const out = [];
  const labels = readLabels(dataDir, game.id);
  for (const f of walk(statesDir(dataDir, game.id), 0)) {
    if (!/\.state$/i.test(f)) continue;
    const st = statSync(f);
    const name = basename(f);
    const slot = /^rapide-(\d+)\.state$/i.exec(name);
    const auto = /^auto-(\d)\.state$/i.exec(name);
    const kind = slot ? 'slot' : auto ? 'auto' : 'named';
    const label = labels[f] || (slot ? `Emplacement ${slot[1]}` : auto ? (auto[1] === '1' ? 'Sauvegarde auto (la plus récente)' : `Sauvegarde auto ${auto[1]}`) : name.replace(/^[\dT-]{19}_/, '').replace(/\.state$/i, ''));
    out.push({ kind, slot: slot ? Number(slot[1]) : undefined, engine: 'integre', file: f, mtime: st.mtimeMs, label, thumb: thumbs ? thumbFromPng(f.replace(/\.state$/i, '.png')) : null });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** La sauvegarde en jeu de l'émulateur intégré (brute) ou null. */
export function readSram(dataDir, gameId) {
  const f = sramFile(dataDir, gameId);
  return existsSync(f) ? new Uint8Array(readFileSync(f)) : null;
}

/** Écrit la sauvegarde en jeu ; l'ancienne est gardée (une copie par heure, les 12 dernières). */
export function writeSram(dataDir, gameId, bytes) {
  const f = sramFile(dataDir, gameId);
  mkdirSync(dirname(f), { recursive: true });
  if (existsSync(f)) {
    const dir = join(dataDir, 'backups', gameId);
    mkdirSync(dir, { recursive: true });
    const hour = new Date().toISOString().slice(0, 13).replace(/[:T]/g, '-');
    const bk = join(dir, `sram-${hour}.sav`);
    if (!existsSync(bk)) copyFileSync(f, bk);
    const old = readdirSync(dir).filter((n) => /^sram-.*\.sav$/.test(n)).sort();
    for (const n of old.slice(0, Math.max(0, old.length - 12))) rmSync(join(dir, n), { force: true });
  }
  writeFileSync(`${f}.tmp`, bytes);
  renameSync(`${f}.tmp`, f);
  return f;
}

/**
 * La sauvegarde en jeu de BizHawk pour ce jeu, si on la reconnaît : son nom connu (bizName), sinon un fichier
 * .SaveRAM du dossier NDS de BizHawk dont le nom ressemble au jeu (« Black », le nom de la ROM…).
 * → { file, bytes, notes } ou null
 */
export function findBizhawkSaveRam(game, bizHome) {
  if (!bizHome) return null;
  const files = [];
  const known = saveRamPath(game, bizHome);
  if (known && existsSync(known)) files.push([known, 100]);
  const sysDir = SYSTEM_DIRS[game.system];
  const words = [loose(basename(game.path || '').replace(/\.[^.]+$/, '')), loose(game.title), loose(game.bizName)].filter((w) => w.length >= 4);
  const kw = [];
  if (/black/.test(game.baseId || '')) kw.push('black', 'noire', 'noir');
  if (/white/.test(game.baseId || '')) kw.push('white', 'blanche', 'blanc');
  const other = /black/.test(game.baseId || '') ? ['white', 'blanc'] : /white/.test(game.baseId || '') ? ['black', 'noir'] : [];
  const isTwo = /-2$|2$/.test(game.baseId || '');
  for (const f of walk(join(bizHome, sysDir || ''), 2)) {
    if (!/\.SaveRAM$/i.test(f) || f === known) continue;
    const n = loose(basename(f, '.SaveRAM'));
    let score = 0;
    if (words.some((w) => n === w)) score = 90;
    else if (words.some((w) => n.includes(w) || w.includes(n))) score = 60;
    else if (kw.some((k) => n.includes(k)) && !other.some((k) => n.includes(k)) && /2/.test(n.replace(/\d{4}/g, '')) === isTwo) score = 40;
    if (score) files.push([f, score]);
  }
  files.sort((a, b) => b[1] - a[1] || statSync(b[0]).mtimeMs - statSync(a[0]).mtimeMs);
  for (const [file] of files) {
    const c = checkSaveImport(game, null, file);
    if (c.ok && !c.warn) return { file, bytes: c.bytes, notes: c.notes };
  }
  return null;
}
