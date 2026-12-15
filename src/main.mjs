// Aileron – processus principal d'Electron : fenêtres, bibliothèque, BizHawk, Archipelago, sauvegardes, panneau en direct.
// Licence : GPL-3.0-or-later. Contient du code de Souldew (GPL-3.0-or-later), voir vendor/souldew.
import { app, BrowserWindow, ipcMain, dialog, shell, Menu, net } from 'electron';
import { join, dirname, basename } from 'node:path';
import { existsSync, statSync, writeFileSync, copyFileSync, readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Store } from './store.mjs';
import { identifyFile, AP_ENGLISH_CODES, ROM_EXT, ARCHIVE_EXT, ndsHeaderOk, whatIsFile } from './roms.mjs';
import * as bizhawk from './bizhawk.mjs';
import * as ap from './archipelago.mjs';
import * as saves from './saves.mjs';
import { Session } from './session.mjs';
import { LiveEngine, SHARED_DIR, typeChartData } from './live.mjs';
import { Integrated, registerScheme } from './integrated.mjs';
import { serverInfo, parseAddress, addressText, DEFAULT_SERVER } from './apnet.mjs';
import { apSlotName } from './roms.mjs';
import * as updater from './updater.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const UI = join(HERE, 'ui');
const APP_NAME = 'Aileron';
registerScheme();
// L'émulateur dessine avec WebGL : sur un PC dont la carte graphique est refusée par Chromium, garder le rendu logiciel
// (SwiftShader) en secours plutôt qu'un écran noir. La page du jeu ne charge que les fichiers de l'appli.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

app.setName(APP_NAME);
// (tests : un autre dossier de données)
if (process.env.AILERON_DATA) app.setPath('userData', process.env.AILERON_DATA);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let store;
let session;
let live;
let integrated;
let apClientChild = null;
let dataDir;
let mainWin = null;
let panelWin = null;
let typesWin = null;
let watchTimer = null;
let lastSaved = '';
let lastLive = null;

// ---- petites aides ----------------------------------------------------------------------------------------------

const send = (win, ch, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(ch, payload);
};
const toAll = (ch, payload) => [mainWin, panelWin, typesWin, integrated?.win].forEach((w) => send(w, ch, payload));

/** --ap-rom <chemin> : Archipelago (rom_start) demande de lancer une ROM patchée. */
function apRomFromArgv(argv) {
  const i = argv.indexOf('--ap-rom');
  if (i < 0) return null;
  const p = argv.slice(i + 1).find((a) => a && !a.startsWith('--'));
  return p && existsSync(p) ? p : null;
}

function emuhawkPath() {
  const p = store.get('bizhawkPath');
  return p && existsSync(p) ? p : '';
}

function apDir() {
  const d = ap.find(store.get('archipelagoDir'));
  return d;
}

async function status() {
  const exe = emuhawkPath();
  const version = exe ? await bizhawk.versionOf(exe) : '';
  const dir = apDir();
  const host = dir ? ap.readHost(dir) : { found: false };
  const appExe = process.execPath;
  return {
    settings: { ...store.data, games: undefined },
    games: store.get('games').map((g) => {
      if (g.system !== 'nds') return g;
      try {
        return existsSync(g.path) && !ndsHeaderOk(g.path) ? { ...g, notRom: whatIsFile(g.path) } : g;
      } catch {
        return g;
      }
    }),
    bizhawk: { path: exe, version, verdict: exe ? bizhawk.versionVerdict(version) : null, wanted: bizhawk.WANTED, prereqs: bizhawk.PREREQS_URL },
    archipelago: {
      dir,
      connector: ap.connectorOf(dir),
      client: ap.clientCommand(dir) ? (ap.clientOf(dir) || 'Launcher.py') : '',
      host,
      worlds: dir ? ap.bwWorlds(dir) : [],
      usesApp: !!host.romStart && host.romStart.includes('--ap-rom'),
      appExe,
      packaged: app.isPackaged,
    },
    running: session.running ? { id: session.game?.id, name: session.game?.name, ap: !!session.ap, engine: 'bizhawk' }
      : integrated.running ? { id: integrated.game?.id, name: integrated.game?.name, ap: integrated.apWanted, engine: 'integre', apStatus: integrated.server.status() } : null,
    live: lastLive,
    version: app.getVersion(),
  };
}

// ---- bibliothèque -----------------------------------------------------------------------------------------------

/** Une ROM dans un .zip : extraite une fois dans <données>/roms/ (le .zip n'est pas touché). */
function romFromArchive(file) {
  const ext = (file.split('.').pop() || '').toLowerCase();
  if (ext === '7z' || ext === 'rar') return { error: `${basename(file)} : les archives .${ext} ne sont pas encore lues. Décompresse-la (clic droit → Extraire) et ajoute le fichier .nds.` };
  if (!ARCHIVE_EXT.includes(ext)) return { file };
  let name = '';
  let data;
  try {
    data = saves.zipEntry(readFileSync(file), (n) => {
      const ok = !n.endsWith('/') && ROM_EXT.includes((n.split('.').pop() || '').toLowerCase());
      if (ok) name = n;
      return ok;
    });
  } catch (e) {
    return { error: `${basename(file)} : archive illisible (${e.message}).` };
  }
  if (!data) return { error: `${basename(file)} : aucune ROM (.nds, .gba, .gb, .gbc) dans cette archive, ou format de compression non pris en charge.` };
  const dir = join(dataDir, 'roms');
  mkdirSync(dir, { recursive: true });
  const out = join(dir, basename(name.replace(/\\/g, '/')));
  if (!existsSync(out) || statSync(out).size !== data.length) writeFileSync(out, data);
  return { file: out };
}

const STATE_HELP = 'Une sauvegarde d\'état ne s\'ouvre que dans l\'émulateur qui l\'a faite. Pour passer ta partie dans Aileron : dans BizHawk, charge cet état puis sauvegarde dans le menu du jeu (« Sauvegarder »), ferme BizHawk, et dans Aileron clique sur 💾 → « Reprendre celle de BizHawk ». Ou choisis « BizHawk à côté » dans Réglages pour continuer avec tes états.';

/** Pourquoi un fichier n'est pas un jeu, et quoi en faire. */
function notRom(file) {
  const kind = whatIsFile(file);
  const name = basename(file);
  if (kind === 'state') return { error: `${name} est une sauvegarde d'état de BizHawk, pas un jeu (la renommer en .nds ne suffit pas). ${STATE_HELP}`, kind, file };
  if (kind === 'save') return { error: `${name} est une sauvegarde en jeu, pas un jeu.`, kind, file };
  if (kind === 'rom-bad') return { error: `${name} n'est pas une vraie ROM : son en-tête ne correspond à aucun jeu (fichier renommé ou abîmé ?). Ajoute le fichier .nds de ton jeu.`, kind, file };
  return { error: `${name} : ce n'est pas une ROM reconnue (.nds, .gba, .gb, .gbc, ou un .zip qui en contient une).`, kind, file };
}

function addRom(input) {
  const a = romFromArchive(input);
  if (a.error) return { error: a.error };
  const file = a.file;
  const games = store.get('games');
  const known = games.find((g) => g.path.toLowerCase() === file.toLowerCase());
  const id = identifyFile(file, SHARED_DIR);
  if (!id) return notRom(file);
  if (known) {
    Object.assign(known, id);
    store.save();
    return { game: known, existed: true };
  }
  const game = { id: randomUUID(), path: file, addedAt: Date.now(), lastPlayed: null, bizName: '', romHash: '', ...id };
  games.push(game);
  store.save();
  return { game };
}

// ---- lancement --------------------------------------------------------------------------------------------------

async function play(gameId, { apMode = store.get('apMode'), fromAp = false } = {}) {
  const game = store.game(gameId);
  if (!game) throw new Error('Jeu introuvable dans la bibliothèque.');
  if (game.system === 'nds' && existsSync(game.path) && !ndsHeaderOk(game.path)) {
    const r = notRom(game.path);
    throw new Error(`${r.error} Retire-le de la bibliothèque (⋯ → Retirer).`);
  }
  if (store.get('engine') !== 'bizhawk' && game.system === 'nds') return playIntegrated(game, { apMode, fromAp });
  const emuhawk = emuhawkPath();
  if (!emuhawk) throw new Error('Choisis ou installe BizHawk d\'abord (onglet Réglages).');
  let connector = '';
  const warnings = [];
  if (apMode) {
    const dir = apDir();
    connector = ap.connectorOf(dir);
    if (!connector) throw new Error('Mode Archipelago : Archipelago est introuvable. Indique son dossier dans les réglages.');
    if (game.gen === 5 && !AP_ENGLISH_CODES.includes(game.code) && !fromAp) {
      warnings.push(`Cette ROM est en ${game.langLabel || 'une autre langue'} : Archipelago pour Noir/Blanc demande la ROM anglaise. Le connecteur est chargé quand même.`);
    }
    // le client BizHawk d'Archipelago (Archipelago l'ouvre lui-même quand il lance le jeu par l'appli)
    if (!fromAp && store.get('startApClient')) {
      const w = await openApClient();
      if (w) warnings.push(w);
    }
  }
  const r = session.launch(game, { emuhawk, connector, live: store.get('live'), interval: store.get('liveInterval'), autosaveMin: store.get('autosaveMin') }, (code) => {
    live.stop();
    stopWatch();
    toAll('game:exit', { id: game.id, code });
  });
  session.ap = !!connector;
  store.updateGame(game.id, { lastPlayed: Date.now() });
  if (store.get('live')) {
    await live.start(game, session.dir);
    openPanel();
  }
  startWatch(game);
  toAll('game:start', { id: game.id, name: game.name, ap: !!connector });
  return { ...r, warnings };
}

/**
 * Ouvre le client BizHawk d'Archipelago, réglé sur le serveur et le mot de passe retenus (onglet Archipelago).
 * → un avertissement (texte) ou null.
 */
async function openApClient({ connect = store.get('apServer') || '', password = store.get('apPassword') || '', patch = '' } = {}) {
  const dir = apDir();
  const c = ap.clientCommand(dir, { connect, password, patch, nogui: !!process.env.AILERON_AP_NOGUI });
  if (!c) return dir ? 'Le client BizHawk d\'Archipelago est introuvable dans le dossier d\'Archipelago.' : 'Archipelago est introuvable : indique son dossier dans l\'onglet Archipelago.';
  const { spawn } = await import('node:child_process');
  try {
    const log = process.env.AILERON_AP_LOG;
    const out = log ? (await import('node:fs')).openSync(log, 'a') : 'ignore';
    const child = spawn(c.cmd, c.args, { cwd: c.cwd, detached: !log, stdio: ['ignore', out, out], windowsHide: false });
    child.on('error', () => {});
    if (!log) child.unref();
    apClientChild = child;
    return null;
  } catch (e) {
    return `Le client BizHawk d'Archipelago n'a pas pu s'ouvrir : ${e.message}`;
  }
}

/** Le jeu dans la fenêtre de l'appli ; Archipelago s'y connecte comme à BizHawk. */
async function playIntegrated(game, { apMode, fromAp }) {
  if (session.running) throw new Error('BizHawk est déjà ouvert avec un jeu : ferme-le d\'abord.');
  const warnings = [];
  if (apMode) {
    if (game.gen === 5 && !AP_ENGLISH_CODES.includes(game.code) && !fromAp) {
      warnings.push(`Cette ROM est en ${game.langLabel || 'une autre langue'} : Archipelago pour Noir/Blanc demande la ROM anglaise.`);
    }
    if (!fromAp && store.get('startApClient')) {
      const w = await openApClient();
      if (w) warnings.push(w);
    }
  }
  await integrated.open(game, { ap: !!apMode });
  return { ok: true, engine: 'integre', warnings };
}

// Surveille ce que le script Lua écrit : le nom du jeu pour BizHawk (pour trouver ses sauvegardes), les sauvegardes faites.
function startWatch(game) {
  stopWatch();
  lastSaved = '';
  watchTimer = setInterval(() => {
    const info = session.info();
    if (info && (info.romName !== game.bizName || info.romHash !== game.romHash)) {
      store.updateGame(game.id, { bizName: info.romName, romHash: info.romHash, bizSystem: info.system });
      Object.assign(game, { bizName: info.romName, romHash: info.romHash });
      toAll('saves:changed', { id: game.id });
    }
    try {
      const s = readFileSync(join(session.dir, 'saved.txt'), 'utf8');
      if (s !== lastSaved) {
        lastSaved = s;
        // (la miniature est écrite juste après : un instant pour qu'elle soit là)
        setTimeout(() => toAll('saves:changed', { id: game.id }), 600);
      }
    } catch {
      // pas encore de sauvegarde
    }
  }, 1000);
}

function stopWatch() {
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = null;
}

// ---- fenêtres ---------------------------------------------------------------------------------------------------

const webPrefs = { preload: join(HERE, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true };

function createMain() {
  mainWin = new BrowserWindow({ width: 1180, height: 760, minWidth: 900, minHeight: 600, backgroundColor: '#14161b', title: APP_NAME, webPreferences: webPrefs, autoHideMenuBar: true });
  mainWin.loadFile(join(UI, 'index.html'));
  if (process.env.AILERON_SHOTS) mainWin.webContents.on('console-message', (e) => console.log('[main]', e.message?.slice?.(0, 300)));
  mainWin.on('closed', () => {
    mainWin = null;
    for (const w of [panelWin, typesWin]) if (w && !w.isDestroyed()) w.close();
  });
}

function openPanel() {
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.show();
    return;
  }
  panelWin = new BrowserWindow({ width: 400, height: 860, minWidth: 320, backgroundColor: '#14161b', title: 'Panneau en direct', alwaysOnTop: !!store.get('panelOnTop'), webPreferences: webPrefs, autoHideMenuBar: true });
  panelWin.loadFile(join(UI, 'panel.html'));
  panelWin.on('closed', () => {
    panelWin = null;
  });
}

function openTypes() {
  if (typesWin && !typesWin.isDestroyed()) {
    typesWin.show();
    return;
  }
  typesWin = new BrowserWindow({ width: 760, height: 720, minWidth: 420, backgroundColor: '#14161b', title: 'Table des types', alwaysOnTop: !!store.get('typesOnTop'), webPreferences: webPrefs, autoHideMenuBar: true });
  typesWin.loadFile(join(UI, 'types.html'));
  typesWin.on('closed', () => {
    typesWin = null;
  });
}

// ---- IPC --------------------------------------------------------------------------------------------------------

// ---- mises à jour ----------------------------------------------------------------------------------------------
let updateInfo = null;
const canSelfUpdate = () => process.platform === 'win32' && app.isPackaged;

async function fetchJson(url) {
  const r = await net.fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Aileron' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`le serveur des versions répond ${r.status}`);
  return r.json();
}

/** Cherche une version plus récente en ligne. → { current, latest, available } */
async function checkUpdate() {
  if (!updater.UPDATE_REPO) return { current: app.getVersion(), latest: null, available: null, noRepo: true };
  let rel;
  try {
    rel = await updater.latestRelease(fetchJson);
  } catch (e) {
    throw new Error(`Impossible de vérifier les mises à jour (${e.message}). Vérifie ta connexion.`);
  }
  updateInfo = rel && updater.compareVersions(rel.version, app.getVersion()) > 0 ? rel : null;
  store.set({ lastUpdateCheck: Date.now() });
  return { current: app.getVersion(), latest: rel?.version || null, available: updateInfo };
}

/** Lance le remplacement du dossier de l'appli par le zip, puis quitte (le script relance Aileron). */
async function applyUpdate(zip) {
  if (!canSelfUpdate()) throw new Error('La mise à jour en un clic ne marche que dans la version Windows décompressée.');
  if (integrated.running || session.running) throw new Error('Ferme le jeu avant de mettre à jour.');
  const info = updater.inspectZip(readFileSync(zip));
  if (!info.ok) throw new Error(info.error);
  const c = updater.prepareUpdate({ zip, appDir: dirname(process.execPath), log: join(dataDir, 'mise-a-jour.log'), pid: process.pid });
  const { spawn } = await import('node:child_process');
  spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  store.set({ updatingTo: info.version });
  setTimeout(() => app.quit(), 400);
  return { version: info.version };
}

function handle(ch, fn) {
  ipcMain.handle(ch, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    }
  });
}

/** Le moteur d'un jeu : l'émulateur intégré pour la DS (sauf réglage « BizHawk »), BizHawk pour le reste. */
function engineFor(g) {
  return store.get('engine') !== 'bizhawk' && g.system === 'nds' ? 'integre' : 'bizhawk';
}

function registerIpc() {
  handle('state', status);
  handle('settings:set', (patch) => {
    const allowed = ['autoUpdateCheck', 'engine', 'volume', 'keys', 'layout', 'apMode', 'startApClient', 'live', 'liveInterval', 'autosaveMin', 'quickSlot', 'panelOnTop', 'typesOnTop'];
    const clean = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => allowed.includes(k)));
    if ('keys' in clean) {
      const k = clean.keys && typeof clean.keys === 'object' ? clean.keys : {};
      clean.keys = Object.fromEntries(Object.entries(k).filter(([i, v]) => /^\d{1,2}$/.test(i) && Number.isInteger(v?.code) && v.code > 0 && v.code < 256).map(([i, v]) => [i, { code: v.code, label: String(v.label || '').slice(0, 12) }]));
    }
    store.set(clean);
    if ('panelOnTop' in clean && panelWin) panelWin.setAlwaysOnTop(!!clean.panelOnTop);
    if ('typesOnTop' in clean && typesWin) typesWin.setAlwaysOnTop(!!clean.typesOnTop);
    return status();
  });

  // bibliothèque
  handle('library:pick', async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'Ajouter des jeux', properties: ['openFile', 'multiSelections'], filters: [{ name: 'ROMs (.nds, .gba, .gb, .gbc, .zip)', extensions: [...ROM_EXT, ...ARCHIVE_EXT, '7z'] }, { name: 'Tous les fichiers', extensions: ['*'] }] });
    if (r.canceled) return [];
    return r.filePaths.map(addRom);
  });
  handle('library:add', (paths) => (paths || []).map(addRom));
  handle('library:remove', (id) => {
    store.set({ games: store.get('games').filter((g) => g.id !== id) });
    return true;
  });
  handle('library:reveal', (id) => {
    const g = store.game(id);
    if (g) shell.showItemInFolder(g.path);
    return true;
  });

  // jouer
  handle('game:play', (id, opts) => play(id, opts || {}));
  handle('game:stop', async () => {
    if (integrated.running) await integrated.close();
    return session.stop();
  });

  // BizHawk
  handle('bizhawk:find', async () => {
    const found = bizhawk.findAll([store.get('bizhawkPath'), apDir() ? ap.readHost(apDir()).emuhawkPath : ''], join(dataDir, `BizHawk-${bizhawk.WANTED}`));
    const list = [];
    for (const p of found) list.push({ path: p, version: await bizhawk.versionOf(p) });
    // la 2.11.1 d'abord
    list.sort((a, b) => (b.version === bizhawk.WANTED) - (a.version === bizhawk.WANTED));
    if (!emuhawkPath() && list[0]) store.set({ bizhawkPath: list[0].path });
    return list;
  });
  handle('bizhawk:use', (p) => {
    if (!p || !existsSync(p)) throw new Error('Fichier introuvable');
    store.set({ bizhawkPath: p });
    return status();
  });
  handle('bizhawk:pick', async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'Où est EmuHawk.exe ?', properties: ['openFile'], filters: [{ name: 'EmuHawk', extensions: ['exe'] }] });
    if (r.canceled) return status();
    store.set({ bizhawkPath: r.filePaths[0] });
    return status();
  });
  handle('bizhawk:install', async () => {
    const dir = join(dataDir, `BizHawk-${bizhawk.WANTED}`);
    const exe = await bizhawk.install(dir, (p, text) => toAll('bizhawk:progress', { p, text }));
    store.set({ bizhawkPath: exe });
    return status();
  });

  // Archipelago
  handle('ap:pick', async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'Dossier d\'Archipelago', properties: ['openDirectory'] });
    if (r.canceled) return status();
    if (!ap.connectorOf(r.filePaths[0])) throw new Error('Ce dossier ne contient pas Archipelago (data\\lua\\connector_bizhawk_generic.lua manquant).');
    store.set({ archipelagoDir: r.filePaths[0] });
    return status();
  });
  handle('ap:setRomStart', () => {
    const dir = apDir();
    if (!dir) throw new Error('Archipelago est introuvable.');
    if (!app.isPackaged) throw new Error('Disponible dans l\'appli installée seulement (pas en mode développement).');
    ap.setRomStart(dir, process.execPath, store.get('engine') === 'bizhawk' ? emuhawkPath() : '');
    return status();
  });
  handle('ap:openClient', async () => {
    const w = await openApClient();
    if (w) throw new Error(w);
    return true;
  });
  // rejoindre une partie : le serveur répond-il ? (sans se connecter à un joueur)
  handle('ap:serverInfo', (address) => serverInfo(address || store.get('apServer') || DEFAULT_SERVER));
  handle('ap:slotName', (gameId) => {
    const g = store.game(gameId);
    return g ? apSlotName(g.path) : '';
  });
  handle('ap:pickPatch', async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'Ton fichier de patch Archipelago', properties: ['openFile'], filters: [{ name: 'Patch Archipelago', extensions: ['apblack', 'apwhite', 'apbw', 'apbw2', 'apb2w2'] }, { name: 'Tous les fichiers', extensions: ['*'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  /**
   * Rejoindre : { server, password, name, gameId?, patch? }. Avec une ROM patchée de la bibliothèque : le jeu s'ouvre en
   * mode Archipelago et le client BizHawk d'Archipelago s'ouvre, déjà réglé sur le serveur. Avec un .apblack : le client
   * crée la ROM, et Archipelago la fait ouvrir par l'appli (host.yaml réglé).
   */
  handle('ap:join', async ({ server, password = '', name = '', gameId = '', patch = '' } = {}) => {
    const a = parseAddress(server || DEFAULT_SERVER);
    if (!a) throw new Error('Adresse du serveur invalide (exemple : archipelago.gg:62266).');
    const address = addressText(a);
    store.set({ apServer: address, apPassword: password || '', apName: name || '', apMode: true });
    const warnings = [];
    if (!apDir()) throw new Error('Archipelago est introuvable : indique son dossier (bouton plus bas). Le client BizHawk d\'Archipelago est nécessaire pour jouer la partie.');
    if (patch) {
      if (!existsSync(patch)) throw new Error('Fichier de patch introuvable.');
      const host = ap.readHost(apDir());
      if (!(host.romStart || '').includes('--ap-rom')) {
        if (!app.isPackaged) warnings.push('Mode développement : Archipelago ne pourra pas ouvrir la ROM dans l\'appli.');
        else {
          ap.setRomStart(apDir(), process.execPath, store.get('engine') === 'bizhawk' ? emuhawkPath() : '');
          warnings.push('Archipelago est maintenant réglé pour ouvrir les jeux dans l\'appli (une copie de host.yaml est gardée).');
        }
      }
      const w = await openApClient({ connect: address, password, patch });
      if (w) throw new Error(w);
      return { ok: true, address, warnings, via: 'patch' };
    }
    const g = store.game(gameId);
    if (!g) throw new Error('Choisis le jeu (la ROM patchée par Archipelago) ou ton fichier .apblack.');
    const slot = apSlotName(g.path);
    if (!slot && g.gen === 5) warnings.push('Cette ROM ne semble pas patchée par Archipelago : le client ne la reconnaîtra pas. Ouvre plutôt ton fichier .apblack.');
    if (slot && name && slot !== name) warnings.push(`Cette ROM est faite pour le joueur « ${slot} » : c'est ce nom que le client utilisera, pas « ${name} ».`);
    if (integrated.running && integrated.game?.id === g.id) await integrated.startAp();
    else if (session.running && session.game?.id === g.id && session.ap) { /* déjà prêt dans BizHawk */ } else {
      const r = await play(g.id, { apMode: true, fromAp: true });
      warnings.push(...(r.warnings || []));
    }
    const w = await openApClient({ connect: address, password });
    if (w) warnings.push(w);
    return { ok: true, address, slot, warnings, via: 'rom' };
  });

  // sauvegardes
  const gameOr = (id) => {
    const g = store.game(id);
    if (!g) throw new Error('Jeu introuvable.');
    return g;
  };
  const bizHome = () => bizhawk.homeOf(emuhawkPath());
  handle('saves:list', (id) => {
    const g = gameOr(id);
    const sram = saves.sramFile(dataDir, g.id);
    const integ = existsSync(sram) ? { exists: true, path: sram, size: statSync(sram).size, mtime: statSync(sram).mtimeMs, from: g.sramFrom || null } : { exists: false, path: sram };
    const states = [...saves.listIntegrated(g, dataDir).map((s) => ({ ...s, engine: 'integre' })), ...saves.listStates(g, bizHome(), dataDir).map((s) => ({ ...s, engine: 'bizhawk' }))]
      .sort((a, b) => b.mtime - a.mtime);
    return { states, saveRam: saves.saveRamInfo(g, bizHome()), integrated: integ, engine: engineFor(g), known: !!g.bizName };
  });
  handle('saves:quickSave', async (slot) => (integrated.running ? integrated.command('quickSave', { slot: Number(slot) || 0 }) : session.command('saveslot', Number(slot) || store.get('quickSlot') || 1)));
  handle('saves:quickLoad', async (slot) => (integrated.running ? integrated.command('quickLoad', { slot: Number(slot) || 0 }) : session.command('loadslot', Number(slot) || store.get('quickSlot') || 1)));
  handle('saves:saveNamed', async (label) => {
    if (integrated.running) return integrated.command('saveNamed', { label });
    const g = session.game;
    if (!g) throw new Error('Aucun jeu ne tourne.');
    const file = saves.namedPath(dataDir, g.id, label);
    const r = await session.command('savefile', file, file.replace(/\.State$/i, '.png'));
    if (r.ok && label) saves.setLabel(dataDir, g.id, file, label);
    return r;
  });
  handle('saves:load', async (file) => {
    if (/\.state$/.test(file)) return integrated.loadStateFile(file);
    if (!session.running) throw new Error(integrated.running ? 'Cette sauvegarde vient de BizHawk : elle ne se charge que dans BizHawk (choisis « BizHawk » dans les réglages).' : 'Lance le jeu d\'abord, puis charge la sauvegarde.');
    const slot = /\.QuickSave(\d)\.State$/i.exec(file);
    // (un emplacement BizHawk est chargé comme tel : BizHawk retient le bon cœur)
    return slot ? session.command('loadslot', Number(slot[1]) || 10) : session.command('loadfile', file);
  });
  handle('saves:rename', (id, file, label) => {
    saves.setLabel(dataDir, id, file, label);
    return true;
  });
  handle('saves:delete', (file) => saves.deleteState(file, dataDir));
  handle('saves:checkImport', async (id, given) => {
    const g = gameOr(id);
    const r = given && existsSync(given) ? { canceled: false, filePaths: [given] } : await dialog.showOpenDialog(mainWin, { title: 'Importer une sauvegarde en jeu', properties: ['openFile'], filters: [{ name: 'Sauvegardes en jeu', extensions: ['SaveRAM', 'sav', 'dsv', 'srm', 'bin', 'fla', 'sa1', 'eep'] }, { name: 'Tous les fichiers', extensions: ['*'] }] });
    if (r.canceled) return null;
    const kind = whatIsFile(r.filePaths[0]);
    if (kind === 'state') return { ok: false, error: `C'est une sauvegarde d'état, pas une sauvegarde en jeu. ${STATE_HELP}` };
    const c = saves.checkSaveImport(g, bizHome(), r.filePaths[0]);
    delete c.bytes;
    if (engineFor(g) === 'integre' && c.ok) Object.assign(c, { target: saves.sramFile(dataDir, g.id), needsLaunch: false });
    return { ...c, file: r.filePaths[0] };
  });
  handle('saves:import', (id, file) => {
    const g = gameOr(id);
    if (engineFor(g) === 'integre') {
      const c = saves.checkSaveImport(g, null, file);
      if (!c.ok) throw new Error(c.error);
      const target = saves.writeSram(dataDir, g.id, c.bytes);
      g.sramFrom = { name: basename(file), at: Date.now() };
      store.save();
      // (le jeu tourne : la console redémarre avec la nouvelle sauvegarde)
      if (integrated.running && integrated.game?.id === id) integrated.command('loadSave', { bytes: c.bytes });
      return { target, backup: null, notes: c.notes, warn: c.warn };
    }
    if (session.running && session.game?.id === id) throw new Error('Ferme BizHawk avant d\'importer : il réécrirait la sauvegarde en quittant.');
    return saves.importSaveRam(g, bizHome(), dataDir, file);
  });
  handle('saves:export', async (id) => {
    const g = gameOr(id);
    const r = await dialog.showSaveDialog(mainWin, { title: 'Exporter la sauvegarde en jeu', defaultPath: `${g.name}.sav`, filters: [{ name: 'Sauvegarde', extensions: ['sav'] }] });
    if (r.canceled) return null;
    if (engineFor(g) === 'integre') {
      const f = saves.sramFile(dataDir, g.id);
      if (!existsSync(f)) throw new Error('Aucune sauvegarde en jeu pour ce jeu pour l\'instant.');
      copyFileSync(f, r.filePath);
      return r.filePath;
    }
    return saves.exportSaveRam(g, bizHome(), r.filePath);
  });
  // la sauvegarde en jeu de l'émulateur intégré → BizHawk (l'ancienne est gardée dans backups)
  handle('saves:toBizhawk', (id) => {
    const g = gameOr(id);
    const src = saves.sramFile(dataDir, g.id);
    if (!existsSync(src)) throw new Error('Aucune sauvegarde en jeu dans l\'émulateur intégré pour ce jeu.');
    if (session.running) throw new Error('Ferme BizHawk d\'abord : il réécrirait la sauvegarde en quittant.');
    const found = saves.findBizhawkSaveRam(g, bizHome());
    const target = found?.file || saves.saveRamPath(g, bizHome());
    if (!target) throw new Error('Je ne sais pas encore où BizHawk range ce jeu : lance-le une fois avec BizHawk (réglage « Moteur »), puis recommence.');
    return saves.importSaveRam(g, bizHome(), dataDir, src, target);
  });
  handle('saves:fromBizhawk', (id) => {
    const g = gameOr(id);
    const found = saves.findBizhawkSaveRam(g, bizHome());
    if (!found) throw new Error('Aucune sauvegarde de BizHawk trouvée pour ce jeu.');
    const target = saves.writeSram(dataDir, g.id, found.bytes);
    g.sramFrom = { name: basename(found.file), at: Date.now() };
    store.save();
    if (integrated.running && integrated.game?.id === id) integrated.command('loadSave', { bytes: found.bytes });
    return { target, from: found.file, notes: found.notes };
  });

  // fenêtres et aides
  handle('window:panel', () => openPanel());
  handle('window:types', () => openTypes());
  handle('types:chart', (gen) => typeChartData(dataDir, Number(gen) || 5));
  handle('live:last', () => lastLive);
  handle('open:url', (u) => {
    if (/^https:\/\//.test(u)) shell.openExternal(u);
    return true;
  });
  handle('open:data', () => shell.openPath(dataDir));

  // mises à jour
  handle('update:status', () => ({ current: app.getVersion(), repo: updater.UPDATE_REPO, canApply: canSelfUpdate(), available: updateInfo, lastCheck: store.get('lastUpdateCheck') || 0 }));
  handle('update:check', () => checkUpdate());
  handle('update:pickZip', async () => {
    const r = await dialog.showOpenDialog(mainWin, { title: 'Choisir le zip de la nouvelle version', properties: ['openFile'], filters: [{ name: 'Aileron (zip)', extensions: ['zip'] }] });
    if (r.canceled) return null;
    const file = r.filePaths[0];
    const info = updater.inspectZip(readFileSync(file));
    if (!info.ok) return { error: info.error };
    return { file, version: info.version, current: app.getVersion(), newer: updater.compareVersions(info.version, app.getVersion()) };
  });
  handle('update:install', async ({ file, online } = {}) => {
    let zip = file;
    if (online) {
      if (!updateInfo) throw new Error('Aucune nouvelle version à télécharger.');
      if (!canSelfUpdate()) throw new Error('La mise à jour automatique ne marche que dans la version Windows décompressée.');
      zip = await updater.download(net.fetch, updateInfo.url, (p) => send(mainWin, 'update:progress', p));
    }
    return applyUpdate(zip);
  });

  // diagnostic
  handle('diag:save', async (withRam) => {
    const r = await dialog.showSaveDialog(mainWin, { title: 'Enregistrer le diagnostic', defaultPath: join(app.getPath('desktop'), `aileron-diagnostic-${new Date().toISOString().slice(0, 10)}.json`), filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (r.canceled) return null;
    const st = await status();
    const report = {
      app: { name: APP_NAME, version: app.getVersion(), electron: process.versions.electron, os: `${process.platform} ${process.getSystemVersion?.() || ''}`, packaged: app.isPackaged },
      bizhawk: st.bizhawk,
      archipelago: { ...st.archipelago, host: { found: st.archipelago.host.found, romStart: st.archipelago.host.romStart, emuhawkPath: st.archipelago.host.emuhawkPath } },
      settings: { ...st.settings, apPassword: st.settings.apPassword ? '(caché)' : '' },
      running: st.running,
      apClient: { started: !!apClientChild, exitCode: apClientChild?.exitCode ?? null, command: (() => { const c = ap.clientCommand(apDir(), {}); return c ? basename(c.cmd) + (c.args[0] === 'BizHawk Client' ? ' "BizHawk Client"' : '') : null; })() },
      lua: { alive: session.alive(), info: session.info() },
      integrated: integrated.diagnostics(),
      live: live.diagnostics(),
      game: session.game ? { ...session.game, path: basename(session.game.path) } : null,
      written: new Date().toISOString(),
    };
    writeFileSync(r.filePath, JSON.stringify(report, null, 2));
    let ram = null;
    if (withRam && integrated.running && live.full?.regions?.[0]) {
      ram = r.filePath.replace(/\.json$/i, '') + '-memoire.bin';
      writeFileSync(ram, live.full.regions[0].b);
    } else if (withRam && existsSync(join(session.dir, 'snap.bin'))) {
      ram = r.filePath.replace(/\.json$/i, '') + '-memoire.bin';
      copyFileSync(join(session.dir, 'snap.bin'), ram);
    }
    shell.showItemInFolder(r.filePath);
    return { file: r.filePath, ram };
  });
}

// ---- démarrage --------------------------------------------------------------------------------------------------

async function handleApLaunch(argv) {
  const rom = apRomFromArgv(argv);
  if (!rom) return;
  const r = addRom(rom);
  if (r.error) {
    dialog.showErrorBox(APP_NAME, r.error);
    return;
  }
  try {
    const res = await play(r.game.id, { apMode: true, fromAp: true });
    for (const w of res.warnings) toAll('toast', { kind: 'warn', text: w });
  } catch (e) {
    dialog.showErrorBox(APP_NAME, String(e?.message || e));
  }
}

app.on('second-instance', (_e, argv) => {
  if (mainWin) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.focus();
  }
  handleApLaunch(argv);
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  dataDir = app.getPath('userData');
  // Le Lua de BizHawk ouvre les fichiers avec la page de code de Windows : un chemin avec des accents (C:\Users\Théo)
  // ne passerait pas. Dans ce cas, les données vont dans C:\ProgramData\Aileron.
  if (process.platform === 'win32' && !/^[\x20-\x7e]*$/.test(dataDir)) {
    dataDir = join(process.env.ProgramData || 'C:\\ProgramData', APP_NAME);
    app.setPath('userData', dataDir);
  }
  mkdirSync(dataDir, { recursive: true });
  store = new Store(dataDir);
  session = new Session({ dataDir });
  live = new LiveEngine({
    dataDir,
    send: (cmd, ...args) => {
      if (session.running) session.command(cmd, ...args).catch(() => {});
      else if (integrated.running) integrated.send('emu:live-order', { cmd, args });
    },
    onUpdate: (u) => {
      lastLive = u;
      send(panelWin, 'live:update', u);
      integrated?.send('live:update', u);
      send(mainWin, 'live:update', { status: u.status, entry: u.entry });
    },
  });
  integrated = new Integrated({
    root: join(HERE, '..'),
    store,
    dataDir,
    live,
    webPrefs,
    bizHome: () => bizhawk.homeOf(emuhawkPath()),
    toAll,
    onExit: (id, code) => {
      lastLive = null;
      toAll('game:exit', { id, code });
    },
  });
  integrated.installProtocol();
  integrated.registerIpc(handle);
  registerIpc();
  createMain();
  // (premier lancement : chercher BizHawk tout de suite)
  if (!emuhawkPath()) {
    const found = bizhawk.findAll([], join(dataDir, `BizHawk-${bizhawk.WANTED}`));
    if (found[0]) store.set({ bizhawkPath: found[0] });
  }
  mainWin.webContents.once('did-finish-load', () => {
    handleApLaunch(process.argv);
    // après une mise à jour : le dire ; puis chercher une nouvelle version au plus une fois par jour
    const before = store.get('lastVersion');
    if (before && before !== app.getVersion()) send(mainWin, 'toast', { kind: 'good', text: `Aileron est à jour : version ${app.getVersion()} (avant : ${before}). Tes sauvegardes et réglages sont gardés.` });
    else if (store.get('updatingTo') && store.get('updatingTo') !== app.getVersion()) send(mainWin, 'toast', { kind: 'warn', text: `La mise à jour vers ${store.get('updatingTo')} n'a pas abouti : l'ancienne version est gardée. Détails dans mise-a-jour.log (Réglages → Ouvrir le dossier des données).` });
    store.set({ lastVersion: app.getVersion(), updatingTo: null });
    if (updater.UPDATE_REPO && store.get('autoUpdateCheck') !== false && Date.now() - (store.get('lastUpdateCheck') || 0) > 20 * 3600e3) {
      setTimeout(() => checkUpdate().then((r) => r.available && send(mainWin, 'update:available', r.available)).catch(() => {}), 5000);
    }
  });
  // (tests : captures des fenêtres puis fermeture – AILERON_SHOTS=dossier)
  if (process.env.AILERON_SHOTS) setTimeout(() => shots(process.env.AILERON_SHOTS), 4000);
});

async function shots(dir) {
  mkdirSync(dir, { recursive: true });
  const script = process.env.AILERON_SHOT_SCRIPT || '';
  for (const step of script.split(';').filter(Boolean)) {
    const [what, arg] = step.split(':');
    if (what === 'js') await mainWin.webContents.executeJavaScript(decodeURIComponent(arg));
    if (what === 'pjs' && integrated.running) {
      const out = await integrated.win.webContents.executeJavaScript(decodeURIComponent(arg)).catch((e) => `ERR ${e.message}`);
      console.log('pjs', JSON.stringify(out));
    }
    if (what === 'types') openTypes();
    if (what === 'panel') openPanel();
    if (what === 'play') await play(store.get('games')[0].id).catch((e) => console.log('play', e.message));
    if (what === 'fakebattle') {
      live.stop();
      const party = live.lastParty;
      const fight = { kind: 'wild', enemy: { species: 519, level: 4, hp: 9, maxHp: 17, catchRate: 255, moves: [] }, active: { index: 0 } };
      const view = live.viewModel(party, fight, 'Route 1');
      send(panelWin, 'live:update', { status: 'live', entry: 'test', view, rom: 'ok' });
    }
    if (what === 'closeplayer') {
      await integrated.close();
      console.log('closed', integrated.running);
    }
    if (what === 'wait') await new Promise((r) => setTimeout(r, Number(arg) || 1000));
    if (what === 'shot') {
      const w = { main: mainWin, panel: panelWin, types: typesWin, player: integrated.win }[arg.split('@')[0]];
      if (w) writeFileSync(join(dir, `${arg.replace('@', '-')}.png`), (await w.webContents.capturePage()).toPNG());
    }
  }
  app.quit();
}

app.on('window-all-closed', () => app.quit());
