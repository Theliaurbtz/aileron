// Reconnaître une ROM : console, code du jeu, région et langue, et son nom dans le catalogue de Souldew.
import { openSync, readSync, closeSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { identifyRom } from '../vendor/souldew/shared/romid.mjs';

export const ROM_EXT = ['nds', 'srl', 'gba', 'gb', 'gbc', 'sgb'];
/** Archives acceptées : la ROM qu'elles contiennent est extraite dans le dossier de l'appli. */
export const ARCHIVE_EXT = ['zip'];

// La 4e lettre du code d'un jeu DS / GBA : la région et la langue de la cartouche.
const REGION = {
  O: { region: 'USA / Europe', lang: 'en', label: 'Anglais (USA / Europe)' },
  E: { region: 'USA', lang: 'en', label: 'Anglais (USA)' },
  P: { region: 'Europe', lang: 'en', label: 'Anglais (Europe)' },
  F: { region: 'Europe', lang: 'fr', label: 'Français' },
  D: { region: 'Europe', lang: 'de', label: 'Allemand' },
  S: { region: 'Europe', lang: 'es', label: 'Espagnol' },
  I: { region: 'Europe', lang: 'it', label: 'Italien' },
  J: { region: 'Japon', lang: 'ja', label: 'Japonais' },
  K: { region: 'Corée', lang: 'ko', label: 'Coréen' },
};

// Noms français des jeux que l'appli suit en direct (les autres gardent le nom du catalogue).
const FR_NAMES = {
  'pokemon-black': 'Pokémon Version Noire',
  'pokemon-white': 'Pokémon Version Blanche',
  'pokemon-black-2': 'Pokémon Version Noire 2',
  'pokemon-white-2': 'Pokémon Version Blanche 2',
  'pokemon-red': 'Pokémon Version Rouge',
  'pokemon-blue': 'Pokémon Version Bleue',
  'pokemon-yellow': 'Pokémon Version Jaune',
  'pokemon-gold': 'Pokémon Version Or',
  'pokemon-silver': 'Pokémon Version Argent',
  'pokemon-crystal': 'Pokémon Version Cristal',
  'pokemon-ruby': 'Pokémon Version Rubis',
  'pokemon-sapphire': 'Pokémon Version Saphir',
  'pokemon-emerald': 'Pokémon Version Émeraude',
  'pokemon-firered': 'Pokémon Version Rouge Feu',
  'pokemon-leafgreen': 'Pokémon Version Vert Feuille',
  'pokemon-diamond': 'Pokémon Version Diamant',
  'pokemon-pearl': 'Pokémon Version Perle',
  'pokemon-platinum': 'Pokémon Version Platine',
  'pokemon-heartgold': 'Pokémon Version Or HeartGold',
  'pokemon-soulsilver': 'Pokémon Version Argent SoulSilver',
};

let CATALOG = null;
function catalog(sharedDir) {
  if (!CATALOG) {
    try {
      CATALOG = JSON.parse(readFileSync(join(sharedDir, 'data', 'catalog.json'), 'utf8')).games || [];
    } catch {
      CATALOG = [];
    }
  }
  return CATALOG;
}

function head(file, n = 0x200) {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(n);
    const got = readSync(fd, b, 0, n, 0);
    return new Uint8Array(b.buffer, b.byteOffset, got);
  } finally {
    closeSync(fd);
  }
}

/** Une vraie ROM DS a, dans son en-tête, la somme de contrôle du logo Nintendo (0xCF56 en 0x15C). */
export function ndsHeaderOk(h) {
  if (typeof h === 'string') h = head(h);
  return !!h && h.length >= 0x160 && h[0x15c] === 0x56 && h[0x15d] === 0xcf;
}

/** Les extensions des sauvegardes en jeu (celle du menu du jeu) que l'appli sait importer. */
export const SAVE_EXT = ['saveram', 'sav', 'dsv', 'srm', 'fla', 'sa1', 'eep'];

/**
 * Ce qu'est un fichier qui n'est pas une ROM reconnue, pour expliquer quoi en faire :
 * 'state' (sauvegarde d'état de BizHawk, même renommée), 'save' (sauvegarde en jeu), 'rom-bad' (.nds sans en-tête de
 * ROM) ou 'other'.
 */
export function whatIsFile(file) {
  const name = basename(file);
  const ext = extname(file).slice(1).toLowerCase();
  let h;
  try {
    h = head(file);
  } catch {
    return 'other';
  }
  const isZip = h.length >= 4 && h[0] === 0x50 && h[1] === 0x4b && h[2] === 0x03 && h[3] === 0x04;
  if (/\.(QuickSave\d+|State)(\.|$)/i.test(name) || ext === 'state') return 'state';
  if (isZip && ext !== 'zip') {
    // (les états de BizHawk sont des zips avec Core.bin et Framebuffer.bmp)
    try {
      const buf = readFileSync(file);
      if (buf.includes('Core.bin') || buf.includes('Framebuffer.bmp')) return 'state';
    } catch { /* illisible */ }
  }
  if (SAVE_EXT.includes(ext)) return 'save';
  if (ROM_EXT.includes(ext)) return 'rom-bad';
  return 'other';
}

/** Les jeux anglais que demande Archipelago pour Noir/Blanc (les patchs sont faits sur eux). */
export const AP_ENGLISH_CODES = ['IRBO', 'IRAO'];

/**
 * → { system, title, code, region, lang, langLabel, gameId, name, gen } ou null si ce n'est pas une ROM reconnue.
 */
export function identifyFile(file, sharedDir) {
  const ext = extname(file).slice(1).toLowerCase();
  if (!ROM_EXT.includes(ext)) return null;
  const h = head(file);
  const id = identifyRom(h, ext);
  if (!id) return null;
  // (un fichier renommé en .nds n'est pas une ROM : sans cet en-tête, l'émulateur tomberait sur son menu)
  if (id.system === 'nds' && !ndsHeaderOk(h)) return null;
  const code = String(id.code || '').trim().toUpperCase();
  const title = String(id.title || '').trim();
  const games = catalog(sharedDir);
  let game = null;
  if (id.system === 'nds' || id.system === 'gba') {
    const serial = (g) => String(g.serial || g.gameCode || '').toUpperCase();
    game = games.find((g) => g.system === id.system && serial(g) === code)
      || games.find((g) => g.system === id.system && !g.variantOf && serial(g).slice(0, 3) === code.slice(0, 3));
  } else {
    game = games.find((g) => (g.system === 'gb' || g.system === 'gbc') && g.headerTitle && title.toUpperCase().startsWith(String(g.headerTitle).toUpperCase()));
  }
  const reg = (id.system === 'nds' || id.system === 'gba') && code.length === 4 ? REGION[code[3]] || null : null;
  const lang = reg?.lang || 'en';
  const baseId = game ? game.variantOf || game.id : null;
  // (l'identifiant de la version dans cette langue : celui du catalogue, sinon le jeu de base + la langue)
  const gameId = !game ? null : game.variantOf || lang === 'en' || String(game.serial || '').toUpperCase() === code ? game.id : `${game.id}-${lang}`;
  return {
    system: id.system,
    title,
    code,
    region: reg?.region || (game?.region ?? ''),
    lang,
    langLabel: reg?.label || '',
    gameId,
    baseId,
    gen: game?.generation || null,
    name: (game && (FR_NAMES[baseId] || game.title)) || basename(file, extname(file)),
    color: game?.color || null,
  };
}

/** Empreinte rapide d'un fichier (taille + date) pour savoir s'il a changé. */
export function fileStamp(file) {
  const s = statSync(file);
  return `${s.size}:${Math.round(s.mtimeMs)}`;
}

/** SHA-1 d'un fichier, en morceaux (une ROM DS fait 256 Mo). */
export function sha1File(file) {
  const h = createHash('sha1');
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(4 * 1024 * 1024);
  try {
    let n;
    let pos = 0;
    while ((n = readSync(fd, buf, 0, buf.length, pos)) > 0) {
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

/**
 * Le nom de joueur qu'Archipelago écrit dans une ROM Noir/Blanc patchée (en-tête, 0xA0-0xBF), ou '' (ROM non patchée).
 * Le client BizHawk d'Archipelago le lit et s'en sert pour se connecter.
 */
export function apSlotName(file) {
  try {
    const h = head(file, 0x200);
    if (!(h[0x9d] & 0x80) && !h.subarray(0xa0, 0xc0).some((b) => b)) return '';
    const raw = h.subarray(0xa0, 0xc0);
    const end = raw.indexOf(0);
    const name = Buffer.from(raw.subarray(0, end < 0 ? raw.length : end)).toString('utf8').trim();
    return /^[\x20-\x7e\u00a0-\uffff]+$/.test(name) ? name : '';
  } catch {
    return '';
  }
}
