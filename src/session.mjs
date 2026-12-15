// Une partie : prépare le dossier de session, la session Lua (.luases) avec le script compagnon et, en mode
// Archipelago, le connecteur d'Archipelago, puis lance EmuHawk. Parle au script Lua par fichiers (cmd.txt / ack.txt).
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const COMPANION_SRC = join(HERE, '..', 'lua', 'compagnon.lua');

// une chaîne Lua « longue » qui ne peut pas être coupée par son contenu
const luaLong = (s) => {
  let eq = '=';
  while (String(s).includes(`]${eq}]`)) eq += '=';
  return `[${eq}[${s}]${eq}]`;
};

export class Session {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.dir = join(dataDir, 'session');
    this.proc = null;
    this.seq = 0;
    this.lines = [];
    this.game = null;
  }

  get running() {
    return !!this.proc && this.proc.exitCode === null;
  }

  /**
   * Lance `game` dans EmuHawk. opts = { emuhawk, connector (chemin du connecteur d'Archipelago ou ''), live, interval,
   * autosaveMin }. → { pid, luases }.
   */
  launch(game, opts, onExit = () => {}) {
    if (this.running) throw new Error('Un jeu tourne déjà : ferme BizHawk d\'abord.');
    if (!opts.emuhawk || !existsSync(opts.emuhawk)) throw new Error('BizHawk (EmuHawk.exe) est introuvable : choisis-le dans les réglages.');
    if (!existsSync(game.path)) throw new Error(`La ROM est introuvable : ${game.path}`);
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    const luaDir = join(this.dataDir, 'lua');
    mkdirSync(luaDir, { recursive: true });
    // (le script est copié hors de l'archive de l'appli : BizHawk doit pouvoir le lire)
    const companion = join(luaDir, 'compagnon.lua');
    writeFileSync(companion, readFileSync(COMPANION_SRC));
    const autosaveDir = join(this.dataDir, 'autosave');
    const thumbsDir = join(this.dataDir, 'thumbs');
    mkdirSync(autosaveDir, { recursive: true });
    mkdirSync(thumbsDir, { recursive: true });
    const boot = join(this.dir, 'boot.lua');
    writeFileSync(boot, [
      '-- généré par Aileron à chaque lancement',
      `AILERON = { dir = ${luaLong(this.dir)}, live = ${opts.live !== false}, interval = ${Number(opts.interval) || 20},`,
      `  autosave = ${Number(opts.autosaveMin) || 0}, autosaveDir = ${luaLong(autosaveDir)}, thumbsDir = ${luaLong(thumbsDir)} }`,
      `dofile(${luaLong(companion)})`,
      '',
    ].join('\n'));
    const ses = join(this.dir, 'aileron.luases');
    const lines = [`1 ${boot}`];
    if (opts.connector) lines.push(`1 ${opts.connector}`);
    writeFileSync(ses, `${lines.join('\r\n')}\r\n`);
    this.seq = 0;
    this.lines = [];
    this.game = game;
    this.proc = spawn(opts.emuhawk, [`--lua=${ses}`, game.path], { cwd: dirname(opts.emuhawk), detached: false, stdio: 'ignore', windowsHide: false });
    const proc = this.proc;
    proc.once('exit', (code) => {
      if (this.proc === proc) this.proc = null;
      onExit(code);
    });
    proc.once('error', (e) => {
      if (this.proc === proc) this.proc = null;
      onExit(-1, e);
    });
    return { pid: proc.pid, luases: ses };
  }

  stop() {
    if (this.running) this.proc.kill();
  }

  /** Ce que le script Lua a dit du jeu (info.json), ou null. */
  info() {
    try {
      return JSON.parse(readFileSync(join(this.dir, 'info.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** Le script Lua tourne-t-il (il écrit alive.txt toutes les secondes) ? */
  alive() {
    try {
      const t = Number(readFileSync(join(this.dir, 'alive.txt'), 'utf8'));
      return Date.now() / 1000 - t < 10;
    } catch {
      return false;
    }
  }

  /** Envoie un ordre au script Lua et attend sa réponse. → { ok, detail } */
  async command(cmd, ...args) {
    if (!this.running) throw new Error('Aucun jeu ne tourne.');
    if (args.some((a) => /[|\r\n]/.test(String(a)))) throw new Error('Caractère interdit dans l\'ordre');
    const seq = ++this.seq;
    this.lines.push([seq, cmd, ...args].join('|'));
    this.lines = this.lines.slice(-20);
    const f = join(this.dir, 'cmd.txt');
    writeFileSync(`${f}.tmp`, `${this.lines.join('\n')}\n`);
    rmSync(f, { force: true });
    copyFileSync(`${f}.tmp`, f);
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        const [s, st, detail] = readFileSync(join(this.dir, 'ack.txt'), 'utf8').split('|');
        if (Number(s) >= seq) return { ok: st === 'ok', detail: detail || '' };
      } catch {
        // pas encore
      }
    }
    return { ok: false, detail: 'BizHawk n\'a pas répondu (le jeu est peut-être en pause).' };
  }
}
