// L'émulateur intégré côté processus principal : la fenêtre du jeu, ses fichiers (protocole aileron://), la sauvegarde
// en jeu, les sauvegardes d'état, le serveur « comme BizHawk » pour Archipelago et le panneau en direct.
import { app, BrowserWindow, protocol, ipcMain } from 'electron';
import { join, normalize, extname, sep } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync, createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { ApServer } from './apserver.mjs';
import { sha1File } from './roms.mjs';
import * as saves from './saves.mjs';

export const SCHEME = 'aileron';

/** À appeler avant que l'appli soit prête. */
export function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, codeCache: true } },
  ]);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.data': 'application/octet-stream',
};
const SERVED = ['src/ui/', 'vendor/emulatorjs/'];

export class Integrated {
  /**
   * @param {object} o
   * @param {string} o.root dossier de l'appli (src/.. )
   * @param {object} o.store
   * @param {string} o.dataDir
   * @param {object} o.live LiveEngine
   * @param {object} o.webPrefs
   * @param {(id: string, code: number) => void} o.onExit
   * @param {(ch: string, payload: any) => void} o.toAll
   * @param {() => string} o.bizHome
   */
  constructor(o) {
    Object.assign(this, o);
    this.win = null;
    this.game = null;
    this.apWanted = false;
    this.pending = new Map();
    this.seq = 0;
    this.flushWait = null;
    this.speed = 1;
    this.notice = '';
    this.server = new ApServer({
      answer: (line) => this.ask(line),
      idle: () => this.send('emu:ap-idle', {}),
    });
    this.server.on('status', (st) => this.send('emu:ap-status', st));
  }

  get running() {
    return !!(this.win && !this.win.isDestroyed());
  }

  send(ch, payload) {
    if (this.running) this.win.webContents.send(ch, payload);
  }

  /** Les fichiers de la page du jeu, du cœur et la ROM : aileron://app/… et aileron://game/rom/<id>. */
  installProtocol() {
    protocol.handle(SCHEME, async (req) => {
      const u = new URL(req.url);
      try {
        if (u.host === 'app') {
          const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
          if (!SERVED.some((p) => rel.startsWith(p)) || rel.includes('..')) return new Response('', { status: 404 });
          const file = normalize(join(this.root, rel));
          if (!file.startsWith(normalize(this.root) + sep)) return new Response('', { status: 404 });
          const body = await readFile(file);
          return new Response(body, { headers: { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' } });
        }
        if (u.host === 'game') {
          const m = /^\/rom\/([^/]+)/.exec(u.pathname);
          // seulement la ROM du jeu en cours
          if (!m || !this.game || m[1] !== this.game.id) return new Response('', { status: 404 });
          const st = await stat(this.game.path);
          return new Response(Readable.toWeb(createReadStream(this.game.path)), { headers: { 'content-type': 'application/octet-stream', 'content-length': String(st.size) } });
        }
      } catch (e) {
        console.warn('aileron://', u.pathname, e?.message);
        return new Response('', { status: 404 });
      }
      return new Response('', { status: 404 });
    });
  }

  /** Ouvre le jeu dans la fenêtre intégrée. */
  async open(game, { ap = false } = {}) {
    if (this.running) {
      if (this.game?.id === game.id) {
        this.win.show();
        this.win.focus();
        if (ap) await this.startAp();
        return { already: true };
      }
      await this.close();
    }
    this.game = game;
    this.apWanted = ap;
    this.speed = 1;
    this.notice = '';
    // première partie dans l'appli : reprendre la sauvegarde de BizHawk s'il y en a une
    if (!saves.readSram(this.dataDir, game.id)) {
      try {
        const found = saves.findBizhawkSaveRam(game, this.bizHome());
        if (found) {
          saves.writeSram(this.dataDir, game.id, found.bytes);
          this.notice = `Ta sauvegarde en jeu de BizHawk a été reprise (${found.file.split(/[\\/]/).pop()}).`;
        }
      } catch {
        // pas grave : le jeu démarre sans
      }
    }
    if (!game.sha1) {
      try {
        game.sha1 = (await sha1File(game.path)).toUpperCase();
        this.store.updateGame(game.id, { sha1: game.sha1 });
      } catch {
        game.sha1 = game.id;
      }
    }
    const b = this.store.get('playerBounds') || {};
    this.win = new BrowserWindow({
      width: b.width || 1180, height: b.height || 820, x: b.x, y: b.y, minWidth: 560, minHeight: 480,
      backgroundColor: '#14161b', title: `${game.name} – Aileron`, autoHideMenuBar: true,
      webPreferences: { ...this.webPrefs, backgroundThrottling: false },
    });
    const win = this.win;
    win.loadURL(`${SCHEME}://app/src/ui/player.html`);
    // (tests : la console de la page dans celle du processus)
    if (process.env.AILERON_SHOTS) win.webContents.on('console-message', (e) => console.log('[player]', e.message?.slice?.(0, 300)));
    win.on('close', (e) => {
      if (win.__flushed) return;
      // la sauvegarde en jeu d'abord (1,5 s au plus)
      e.preventDefault();
      this.store.set({ playerBounds: win.getBounds() });
      this.flush(1500).finally(() => {
        win.__flushed = true;
        if (!win.isDestroyed()) win.close();
      });
    });
    win.on('closed', () => {
      if (this.win === win) this.ended();
    });
    return { opened: true };
  }

  ended() {
    const id = this.game?.id;
    this.win = null;
    this.server.stop();
    this.live.stop();
    for (const [, p] of this.pending) p.resolve(JSON.stringify([{ type: 'ERROR', err: 'Emulator closed' }]));
    this.pending.clear();
    this.game = null;
    this.onExit(id, 0);
  }

  async close() {
    if (!this.running) return;
    const win = this.win;
    await new Promise((resolve) => {
      win.once('closed', resolve);
      win.close();
    });
  }

  flush(ms) {
    if (!this.running) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      this.flushWait = () => {
        clearTimeout(t);
        resolve();
      };
      this.send('emu:cmd', { cmd: 'flush' });
    });
  }

  command(cmd, extra = {}) {
    if (!this.running) throw new Error('Le jeu n\'est pas ouvert dans l\'émulateur intégré.');
    this.send('emu:cmd', { cmd, ...extra });
    return { ok: true };
  }

  async startAp() {
    this.apWanted = true;
    const port = await this.server.start();
    return port;
  }

  /** Une ligne du client d'Archipelago → la page du jeu → la réponse. */
  ask(line) {
    if (!this.running) return Promise.resolve(line === 'VERSION' ? '1' : JSON.stringify([{ type: 'ERROR', err: 'Emulator closed' }]));
    const id = ++this.seq;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        resolve(JSON.stringify([{ type: 'ERROR', err: 'Emulator did not answer' }]));
      }, 4000);
      this.pending.set(id, { resolve: (v) => (clearTimeout(t), resolve(v)) });
      this.send('emu:ap-line', { id, line });
    });
  }

  registerIpc(handle) {
    const mine = (e) => this.running && e.sender === this.win.webContents;
    handle('emu:boot', () => {
      const g = this.game;
      if (!g) throw new Error('Aucun jeu à lancer.');
      return {
        game: { id: g.id, name: g.name, system: g.system, gen: g.gen, code: g.code },
        romUrl: `${SCHEME}://game/rom/${g.id}`,
        // (un nom par jeu : la sauvegarde que DeSmuME range sous ce nom ne se mélange pas d'un jeu à l'autre)
        romName: `aileron-${g.id.slice(0, 8)}.nds`,
        save: saves.readSram(this.dataDir, g.id),
        hash: g.sha1 || g.id,
        notice: this.notice,
        settings: {
          quickSlot: this.store.get('quickSlot') || 1,
          autosaveMin: this.store.get('autosaveMin'),
          volume: this.store.get('volume') ?? 0.6,
          panel: this.store.get('playerPanel') !== false && !!this.store.get('live'),
          keys: this.store.get('keys') || {},
          layout: this.store.get('layout') || 'top/bottom',
        },
      };
    });
    handle('emu:started', async (info) => {
      const g = this.game;
      if (!g) return {};
      const warnings = [];
      this.store.updateGame(g.id, { lastPlayed: Date.now() });
      if (info?.ram && this.store.get('live')) {
        await this.live.start(g, null);
      }
      if (this.apWanted) {
        if (!info?.ram) warnings.push('Archipelago ne peut pas se connecter : la mémoire du jeu est introuvable.');
        else {
          try {
            await this.startAp();
          } catch (e) {
            warnings.push(e.message);
          }
        }
      }
      this.send('emu:ap-status', this.server.status());
      this.toAll('game:start', { id: g.id, name: g.name, ap: this.apWanted, engine: 'integre' });
      return { warnings };
    });
    handle('emu:sram', (bytes) => {
      if (!this.game) throw new Error('Aucun jeu.');
      if (!(bytes instanceof Uint8Array) || bytes.length < 0x200 || bytes.length > 0x200000) throw new Error('Sauvegarde invalide.');
      saves.writeSram(this.dataDir, this.game.id, bytes);
      this.toAll('saves:changed', { id: this.game.id });
      return true;
    });
    handle('emu:save-shot', (png) => {
      if (!(png instanceof Uint8Array) || !png.length) throw new Error('Capture vide.');
      const dir = join(app.getPath('pictures'), 'Aileron');
      mkdirSync(dir, { recursive: true });
      const d = new Date();
      const p2 = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}h${p2(d.getMinutes())}m${p2(d.getSeconds())}`;
      const name = String(this.game?.name || 'jeu').replace(/[\\/:*?"<>|]/g, '').slice(0, 60).trim() || 'jeu';
      const file = join(dir, `${name} ${stamp}.png`);
      writeFileSync(file, png);
      return file;
    });
    handle('emu:save-state', ({ kind, slot, label, state, png }) => {
      if (!this.game) throw new Error('Aucun jeu.');
      if (!(state instanceof Uint8Array) || !state.length) throw new Error('État vide.');
      const file = saves.writeIntegratedState(this.dataDir, this.game.id, { kind, slot, label }, state, png instanceof Uint8Array ? png : null);
      this.toAll('saves:changed', { id: this.game.id });
      return file;
    });
    handle('emu:read-state', ({ kind, slot, file }) => {
      if (!this.game) throw new Error('Aucun jeu.');
      const f = file || saves.integratedStatePath(this.dataDir, this.game.id, { kind, slot });
      if (!f.startsWith(saves.statesDir(this.dataDir, this.game.id))) throw new Error('Fichier refusé.');
      return existsSync(f) ? new Uint8Array(readFileSync(f)) : null;
    });
    handle('emu:set-speed', (s) => {
      this.speed = Number(s) || 1;
      return true;
    });
    handle('emu:set-option', (key, value) => {
      if (key === 'layout' && ['top/bottom', 'left/right'].includes(value)) this.store.set({ layout: value });
      return true;
    });
    handle('emu:set-panel', (on) => {
      this.store.set({ playerPanel: !!on });
      return true;
    });
    ipcMain.on('emu:snap', (e, snap) => {
      if (mine(e) && snap && Array.isArray(snap.regions)) this.live.feed(snap);
    });
    ipcMain.on('emu:ap-reply', (e, { id, text } = {}) => {
      if (!mine(e)) return;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      p.resolve(String(text));
    });
    ipcMain.on('emu:flushed', (e) => {
      if (!mine(e)) return;
      this.flushWait?.();
      this.flushWait = null;
    });
  }

  /** Charge une sauvegarde d'état intégrée (depuis la page Sauvegardes). */
  loadStateFile(file) {
    if (!this.running || !this.game) throw new Error('Lance le jeu d\'abord, puis charge la sauvegarde.');
    if (!file.startsWith(saves.statesDir(this.dataDir, this.game.id))) throw new Error('Cette sauvegarde est celle d\'un autre jeu.');
    return this.command('loadState', { bytes: new Uint8Array(readFileSync(file)) });
  }

  diagnostics() {
    return { running: this.running, game: this.game?.id || null, ap: this.server.status(), apWanted: this.apWanted, speed: this.speed, version: app.getVersion() };
  }
}
