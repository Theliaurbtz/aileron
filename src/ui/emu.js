// L'émulateur intégré : EmulatorJS + le cœur DeSmuME (WebAssembly), dans la page du jeu.
// Démarre une ROM, garde la sauvegarde en jeu, donne la vitesse ×1 à ×4, les sauvegardes rapides et l'accès à la
// mémoire principale de la DS (pour Archipelago et le panneau en direct).
//
// Une grande partie vient du lecteur de Souldew (web/player.html, GPL-3.0-or-later) : le rythme des images
// (lib/pacer.mjs), les réglages de RetroArch, la conversion .dsv de DeSmuME et la recherche de la mémoire de la DS
// dans celle de WebAssembly. Merci à ses auteurs.
import { Pacer, soundRate, PACE_FPS } from './lib/pacer.mjs';

const DATA = 'aileron://app/vendor/emulatorjs/';
const E = () => window.EJS_emulator;
const GM = () => E()?.gameManager;
const heap = () => GM().Module.HEAPU8;

// ---- la sauvegarde en jeu au format de DeSmuME (.dsv : les données + un bloc de fin) -------------------------------
const DSV_TXT = new TextEncoder().encode('|<--Snip above here to create a raw sav by excluding this DeSmuME savedata footer:');
const DSV_COOKIE = new TextEncoder().encode('|-DESMUME SAVE-|');
const DSV_CHIPS = { 0x200: [1, 1], 0x2000: [2, 2], 0x8000: [4, 2], 0x10000: [3, 2], 0x40000: [5, 3], 0x80000: [6, 3], 0x100000: [7, 3] };
const chipSize = (n) => Object.keys(DSV_CHIPS).map(Number).find((c) => c >= n) || n;
function padChip(raw, size = chipSize(raw.length)) {
  if (raw.length >= size) return raw;
  const out = new Uint8Array(size).fill(0xff);
  out.set(raw);
  return out;
}
export function toDsv(raw) {
  raw = padChip(raw);
  const [type, addr] = DSV_CHIPS[raw.length] || [0, 0];
  const out = new Uint8Array(raw.length + DSV_TXT.length + 24 + DSV_COOKIE.length);
  out.set(raw, 0);
  out.set(DSV_TXT, raw.length);
  const dv = new DataView(out.buffer);
  [raw.length, raw.length, type, addr, raw.length, 0].forEach((v, i) => dv.setUint32(raw.length + DSV_TXT.length + i * 4, v, true));
  out.set(DSV_COOKIE, out.length - DSV_COOKIE.length);
  return out;
}
export function fromDsv(bytes) {
  const tail = bytes.length - DSV_COOKIE.length;
  if (tail < 24 || !DSV_COOKIE.every((b, i) => bytes[tail + i] === b)) return null; // pas encore de vraie sauvegarde
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  const [size, pad, mem] = [0, 4, 16].map((o) => dv.getUint32(tail - 24 + o, true));
  const region = tail - 24 - DSV_TXT.length;
  const want = Math.max(size, pad, DSV_CHIPS[mem] ? mem : 0);
  return padChip(bytes.slice(0, Math.min(want, region)), chipSize(want));
}

function indexOfBytes(hay, needle, from = 0) {
  const n0 = needle[0];
  const nl = needle.length;
  const end = hay.length - nl;
  for (let i = hay.indexOf(n0, from); i !== -1 && i <= end; i = hay.indexOf(n0, i + 1)) {
    let k = 1;
    while (k < nl && hay[i + k] === needle[k]) k++;
    if (k === nl) return i;
  }
  return -1;
}

/**
 * Démarre le jeu dans `#game`. `o` : { rom: Uint8Array, romName, save: Uint8Array|null, volume, onStart, onSaved, onLog }
 * Renvoie l'objet de contrôle (voir plus bas).
 */
export function startEmulator(o) {
  const log = o.onLog || (() => {});
  const romName = o.romName || 'jeu.nds';
  const header = o.rom.slice(0, 0x200);
  // (le code de démarrage de l'ARM9, tel que la console le recopie en mémoire principale : pour vérifier une adresse)
  const hv = new DataView(header.buffer);
  const [arm9Off, arm9Entry, arm9Ram] = [0x20, 0x24, 0x28].map((o2) => hv.getUint32(o2, true));
  const entryRam = arm9Entry - 0x02000000;
  const entryRom = arm9Off + (arm9Entry - arm9Ram);
  const romSample = entryRam >= 0 && entryRam + 32 <= 0x400000 && arm9Entry >= arm9Ram && entryRom + 32 <= o.rom.length ? o.rom.slice(entryRom, entryRom + 32) : null;
  const ram = { base: -1, size: 0x400000 };
  let speed = 1;
  let fullTurbo = true;
  let apLocked = false;
  let userPaused = false;
  let bootSave = o.save ? 'pending' : 'none';
  let bootSavePath = '';

  // ---- le rythme des images (lib/pacer.mjs, de Souldew) ----------------------------------------------------------
  // RetroArch attend avec setTimeout, que Windows arrondit à 15,6 ms : l'avance rapide plafonnerait vers ×2. Le cœur
  // demande sa prochaine étape (requestAnimationFrame à ×1, setImmediate en avance rapide) : c'est le pacer qui la lance,
  // au rythme de l'écran, autant de fois que la vitesse le demande.
  const RUNNER = 'MainLoop_runner';
  const pacer = new Pacer({ fps: PACE_FPS });
  pacer.full = fullTurbo;
  const nativeRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = function (cb) {
    if (cb?.name !== RUNNER) return nativeRaf(cb);
    pacer.request(cb);
    return 0;
  };
  {
    const ch = new MessageChannel();
    const later = [];
    ch.port1.onmessage = () => later.shift()?.();
    window.setImmediate = function (cb, ...args) {
      if (cb?.name === RUNNER) return pacer.request(cb), 0;
      later.push(() => cb(...args));
      ch.port2.postMessage(0);
      return 0;
    };
  }
  {
    const more = new MessageChannel();
    let queued = false;
    const carryOn = () => {
      if (queued || !pacer.pending(performance.now())) return;
      queued = true;
      if (globalThis.scheduler?.postTask) scheduler.postTask(slice, { priority: 'background' });
      else more.port2.postMessage(0);
    };
    const slice = () => {
      queued = false;
      pacer.slice(performance.now());
      carryOn();
    };
    more.port1.onmessage = slice;
    const tick = (now) => {
      nativeRaf(tick);
      pacer.tick(now);
      carryOn();
    };
    nativeRaf(tick);
    // fenêtre réduite : plus d'images de l'écran, un minuteur prend le relais
    setInterval(() => {
      const now = performance.now();
      if (now - pacer.last > 120) {
        pacer.tick(now);
        carryOn();
      }
    }, 25);
  }

  // le son au rythme de la carte son (48 kHz au plus)
  const NativeAudioContext = window.AudioContext;
  let outRate = 0;
  try {
    const ac = new NativeAudioContext();
    outRate = soundRate(ac.sampleRate);
    const ctxRate = outRate && outRate !== Math.round(ac.sampleRate) ? outRate : 0;
    ac.close().catch(() => {});
    if (ctxRate) {
      window.AudioContext = function AudioContext(opts) {
        if (!opts?.sampleRate) {
          try {
            return new NativeAudioContext({ ...opts, sampleRate: ctxRate });
          } catch {
            // refusé : le taux de la carte
          }
        }
        return new NativeAudioContext(opts);
      };
      window.AudioContext.prototype = NativeAudioContext.prototype;
    }
  } catch {
    // pas de son
  }
  const raCfg = () => [
    'audio_fastforward_speedup = "false"',
    'fastforward_frameskip = "true"',
    'fastforward_ratio = "0.000000"',
    'audio_sync = "false"',
    'audio_rate_control = "true"',
    'audio_latency = "128"',
    `video_refresh_rate = "${PACE_FPS}.000000"`,
    outRate ? `audio_out_rate = "${outRate}"` : '',
  ].filter(Boolean).join('\n') + '\n';

  // ---- branchements dans EmulatorJS (dès que ses classes sont définies) ------------------------------------------
  let gmClass;
  Object.defineProperty(window, 'EJS_GameManager', {
    configurable: true,
    get: () => gmClass,
    set(C) {
      gmClass = C;
      const base = C?.prototype?.getRetroArchCfg;
      if (base && !base.patched) {
        const key = (l) => l.split('=')[0].trim();
        C.prototype.getRetroArchCfg = function () {
          const cfg = raCfg();
          const ours = new Set(cfg.split('\n').map(key).filter(Boolean));
          return `${base.call(this).split('\n').filter((l) => !ours.has(key(l))).join('\n')}\n${cfg}`;
        };
        C.prototype.getRetroArchCfg.patched = true;
      }
    },
  });
  let ejsClass;
  Object.defineProperty(window, 'EmulatorJS', {
    configurable: true,
    get: () => ejsClass,
    set(cls) {
      ejsClass = cls;
      const downloadRom = cls.prototype.downloadRom;
      cls.prototype.downloadRom = async function () {
        await beforeRom(this.gameManager);
        return downloadRom.call(this);
      };
      cls.prototype.checkForUpdates = function () {}; // hors ligne : pas de vérification auprès du site d'EmulatorJS
      const downloadFile = cls.prototype.downloadFile;
      cls.prototype.downloadFile = function (path, progress, notWithPath, opts = {}) {
        // rien depuis Internet (le cœur est fourni avec l'appli)
        if (typeof path === 'string' && /^https?:/i.test(path)) return Promise.resolve(-1);
        // (EmulatorJS ne lit le JSON que par http ; ici les fichiers viennent de l'appli)
        if (typeof path === 'string' && !notWithPath && path.endsWith('.json')) {
          return fetch(DATA + path).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status)))).then((data) => ({ data, headers: {} })).catch(() => -1);
        }
        return downloadFile.call(this, path, progress, notWithPath, opts);
      };
    },
  });

  // La sauvegarde en jeu va dans le dossier de DeSmuME avant le démarrage, comme une vraie cartouche.
  async function beforeRom(gm) {
    try {
      const cfg = '/home/web_user/.config/retroarch/retroarch.cfg';
      const text = new TextDecoder().decode(gm.FS.readFile(cfg));
      gm.FS.writeFile(cfg, `${text}video_font_enable = "false"\nmenu_enable_widgets = "false"\nnotification_show_fast_forward = "false"\n`);
    } catch (e) {
      log('retroarch.cfg', String(e));
    }
    const dir = '/data/saves/DeSmuME';
    bootSavePath = `${dir}/${romName.replace(/\.[^.]+$/, '')}.dsv`;
    try {
      if (o.save?.length) {
        mkdirs(gm, dir);
        gm.FS.writeFile(bootSavePath, toDsv(o.save));
        bootSave = 'loaded';
      } else {
        try { gm.FS.unlink(bootSavePath); } catch { /* aucune */ }
        bootSave = 'none';
      }
    } catch (e) {
      log('save', String(e));
      bootSave = 'failed';
    }
  }
  function mkdirs(gm, dir) {
    try { gm.FS.mkdirTree ? gm.FS.mkdirTree(dir) : gm.FS.mkdir(dir); } catch { /* existe */ }
  }

  // ---- la mémoire de la DS dans celle de WebAssembly ----------------------------------------------------------------
  // L'en-tête de la cartouche est recopié en mémoire principale à 0x027FFA80 et 0x027FFE00 au démarrage ; les deux
  // copies à 0x380 d'écart désignent la mémoire principale (pas la ROM ni une autre copie).
  function locateRam(late = false) {
    const hdr = header.subarray(0, 0x20);
    const h = heap();
    const hits = [];
    for (let p = indexOfBytes(h, hdr); p !== -1 && hits.length < 64; p = indexOfBytes(h, hdr, p + 1)) hits.push(p);
    for (const p of hits) {
      if (p >= 0x3ffe00 && hits.includes(p - 0x380)) {
        ram.base = p - 0x3ffe00;
        return true;
      }
    }
    // Sans la seconde copie (elle vient du jeu lui-même, pas de tous les jeux) : la copie de 0x027FFE00 dont la
    // mémoire a aussi, au point d'entrée de l'ARM9, le code de démarrage de la ROM – si une seule convient.
    if (!romSample || !late) return false;
    const ok = hits.filter((p) => p >= 0x3ffe00 && romSample.every((b, i) => h[p - 0x3ffe00 + entryRam + i] === b));
    if (ok.length !== 1) return false;
    ram.base = ok[0] - 0x3ffe00;
    return true;
  }
  const ramView = {
    read(off, len) {
      if (ram.base < 0 || off < 0 || off + len > ram.size) throw new Error('RAM not available');
      return heap().slice(ram.base + off, ram.base + off + len);
    },
    write(off, bytes) {
      if (ram.base < 0 || off < 0 || off + bytes.length > ram.size) throw new Error('RAM not available');
      heap().set(bytes, ram.base + off);
    },
  };
  // la ROM (domaine « ROM » de BizHawk) : lue dans le fichier du cœur, sans la recopier en entier
  const romView = {
    size: o.rom.length,
    read(a, n) {
      const out = new Uint8Array(n);
      const FS = GM().FS;
      const s = FS.open(`/${E().fileName}`, 'r');
      try { FS.read(s, out, 0, n, a); } finally { FS.close(s); }
      return out;
    },
  };

  // ---- vitesse -------------------------------------------------------------------------------------------------------
  let skipNow = null;
  function applySkip() {
    // DeSmuME : en avance rapide, sauter le dessin de quelques images (c'est le processeur émulé qui coûte)
    const v = speed > 1 ? String(Math.min(3, Math.max(1, Math.ceil(speed) - 1))) : '0';
    if (v === skipNow || !E()?.menuOptionChanged) return;
    skipNow = v;
    E().menuOptionChanged('desmume_frameskip', v);
  }
  function setSpeed(ratio) {
    speed = Math.min(4, Math.max(1, Number(ratio) || 1));
    pacer.setSpeed(speed);
    if (!GM()) return speed;
    if (speed > 1) {
      if (!E().isFastForward) {
        GM().setFastForwardRatio(0);
        E().isFastForward = true;
        GM().toggleFastForward(1);
      }
    } else {
      E().isFastForward = false;
      GM().toggleFastForward(0);
    }
    applySkip();
    return speed;
  }

  // ---- la vraie vitesse, mesurée ------------------------------------------------------------------------------------
  const rate = { f: 0, t: 0, value: 0 };
  setInterval(() => {
    if (!api.ready) return;
    const f = GM().getFrameNum();
    const t = performance.now();
    if (rate.t && t > rate.t) rate.value = ((f - rate.f) * 1000) / (t - rate.t) / PACE_FPS;
    rate.f = f;
    rate.t = t;
  }, 1000);

  const applyPause = () => {
    const want = apLocked || userPaused;
    if (!E()) return;
    if (want && !E().paused) E().pause(true);
    if (!want && E().paused) E().play(true);
  };

  async function coreShot() {
    const gm = GM();
    try { gm.FS.unlink('screenshot.png'); } catch { /* aucune */ }
    gm.functions.screenshot();
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 40));
      try {
        gm.FS.stat('/screenshot.png');
        return gm.FS.readFile('/screenshot.png');
      } catch { /* pas encore écrite */ }
    }
    return null;
  }

  const api = {
    ready: false,
    ramFound: () => ram.base >= 0,
    locateRam,
    ram: ramView,
    rom: romView,
    bootSave: () => bootSave,
    setSpeed,
    speed: () => speed,
    realSpeed: () => rate.value,
    setFullTurbo(on) {
      fullTurbo = !!on;
      pacer.full = fullTurbo;
    },
    paused: () => !!E()?.paused,
    setPaused(on) {
      userPaused = !!on;
      applyPause();
    },
    lock() {
      apLocked = true;
      applyPause();
    },
    unlock() {
      if (!apLocked) return;
      apLocked = false;
      applyPause();
    },
    frames: () => GM()?.getFrameNum() || 0,
    getState: () => GM().getState(),
    loadState: (u8) => GM().loadState(u8),
    screenshot: coreShot,
    /** La sauvegarde en jeu, brute (sans le bloc de DeSmuME) ; null si le jeu n'a encore rien écrit. */
    getSave() {
      GM().functions.saveSaveFiles();
      const path = GM().getSaveFilePath();
      if (!GM().FS.analyzePath(path).exists) return null;
      return fromDsv(GM().FS.readFile(path));
    },
    /** Remplace la sauvegarde en jeu et redémarre la console (comme changer de cartouche). */
    loadSave(bytes) {
      const path = GM().getSaveFilePath();
      mkdirs(GM(), path.slice(0, path.lastIndexOf('/')));
      GM().FS.writeFile(path, toDsv(bytes));
      GM().loadSaveFiles();
      GM().restart();
    },
    restart: () => GM().restart(),
    setVolume(v) {
      E().volume = v;
      E().setVolume(v);
    },
    /** Disposition des deux écrans : 'top/bottom' (l'un sur l'autre) ou 'left/right' (côte à côte). */
    setLayout(v) {
      E()?.menuOptionChanged?.('desmume_screens_layout', v);
    },
  };

  // ---- EmulatorJS ------------------------------------------------------------------------------------------------
  // Pas de verrouillage de la souris : le clic sur l'écran du bas sert de stylet.
  Element.prototype.requestPointerLock = function () {};
  const blob = new Blob([o.rom], { type: 'application/octet-stream' });
  o.rom = null; // (la ROM ne reste que dans le cœur)
  window.EJS_player = '#game';
  window.EJS_pathtodata = DATA;
  window.EJS_core = 'desmume';
  window.EJS_gameUrl = URL.createObjectURL(blob);
  window.EJS_gameName = romName;
  window.EJS_startOnLoaded = true;
  window.EJS_CacheLimit = 0;
  window.EJS_disableLocalStorage = true;
  window.EJS_threads = false;
  window.EJS_language = 'en-US';
  window.EJS_disableAutoLang = true;
  window.EJS_volume = o.volume ?? 0.6;
  window.EJS_color = '#6fd3a5';
  window.EJS_backgroundColor = '#000';
  window.EJS_Buttons = {
    playPause: false, restart: false, mute: false, settings: false, fullscreen: false, saveState: false, loadState: false,
    screenRecord: false, gamepad: false, cheat: false, volume: false, saveSavFiles: false, loadSavFiles: false, quickSave: false,
    quickLoad: false, screenshot: false, cacheManager: false, exitEmulation: false, netplay: false, diskButton: false,
  };
  // Les touches (clavier AZERTY comme QWERTY : des lettres présentes aux deux) : voir KEYS dans player.js.
  window.EJS_defaultControls = { 0: o.controls, 1: {}, 2: {}, 3: {} };
  window.EJS_defaultOptions = {
    desmume_screens_layout: o.layout || 'top/bottom',
    desmume_pointer_type: 'touch',
    desmume_pointer_mouse: 'enabled',
    desmume_advanced_timing: 'disabled',
    desmume_frameskip: '0',
    lockMouse: 'disabled',
    keyboardInput: 'disabled',
    altKeyboardInput: 'disabled',
    'save-save-interval': '10',
  };
  window.EJS_onGameStart = () => {
    URL.revokeObjectURL(window.EJS_gameUrl);
    try {
      // nos touches gagnent sur celles qu'EmulatorJS a gardées d'une partie précédente
      E().controls = JSON.parse(JSON.stringify(window.EJS_defaultControls));
      for (const set of [E().controls, E().defaultControllers]) {
        for (const p of Object.values(set || {})) if (p) for (const n of Object.keys(p)) if (Number(n) >= 12) delete p[n];
      }
      E().enableMouseLock = false;
    } catch { /* ancienne version */ }
    if (bootSave === 'loaded' && GM().getSaveFilePath() !== bootSavePath) bootSave = 'missed';
    try { E().on('saveSaveFiles', () => o.onSaved?.()); } catch { /* ancienne version */ }
    api.ready = true;
    setSpeed(speed);
    o.onStart?.({ bootSave });
    // la mémoire principale : l'en-tête y est recopié au démarrage ; on réessaie quelques secondes au besoin
    let tries = 0;
    const find = () => {
      if (locateRam(tries >= 12)) return o.onRam?.(true);
      if (++tries < 60) setTimeout(find, 250);
      else o.onRam?.(false);
    };
    find();
  };
  const s = document.createElement('script');
  s.src = `${DATA}loader.js`;
  document.body.appendChild(s);
  return api;
}
