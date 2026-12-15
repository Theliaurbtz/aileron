// La fenêtre du jeu : l'émulateur intégré, la barre (vitesse, sauvegardes rapides, Archipelago) et le panneau en direct.
import { h, clear, toast } from './dom.js';
import { startEmulator } from './emu.js';
import { processLine, ndsDomains } from './lib/connector.mjs';
import { keysFrom, PAD } from './lib/keys.js';
import './panel.js';

const A = window.aileron;
const bar = document.getElementById('bar');
const side = document.getElementById('side');
const bootBox = document.getElementById('boot');
const bootText = document.getElementById('bootText');

// Les touches de la DS : celles des réglages, sinon celles par défaut (lib/keys.js).
let KEYS = keysFrom({});
const controlsOf = (keys) => Object.fromEntries(keys.map((k) => [k.i, { value: k.code, value2: PAD[k.i] }]));

let emu = null;
let boot = null;
let speed = 1;
let lastFast = 4;
let apState = { listening: false, connected: false, port: 0 };
let lastSramSig = '';

function fail(text) {
  bootBox.classList.add('err');
  bootText.textContent = text;
}

// ---- la barre ------------------------------------------------------------------------------------------------------

function renderBar() {
  clear(bar);
  const speeds = h('span', { class: 'speeds', title: 'Vitesse du jeu (Tab : passer de ×1 à la vitesse rapide)' },
    ...[1, 2, 3, 4].map((s) => h('button', { class: s === speed ? 'on' : '', onclick: () => setSpeed(s) }, `×${s}`)));
  const real = h('span', { class: 'real', id: 'real' }, '');
  const slot = boot?.settings?.quickSlot || 1;
  const ap = h('span', { class: `ap ${apState.connected ? 'connected' : apState.listening ? 'listening' : ''}`, title: apState.listening ? `Le client BizHawk d'Archipelago se connecte ici comme à BizHawk (port ${apState.port}).` : 'Archipelago : désactivé pour cette partie' },
    h('span', { class: 'dot' }),
    apState.connected ? 'Archipelago connecté' : apState.listening ? 'Archipelago : en attente du client' : 'Archipelago : non');
  bar.append(
    h('span', { class: 'title', title: boot?.game?.name || '' }, boot?.game?.name || 'Aileron'),
    speeds, real,
    h('span', { class: 'sep' }),
    h('button', { title: `Sauvegarde rapide (F5) – emplacement ${slot}`, onclick: () => quickSave(slot) }, '💾 Sauver'),
    h('button', { title: `Chargement rapide (F8) – emplacement ${slot}`, onclick: () => quickLoad(slot) }, '📂 Charger'),
    h('button', { title: 'Pause (P)', onclick: togglePause, id: 'pauseBtn' }, emu?.paused() ? '▶ Reprendre' : '⏸ Pause'),
    h('button', { class: 'ghost', title: 'Couper / remettre le son (M)', onclick: toggleMute }, muted ? '🔇' : '🔊'),
    h('button', { class: 'ghost', title: layout === 'top/bottom' ? 'Écrans côte à côte' : 'Écrans l\'un sur l\'autre', onclick: toggleLayout }, layout === 'top/bottom' ? '⇆' : '⇅'),
    h('button', { class: 'ghost', title: 'Plein écran (F11)', onclick: toggleFullscreen }, '⛶'),
    h('button', { class: 'ghost', title: 'Capture d\'écran (F12), rangée dans Images\\Aileron', onclick: takeShot }, '📷'),
    h('span', { class: 'sep' }),
    ap,
    h('span', { class: 'grow' }),
    h('button', { class: 'ghost', title: 'Table des types', onclick: () => A.openTypes() }, '📊 Types'),
    h('button', { class: 'ghost', title: 'Afficher ou cacher le panneau en direct', onclick: togglePanel }, side.classList.contains('hidden') ? '▸ Panneau' : '◂ Panneau'),
  );
}

function renderKeys() {
  const keys = document.getElementById('keys');
  clear(keys).append(
    ...KEYS.filter((k) => k.i < 4 || k.i > 7).map((k) => h('span', {}, h('kbd', {}, k.label), ` ${k.name}`)),
    h('span', {}, h('kbd', {}, KEYS.filter((k) => k.i >= 4 && k.i <= 7).map((k) => k.label).join(' ')), ' croix'),
    h('span', {}, 'Écran du bas : souris'),
    h('span', {}, h('kbd', {}, 'Tab'), ' vitesse'),
    h('span', {}, h('kbd', {}, 'F5'), '/', h('kbd', {}, 'F8'), ' sauver/charger'),
    h('span', {}, h('kbd', {}, 'F11'), ' plein écran'),
    h('span', {}, h('kbd', {}, 'F12'), ' capture'),
    h('span', {}, h('kbd', {}, 'M'), ' son'),
    h('span', { class: 'faint' }, 'Manette : branchée, elle marche directement'),
  );
}

let layout = 'top/bottom';
function toggleLayout() {
  layout = layout === 'top/bottom' ? 'left/right' : 'top/bottom';
  emu?.setLayout(layout);
  A.emu.setOption('layout', layout).catch(() => {});
  renderBar();
}

let muted = false;
function toggleMute() {
  muted = !muted;
  emu?.setVolume(muted ? 0 : (boot?.settings?.volume ?? 0.6));
  toast(muted ? 'Son coupé (M pour le remettre).' : 'Son remis.');
  renderBar();
}

async function takeShot() {
  const png = await thumb();
  if (!png) return toast('Capture impossible pour l\'instant.');
  try {
    await A.emu.saveShot(png);
    toast('📷 Capture rangée dans Images\\Aileron.');
  } catch (e) {
    toast(`Capture non enregistrée : ${e.message}`);
  }
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.getElementById('stage').requestFullscreen().catch(() => {});
}

function setSpeed(s) {
  speed = s;
  if (s > 1) lastFast = s;
  emu?.setSpeed(s);
  A.emu.setSpeed(s).catch(() => {});
  renderBar();
}

function togglePause() {
  if (!emu?.ready) return;
  emu.setPaused(!emu.paused());
  document.querySelector('.pause-veil')?.remove();
  if (emu.paused()) document.getElementById('stage').append(h('div', { class: 'pause-veil' }, 'Pause'));
  renderBar();
}

function togglePanel() {
  side.classList.toggle('hidden');
  A.emu.setPanel(!side.classList.contains('hidden')).catch(() => {});
  renderBar();
}

setInterval(() => {
  const el = document.getElementById('real');
  if (!el || !emu?.ready) return;
  const r = emu.realSpeed();
  el.textContent = r ? `réel ×${r.toFixed(1).replace('.', ',')}` : '';
  el.classList.toggle('slow', speed > 1 && r > 0 && r < speed * 0.8);
  el.title = speed > 1 && r < speed * 0.8 ? 'Ton PC ne va pas plus vite avec cet émulateur (le lecteur natif prévu ensuite ira plus vite).' : '';
}, 1000);

// ---- sauvegardes ---------------------------------------------------------------------------------------------------

async function thumb() {
  try {
    return await emu.screenshot();
  } catch {
    return null;
  }
}

async function quickSave(slot) {
  if (!emu?.ready) return;
  try {
    const state = emu.getState();
    await A.emu.saveState({ kind: 'slot', slot, state, png: await thumb() });
    toast(`Sauvegarde rapide ${slot} faite.`);
  } catch (e) {
    toast(`La sauvegarde rapide a échoué : ${e.message}`, 'bad');
  }
}

async function quickLoad(slot) {
  if (!emu?.ready) return;
  try {
    const bytes = await A.emu.readState({ kind: 'slot', slot });
    if (!bytes) return toast(`L'emplacement ${slot} est vide.`, 'warn');
    emu.loadState(bytes);
    toast(`Emplacement ${slot} chargé.`);
  } catch (e) {
    toast(`Le chargement a échoué : ${e.message}`, 'bad');
  }
}

// la sauvegarde en jeu : envoyée à l'appli dès qu'elle change (le jeu a sauvé)
function sig(b) {
  let x = 2166136261;
  for (let i = 0; i < b.length; i += 7) x = Math.imul(x ^ b[i], 16777619);
  return `${b.length}:${x >>> 0}`;
}
async function flushSram(force = false) {
  if (!emu?.ready) return;
  let bytes;
  try {
    bytes = emu.getSave();
  } catch {
    return;
  }
  if (!bytes) return;
  const s = sig(bytes);
  if (!force && s === lastSramSig) return;
  lastSramSig = s;
  await A.emu.sram(bytes).catch((e) => toast(`La sauvegarde en jeu n'a pas pu être écrite : ${e.message}`, 'bad'));
}

let autoTimer = null;
function startAutosave(min) {
  clearInterval(autoTimer);
  if (!min) return;
  autoTimer = setInterval(async () => {
    if (!emu?.ready || emu.paused()) return;
    try {
      await A.emu.saveState({ kind: 'auto', state: emu.getState(), png: await thumb() });
    } catch {
      // la prochaine fois
    }
  }, min * 60000);
}

// ---- le panneau en direct : la mémoire demandée par l'appli ----------------------------------------------------------

const liveWant = { regions: [], full: true };
A.on('emu:live-order', ({ cmd, args }) => {
  if (cmd === 'full') liveWant.full = true;
  if (cmd === 'regions') {
    liveWant.regions = String(args?.[0] || '').split(',').filter(Boolean).map((p) => {
      const [a, n] = p.split(':').map((x) => parseInt(x, 16));
      return [a, n];
    }).filter(([a, n]) => a >= 0x02000000 && n > 0 && n <= 0x400000);
  }
});
setInterval(() => {
  if (!emu?.ready || !emu.ramFound()) return;
  const regions = [];
  let full = false;
  try {
    if (liveWant.full) {
      regions.push({ addr: 0x02000000, b: emu.ram.read(0, 0x400000) });
      full = true;
      liveWant.full = false;
    } else {
      for (const [a, n] of liveWant.regions) {
        const off = (a - 0x02000000) & 0x3fffff;
        if (off + n <= 0x400000) regions.push({ addr: a, b: emu.ram.read(off, n) });
      }
    }
  } catch {
    return;
  }
  A.emu.snap({ frame: emu.frames(), full, regions });
}, 250);

// ---- Archipelago : les requêtes du client BizHawk ---------------------------------------------------------------------

let apEnv = null;
A.on('emu:ap-line', ({ id, line }) => {
  let out;
  if (!emu?.ready || !emu.ramFound()) {
    out = line === 'VERSION' ? '1' : JSON.stringify([{ type: 'ERROR', err: 'The game is not running yet' }]);
  } else {
    if (!apEnv) {
      apEnv = {
        system: 'NDS',
        hash: boot.hash,
        domains: ndsDomains(emu.ram, null),
        lock: () => emu.lock(),
        unlock: () => emu.unlock(),
        message: (m) => toast(`Archipelago : ${m}`),
      };
      // (la ROM n'est lue qu'à la demande, par morceaux)
      apEnv.domains.ROM = { size: emu.rom.size, read: (a, n) => emu.rom.read(a, n) };
    }
    out = processLine(line, apEnv);
  }
  A.emu.apReply(id, out);
});
A.on('emu:ap-idle', () => emu?.unlock());
A.on('emu:ap-status', (st) => {
  const was = apState.connected;
  apState = st;
  if (st.connected && !was) toast('Le client d\'Archipelago est connecté.');
  if (!st.connected && was) toast('Le client d\'Archipelago s\'est déconnecté.', 'warn');
  renderBar();
});

// ---- ordres de l'appli (page Sauvegardes, fermeture) -----------------------------------------------------------------

A.on('emu:cmd', async (c) => {
  if (c.cmd === 'flush') {
    await flushSram(true);
    A.emu.flushed();
    return;
  }
  if (!emu?.ready) return toast('Le jeu n\'a pas fini de démarrer.', 'warn');
  if (c.cmd === 'quickSave') return quickSave(c.slot || boot.settings.quickSlot || 1);
  if (c.cmd === 'quickLoad') return quickLoad(c.slot || boot.settings.quickSlot || 1);
  if (c.cmd === 'saveNamed') {
    try {
      await A.emu.saveState({ kind: 'named', label: c.label || '', state: emu.getState(), png: await thumb() });
      toast('Sauvegarde enregistrée.');
    } catch (e) {
      toast(`La sauvegarde a échoué : ${e.message}`, 'bad');
    }
  }
  if (c.cmd === 'loadState') {
    try {
      emu.loadState(c.bytes);
      toast('Sauvegarde chargée.');
    } catch (e) {
      toast(`Le chargement a échoué : ${e.message}`, 'bad');
    }
  }
  if (c.cmd === 'loadSave') {
    emu.loadSave(c.bytes);
    lastSramSig = sig(c.bytes);
    toast('Nouvelle sauvegarde en jeu : la console redémarre.');
  }
});
A.on('toast', (t) => toast(t.text, t.kind));

// ---- clavier -----------------------------------------------------------------------------------------------------------

window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) setSpeed(speed > 1 ? 1 : lastFast);
  } else if (e.key === 'F5') {
    e.preventDefault();
    quickSave(boot?.settings?.quickSlot || 1);
  } else if (e.key === 'F8') {
    e.preventDefault();
    quickLoad(boot?.settings?.quickSlot || 1);
  } else if (e.key === 'F12') {
    e.preventDefault();
    if (!e.repeat) takeShot();
  } else if (e.key === 'F11') {
    e.preventDefault();
    toggleFullscreen();
  } else if (!e.ctrlKey && !e.altKey && (e.key === 'p' || e.key === 'P')) {
    togglePause();
  } else if (!e.ctrlKey && !e.altKey && (e.key === 'm' || e.key === 'M')) {
    toggleMute();
  }
}, true);

// ---- démarrage ---------------------------------------------------------------------------------------------------------

(async () => {
  renderKeys();
  try {
    boot = await A.emu.boot();
  } catch (e) {
    return fail(`Impossible de préparer le jeu : ${e.message}`);
  }
  document.title = `${boot.game.name} – Aileron`;
  KEYS = keysFrom(boot.settings.keys);
  layout = boot.settings.layout === 'left/right' ? 'left/right' : 'top/bottom';
  renderKeys();
  if (boot.settings.panel === false) side.classList.add('hidden');
  speed = 1;
  renderBar();
  if (boot.game.system !== 'nds') return fail('L\'émulateur intégré ne lit que les jeux DS pour l\'instant. Choisis « BizHawk » dans les réglages pour ce jeu.');
  bootText.textContent = 'Lecture de la ROM…';
  let rom;
  try {
    const r = await fetch(boot.romUrl);
    if (!r.ok) throw new Error(`ROM introuvable (${r.status})`);
    rom = new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    return fail(`Impossible de lire la ROM : ${e.message}`);
  }
  bootText.textContent = 'Démarrage de la console…';
  if (boot.save) lastSramSig = sig(boot.save);
  emu = startEmulator({
    rom,
    romName: boot.romName,
    save: boot.save,
    volume: boot.settings.volume,
    controls: controlsOf(KEYS),
    layout,
    onLog: (...a) => console.warn(...a),
    onSaved: () => flushSram(),
    onStart: (info) => {
      bootBox.remove();
      renderBar();
      if (info.bootSave === 'missed' || info.bootSave === 'failed') toast('La sauvegarde en jeu n\'a pas pu être chargée au démarrage.', 'bad');
      if (boot.notice) toast(boot.notice);
    },
    onRam: async (ram) => {
      if (!ram) toast('La mémoire du jeu n\'a pas été trouvée : Archipelago et le panneau en direct ne marcheront pas.', 'bad');
      const st = await A.emu.started({ ram }).catch((e) => ({ error: e.message }));
      if (st?.error) toast(st.error, 'bad');
      for (const w of st?.warnings || []) toast(w, 'warn');
    },
  });
  rom = null;
  window.__aileronEmu = emu; // (tests)
  startAutosave(boot.settings.autosaveMin);
  setInterval(() => flushSram(), 30000);
})();
