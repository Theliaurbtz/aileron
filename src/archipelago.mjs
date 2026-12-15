// Archipelago : trouver l'installation, le connecteur Lua de BizHawk, le client, et régler `rom_start` dans host.yaml
// pour qu'Archipelago lance les jeux à travers l'appli.
import { existsSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

export const CONNECTOR = join('data', 'lua', 'connector_bizhawk_generic.lua');

export function candidates(extra = '') {
  const pd = process.env.ProgramData || 'C:\\ProgramData';
  const lad = process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
  return [...new Set([extra, join(pd, 'Archipelago'), join(lad, 'Programs', 'Archipelago'), 'C:\\Archipelago', join(os.homedir(), 'Archipelago')].filter(Boolean))];
}

/** Le dossier d'Archipelago (celui qui contient le connecteur), ou ''. */
export function find(extra = '') {
  return candidates(extra).find((d) => existsSync(join(d, CONNECTOR))) || '';
}

export const connectorOf = (dir) => (dir && existsSync(join(dir, CONNECTOR)) ? join(dir, CONNECTOR) : '');
export const clientOf = (dir) => {
  if (!dir) return '';
  for (const n of ['ArchipelagoBizHawkClient.exe', 'ArchipelagoLauncher.exe']) if (existsSync(join(dir, n))) return join(dir, n);
  return '';
};

/**
 * La commande qui ouvre le client BizHawk d'Archipelago, déjà réglé : `connect` (adresse du serveur), `password`,
 * `patch` (un .apblack : le client crée la ROM et la fait lancer). → { cmd, args, cwd } ou null.
 * Les installations récentes n'ont plus d'ArchipelagoBizHawkClient.exe : on passe par le lanceur (« BizHawk Client »).
 * Pour les essais : un dossier de sources d'Archipelago (Launcher.py) est lancé avec AILERON_PYTHON.
 */
export function clientCommand(dir, { connect = '', password = '', patch = '', nogui = false } = {}) {
  if (!dir) return null;
  const extra = [];
  if (connect) extra.push('--connect', connect);
  if (password) extra.push('--password', password);
  if (nogui) extra.push('--nogui');
  if (patch) extra.push(patch);
  const direct = join(dir, 'ArchipelagoBizHawkClient.exe');
  if (existsSync(direct)) return { cmd: direct, args: extra, cwd: dir };
  const launcher = join(dir, 'ArchipelagoLauncher.exe');
  if (existsSync(launcher)) return { cmd: launcher, args: ['BizHawk Client', '--', ...extra], cwd: dir };
  if (process.env.AILERON_PYTHON && existsSync(join(dir, 'Launcher.py'))) return { cmd: process.env.AILERON_PYTHON, args: ['Launcher.py', 'BizHawk Client', '--', ...extra], cwd: dir };
  return null;
}

/** Les .apworld installés qui parlent de Pokémon Noir/Blanc (pour le dire à l'utilisateur). */
export function bwWorlds(dir) {
  const out = [];
  for (const sub of ['custom_worlds', 'lib/worlds', 'worlds']) {
    try {
      for (const n of readdirSync(join(dir, sub))) if (/pokemon_?bw|black.?white|pokemon_black/i.test(n)) out.push(n);
    } catch {
      // absent
    }
  }
  return out;
}

const hostFile = (dir) => join(dir, 'host.yaml');

/** Ce que host.yaml dit de BizHawk : { emuhawkPath, romStart, found }. */
export function readHost(dir) {
  const f = hostFile(dir);
  if (!dir || !existsSync(f)) return { found: false, emuhawkPath: '', romStart: '' };
  const text = readFileSync(f, 'utf8');
  const block = bizhawkBlock(text);
  const val = (key) => {
    if (!block) return '';
    const m = new RegExp(`^\\s+${key}:\\s*(.*)$`, 'm').exec(block.text);
    return m ? unquote(m[1].trim()) : '';
  };
  return { found: true, emuhawkPath: val('emuhawk_path'), romStart: val('rom_start') };
}

function unquote(v) {
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
    const inner = v.slice(1, -1);
    return v.startsWith("'") ? inner.replace(/''/g, "'") : inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return v;
}

const yamlQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

// Le bloc « bizhawkclient_options: » de host.yaml (jusqu'à la prochaine clé non indentée).
function bizhawkBlock(text) {
  const m = /^bizhawkclient_options:[^\n]*\n/m.exec(text);
  if (!m) return null;
  const start = m.index + m[0].length;
  const rest = text.slice(start);
  const end = rest.search(/^\S/m);
  const len = end < 0 ? rest.length : end;
  return { start, end: start + len, text: rest.slice(0, len) };
}

/**
 * Règle Archipelago pour qu'il lance les ROMs patchées par l'appli : rom_start = "<appli>" --ap-rom (Archipelago ajoute
 * le chemin de la ROM à la fin), et emuhawk_path = le BizHawk de l'appli. Une copie host.yaml.aileron-backup est gardée.
 * Archipelago doit être fermé : il réécrit host.yaml en quittant.
 */
export function setRomStart(dir, appExe, emuhawk = '') {
  const f = hostFile(dir);
  if (!existsSync(f)) throw new Error('host.yaml introuvable : lance Archipelago une fois pour qu\'il le crée.');
  let text = readFileSync(f, 'utf8');
  copyFileSync(f, `${f}.aileron-backup`);
  // (des barres obliques : Archipelago découpe la commande avec shlex, qui mange les « \ »)
  const cmd = `"${appExe.replace(/\\/g, '/')}" --ap-rom`;
  const lines = [`  rom_start: ${yamlQuote(cmd)}`];
  if (emuhawk) lines.push(`  emuhawk_path: ${yamlQuote(emuhawk)}`);
  let block = bizhawkBlock(text);
  if (!block) {
    text = `${text.replace(/\s*$/, '\n')}bizhawkclient_options:\n`;
    block = bizhawkBlock(text);
  }
  let body = block.text;
  for (const line of lines) {
    const key = line.trim().split(':')[0];
    const re = new RegExp(`^\\s+${key}:.*$`, 'm');
    body = re.test(body) ? body.replace(re, line) : `${line}\n${body}`;
  }
  text = text.slice(0, block.start) + body + text.slice(block.end);
  writeFileSync(f, text);
  return readHost(dir);
}
