// Fenêtre principale : bibliothèque, sauvegardes, Archipelago, réglages, aide.
import { h, clear, toast, fmtDate, confirmDialog } from './dom.js';
import { keysFrom, keyLabel, RESERVED } from './lib/keys.js';

const A = window.aileron;
const main = document.getElementById('main');
let S = null; // état renvoyé par le processus principal
let page = 'library';
let savesGame = null; // jeu choisi dans l'onglet Sauvegardes
let installing = null; // progression de l'installation de BizHawk

async function refresh() {
  S = await A.state();
  render();
}

function go(p) {
  page = p;
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('on', b.dataset.page === p));
  render();
}

document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => go(b.dataset.page)));
document.getElementById('open-types').addEventListener('click', () => A.openTypes());
document.getElementById('open-panel').addEventListener('click', () => A.openPanel());

const run = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    toast(e.message, 'bad');
    return null;
  }
};

function render() {
  if (!S) return;
  clear(main);
  if (S.running) main.append(nowPlaying());
  const pages = { library, saves: savesPage, ap: apPage, settings, help };
  main.append(...[].concat(pages[page]()));
}

// ---- bandeau « en cours » ---------------------------------------------------------------------------------------

function nowPlaying() {
  const slot = S.settings.quickSlot || 1;
  const integ = S.running.engine === 'integre';
  return h('div', { class: 'card nowplaying' },
    h('span', { class: `dot ${S.live?.status === 'live' ? 'live' : 'warn'}` }),
    h('div', { class: 'grow' },
      h('div', { class: 'np-title' }, `En cours : ${S.running.name}`),
      h('div', { class: 'tiny muted' }, integ
        ? `Dans la fenêtre du jeu.${S.running.ap ? ` Archipelago : ${S.running.apStatus?.connected ? 'client connecté' : 'en attente du client BizHawk d\'Archipelago'}.` : ''}`
        : S.running.ap ? 'Mode Archipelago : le connecteur est chargé dans BizHawk.' : 'BizHawk est ouvert.'),
    ),
    h('button', { class: 'primary', onclick: run(async () => {
      const r = await A.saves.quickSave(slot);
      if (!integ) toast(r.ok ? `Sauvegarde rapide faite (emplacement ${slot}).` : r.detail, r.ok ? 'good' : 'warn');
    }) }, '💾 Sauvegarde rapide'),
    h('button', { onclick: run(async () => {
      const r = await A.saves.quickLoad(slot);
      if (!integ) toast(r.ok ? `Emplacement ${slot} chargé.` : r.detail || 'Rien à charger.', r.ok ? 'good' : 'warn');
    }) }, '⏮ Chargement rapide'),
    h('button', { class: 'ghost', onclick: () => go('saves') }, 'Toutes les sauvegardes'),
  );
}

// ---- bibliothèque -----------------------------------------------------------------------------------------------

function library() {
  const games = [...S.games].sort((a, b) => (b.lastPlayed || b.addedAt) - (a.lastPlayed || a.addedAt));
  const head = h('div', { class: 'page-head' },
    h('h2', {}, 'Bibliothèque'),
    h('label', { class: 'switch', title: 'Charge le connecteur d\'Archipelago avec le jeu' },
      h('input', { type: 'checkbox', checked: S.settings.apMode, onchange: run(async (e) => {
        S = await A.setSettings({ apMode: e.target.checked });
        render();
      }) }), 'Mode Archipelago'),
    h('button', { class: 'primary', onclick: run(async () => {
      report(await A.library.pick());
    }) }, '＋ Ajouter des jeux'),
  );
  const needsBizhawk = S.settings.engine === 'bizhawk' || S.games.some((g) => g.system !== 'nds');
  const warn = !S.bizhawk.path && needsBizhawk
    ? h('div', { class: 'card row' }, h('span', {}, '⚠️'), h('span', { class: 'grow' }, 'BizHawk n\'est pas encore choisi.'), h('button', { class: 'primary', onclick: () => go('settings') }, 'Régler BizHawk'))
    : null;
  const drop = h('div', { class: 'drop' }, 'Glisse tes ROMs ici (.nds, .gba, .gb, .gbc, ou un .zip qui en contient une), ou une sauvegarde en jeu (.SaveRAM de BizHawk, .sav, .dsv) pour l\'importer. L\'appli ne contient aucun jeu : utilise les tiennes.');
  const list = games.length
    ? h('div', { class: 'games' }, ...games.map(gameCard))
    : h('div', { class: 'empty-state' }, 'Ta bibliothèque est vide.', h('br'), 'Ajoute ta ROM de Pokémon Noir pour commencer.');
  // reprendre en un clic le dernier jeu lancé
  const last = games.find((g) => g.lastPlayed && !g.notRom);
  const resume = last && !S.running ? h('div', { class: 'card row resume' },
    h('div', { class: 'stripe-dot', style: `background:${last.color || 'var(--accent2)'}` }),
    h('div', { class: 'grow' }, h('div', {}, h('b', {}, last.name)), h('div', { class: 'tiny faint' }, `Dernière partie ${fmtDate(last.lastPlayed)}`)),
    h('button', { class: 'primary big', onclick: run(async () => {
      const r = await A.game.play(last.id);
      toast(`${last.name} se lance${S.settings.apMode ? ' avec Archipelago' : ''}…`, 'good');
      for (const w of r.warnings || []) toast(w, 'warn');
      refresh();
    }) }, '▶ Continuer'),
  ) : null;
  return [head, warn, resume, drop, list].filter(Boolean);
}

function report(results) {
  for (const r of results || []) {
    if (r.kind === 'save') saveDropped(r.file);
    else if (r.kind === 'state') stateDropped(r.error);
    else if (r.error) toast(r.error, 'bad');
    else toast(`${r.game.name} ${r.existed ? 'est déjà dans la bibliothèque' : 'ajouté'}${r.game.langLabel ? ` (${r.game.langLabel})` : ''}.`, 'good');
  }
  refresh();
}

function gameCard(g) {
  const sys = { nds: 'Nintendo DS', gba: 'Game Boy Advance', gb: 'Game Boy', gbc: 'Game Boy Color', sgb: 'Game Boy' }[g.system] || g.system;
  const apOk = g.gen !== 5 || ['IRBO', 'IRAO'].includes(g.code);
  const live = g.gen && g.gen <= 5 && g.gen !== 4 ? (g.lang === 'en' ? 'good' : 'warn') : g.gen === 4 ? 'warn' : null;
  const playing = S.running?.id === g.id;
  return h('div', { class: 'card game' },
    h('div', { class: 'stripe', style: `background:${g.color || 'var(--accent2)'}` }),
    h('div', { class: 'g-name' }, g.name),
    h('div', { class: 'row' },
      h('span', { class: 'pill' }, sys),
      g.langLabel ? h('span', { class: 'pill' }, g.langLabel) : null,
      g.code ? h('span', { class: 'pill mono', title: 'Code du jeu' }, g.code) : null,
    ),
    h('div', { class: 'row tiny' },
      live ? h('span', { class: `pill ${live}`, title: live === 'good' ? 'Testé en vrai jeu' : 'Devrait marcher, pas encore vérifié en jeu' }, live === 'good' ? 'Panneau en direct ✓' : 'Panneau en direct (à vérifier)') : h('span', { class: 'pill' }, 'Pas de panneau en direct'),
      g.gen === 5 ? h('span', { class: `pill ${apOk ? 'good' : 'bad'}`, title: apOk ? '' : 'Archipelago demande la ROM anglaise' }, apOk ? 'Archipelago ✓' : 'Archipelago ✗') : null,
    ),
    g.notRom ? h('div', { class: 'tiny', style: 'color:var(--bad)' }, g.notRom === 'state'
      ? '✗ Ce fichier est une sauvegarde d\'état de BizHawk renommée, pas le jeu. Retire-le (⋯) et ajoute ton fichier .nds.'
      : '✗ Ce fichier n\'est pas une vraie ROM. Retire-le (⋯) et ajoute ton fichier .nds.') : null,
    h('div', { class: 'tiny faint' }, g.lastPlayed ? `Joué ${fmtDate(g.lastPlayed)}` : 'Jamais lancé'),
    h('div', { class: 'g-actions' },
      playing
        ? h('button', { class: 'big', onclick: run(async () => A.game.stop()) }, '■ Arrêter')
        : h('button', { class: 'primary big', disabled: !!S.running || !!g.notRom, onclick: run(async () => {
          const r = await A.game.play(g.id);
          toast(`${g.name} se lance${S.settings.apMode ? ' avec Archipelago' : ''}${r.engine === 'integre' ? ' dans sa fenêtre' : ' dans BizHawk'}…`, 'good');
          for (const w of r.warnings || []) toast(w, 'warn');
          refresh();
        }) }, '▶ Jouer'),
      g.system === 'nds' && apOk && g.gen === 5 ? h('button', { title: 'Rejoindre une partie Archipelago avec ce jeu', onclick: () => {
        joinForm.gameId = g.id;
        joinForm.patch = '';
        joinForm.info = null;
        go('ap');
      } }, '🌐') : null,
      h('button', { title: 'Sauvegardes', onclick: () => {
        savesGame = g.id;
        go('saves');
      } }, '💾'),
      h('button', { title: 'Plus', onclick: () => gameMenu(g) }, '⋯'),
    ),
  );
}

async function gameMenu(g) {
  const choice = await confirmDialog(g.name, [
    h('p', { class: 'muted tiny' }, g.path),
  ], [['import', '📥 Importer une sauvegarde en jeu'], ['reveal', 'Afficher le fichier'], ['remove', 'Retirer de la bibliothèque'], ['cancel', 'Fermer']]);
  if (choice === 'import') await importFlow(g);
  if (choice === 'reveal') A.library.reveal(g.id);
  if (choice === 'remove') {
    await A.library.remove(g.id);
    toast('Retiré de la bibliothèque (le fichier n\'est pas effacé).');
    refresh();
  }
}

// glisser-déposer
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.querySelector('.drop')?.classList.add('over');
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.querySelector('.drop')?.classList.remove('over');
});
document.addEventListener('drop', run(async (e) => {
  e.preventDefault();
  document.querySelector('.drop')?.classList.remove('over');
  const paths = [...e.dataTransfer.files].map((f) => A.library.pathOf(f)).filter(Boolean);
  if (paths.length) report(await A.library.add(paths));
}));

// ---- sauvegardes ------------------------------------------------------------------------------------------------

function savesPage() {
  const games = S.games;
  if (!games.length) return [h('h2', {}, 'Sauvegardes'), h('div', { class: 'empty-state' }, 'Ajoute un jeu d\'abord.')];
  if (!savesGame || !games.some((g) => g.id === savesGame)) savesGame = S.running?.id || [...games].sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0))[0].id;
  const g = games.find((x) => x.id === savesGame);
  const body = h('div', { class: 'stack' }, h('div', { class: 'muted' }, 'Chargement…'));
  const head = h('div', { class: 'page-head' },
    h('h2', {}, 'Sauvegardes'),
    h('select', { onchange: (e) => {
      savesGame = e.target.value;
      render();
    } }, ...games.map((x) => h('option', { value: x.id, selected: x.id === savesGame }, x.name + (x.langLabel ? ` (${x.langLabel})` : '')))),
  );
  fillSaves(body, g);
  return [head, body];
}

async function fillSaves(body, g) {
  let data;
  try {
    data = await A.saves.list(g.id);
  } catch (e) {
    clear(body).append(h('div', { class: 'card' }, e.message));
    return;
  }
  const playing = S.running?.id === g.id;
  const integ = data.engine === 'integre';
  clear(body);
  // actions de la partie en cours
  if (playing) {
    body.append(h('div', { class: 'card row' },
      h('button', { class: 'primary', onclick: run(async () => {
        const label = await promptText('Nom de la sauvegarde', 'Avant l\'arène');
        if (label === null) return;
        const r = await A.saves.saveNamed(label);
        toast(r.ok ? 'Sauvegarde enregistrée.' : r.detail, r.ok ? 'good' : 'warn');
      }) }, '＋ Nouvelle sauvegarde nommée'),
      h('span', { class: 'tiny muted grow' }, S.running.engine === 'integre'
        ? 'Dans la fenêtre du jeu : F5 pour la sauvegarde rapide, F8 pour la recharger.'
        : 'Les touches de BizHawk marchent aussi : Maj+F1…F10 pour sauvegarder dans un emplacement, F1…F10 pour le charger.'),
    ));
  }
  // sauvegarde en jeu
  const sr = data.saveRam;
  if (integ) body.append(integratedSram(g, data));
  else body.append(h('div', { class: 'card stack' },
    h('div', { class: 'row' },
      h('h3', { class: 'grow' }, 'Sauvegarde en jeu'),
      h('button', { onclick: run(() => importFlow(g)) }, '⬇ Importer un .sav / .dsv'),
      h('button', { disabled: !sr.exists, onclick: run(async () => {
        const r = await A.saves.export(g.id);
        if (r) toast('Sauvegarde exportée.', 'good');
      }) }, '⬆ Exporter'),
    ),
    h('p', { class: 'tiny muted' }, !data.known
      ? 'Lance le jeu une fois avec l\'appli : BizHawk lui donne alors un nom, et l\'appli trouve ses sauvegardes.'
      : sr.exists
        ? `Celle que le jeu écrit quand tu sauvegardes dans le menu. Dernière : ${fmtDate(sr.mtime)}.`
        : 'Pas encore de sauvegarde en jeu pour ce jeu.'),
    sr.path ? h('p', { class: 'tiny faint' }, h('span', { class: 'mono' }, sr.path)) : null,
  ));
  // sauvegardes d'état
  const states = data.states;
  body.append(h('div', { class: 'row' }, h('h3', { class: 'grow' }, 'Sauvegardes d\'état'), h('span', { class: 'tiny muted' }, `${states.length} sauvegarde${states.length > 1 ? 's' : ''}`)));
  if (!states.length) {
    body.append(h('div', { class: 'empty-state' }, playing ? 'Pas encore de sauvegarde d\'état. Utilise « Sauvegarde rapide » en haut.' : 'Pas encore de sauvegarde d\'état pour ce jeu.'));
    return;
  }
  body.append(h('div', { class: 'saves' }, ...states.map((s) => saveCard(g, s, playing))));
}

// la sauvegarde en jeu de l'émulateur intégré, et le lien avec celle de BizHawk
function integratedSram(g, data) {
  const it = data.integrated;
  const sr = data.saveRam;
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' },
      h('h3', { class: 'grow' }, 'Sauvegarde en jeu'),
      h('button', { onclick: run(() => importFlow(g)) }, '⬇ Importer un .sav / .dsv / .SaveRAM'),
      h('button', { disabled: !it.exists, onclick: run(async () => {
        const r = await A.saves.export(g.id);
        if (r) toast('Sauvegarde exportée.', 'good');
      }) }, '⬆ Exporter'),
    ),
    h('p', { class: 'tiny muted' }, 'La sauvegarde en jeu est celle que tu fais dans le menu du jeu (chez BizHawk : NDS\\SaveRAM\\….SaveRAM) : elle passe d\'un émulateur à l\'autre. Les sauvegardes d\'état (QuickSave, .State) sont des photos de la console et restent dans leur émulateur.'),
    it.exists
      ? h('div', { class: 'row sram-file' },
        h('span', { class: 'ic' }, '📄'),
        h('div', { class: 'grow' },
          h('div', {}, h('b', {}, 'Ta sauvegarde en jeu'), ` · ${Math.round(it.size / 1024)} Ko · modifiée ${fmtDate(it.mtime)}`),
          it.from ? h('div', { class: 'tiny faint' }, `Importée ${fmtDate(it.from.at)} depuis ${it.from.name}`) : null,
          h('div', { class: 'tiny faint' }, 'Le jeu la charge tout seul : lance-le et choisis « Continuer » dans son menu.')),
      )
      : h('p', { class: 'tiny muted' }, 'Pas encore de sauvegarde en jeu. Au premier lancement, l\'appli reprend celle de BizHawk si elle la trouve.'),
    h('div', { class: 'row' },
      h('button', { onclick: run(async () => {
        const c = await confirmDialog('Reprendre la sauvegarde de BizHawk ?', [h('p', {}, 'La sauvegarde en jeu de BizHawk remplace celle de l\'émulateur intégré. L\'actuelle est gardée dans le dossier « backups ».')], [['yes', 'Reprendre'], ['cancel', 'Annuler']]);
        if (c !== 'yes') return;
        const r = await A.saves.fromBizhawk(g.id);
        toast(`Sauvegarde de BizHawk reprise (${r.from.split(/[\\/]/).pop()}).`, 'good');
        render();
      }) }, '⇠ Reprendre celle de BizHawk'),
      h('button', { disabled: !it.exists, onclick: run(async () => {
        const c = await confirmDialog('Copier vers BizHawk ?', [h('p', {}, 'La sauvegarde en jeu de l\'émulateur intégré remplace celle de BizHawk, pour continuer la partie dans BizHawk. L\'ancienne est copiée dans le dossier « backups ».'), h('p', { class: 'tiny muted' }, 'Ferme BizHawk avant.')], [['yes', 'Copier'], ['cancel', 'Annuler']]);
        if (c !== 'yes') return;
        const r = await A.saves.toBizhawk(g.id);
        toast(`Copiée vers BizHawk${r.backup ? ' (l\'ancienne est gardée)' : ''}.`, 'good');
      }) }, 'Copier vers BizHawk ⇢'),
      sr?.exists ? h('span', { class: 'tiny faint' }, `BizHawk : ${fmtDate(sr.mtime)}`) : null,
    ),
  );
}

function saveCard(g, s, playing) {
  const integ = s.engine === 'integre';
  const kind = { slot: integ ? `Emplacement ${s.slot}` : `Emplacement BizHawk ${s.slot}`, named: 'Sauvegarde nommée', auto: 'Automatique' }[s.kind];
  const runningEngine = S.running?.engine || null;
  const canLoad = playing && runningEngine === s.engine;
  const label = h('input', { class: 's-label', type: 'text', value: s.label, title: 'Clique pour renommer', onchange: run(async (e) => {
    await A.saves.rename(g.id, s.file, e.target.value.trim());
    toast('Renommée.', 'good');
  }) });
  return h('div', { class: `card save ${g.system}` },
    h('div', { class: 'thumb', style: s.thumb ? `background-image:url("${s.thumb}")` : '' }, s.thumb ? '' : 'pas d\'aperçu'),
    h('div', { class: 's-body' },
      label,
      h('div', { class: 'tiny muted' }, h('span', { class: `pill ${integ ? 'good' : ''}`, title: integ ? 'Faite avec l\'émulateur intégré' : 'Faite avec BizHawk : se charge dans BizHawk' }, integ ? 'Intégré' : 'BizHawk'), ` ${kind} · ${fmtDate(s.mtime)}`),
      h('div', { class: 's-actions' },
        h('button', { class: 'primary', disabled: !canLoad, title: canLoad ? '' : playing ? (integ ? 'Se charge dans l\'émulateur intégré' : 'Se charge dans BizHawk seulement (réglage « Moteur »)') : 'Lance le jeu pour charger une sauvegarde d\'état', onclick: run(async () => {
          const r = await A.saves.load(s.file);
          if (!integ) toast(r.ok ? 'Sauvegarde chargée.' : r.detail || 'Échec du chargement.', r.ok ? 'good' : 'warn');
        }) }, 'Charger'),
        h('button', { class: 'ghost danger', title: 'Supprimer (mise dans la corbeille de l\'appli)', onclick: run(async () => {
          const c = await confirmDialog('Supprimer cette sauvegarde ?', [h('p', {}, s.label), h('p', { class: 'tiny muted' }, 'Elle est mise de côté dans le dossier « corbeille » des données de l\'appli.')], [['yes', 'Supprimer'], ['cancel', 'Annuler']]);
          if (c !== 'yes') return;
          await A.saves.remove(s.file);
          render();
        }) }, '🗑'),
      ),
    ),
  );
}

/** Une sauvegarde en jeu glissée dans l'appli : dans quel jeu l'importer ? */
async function saveDropped(file) {
  const games = S.games;
  if (!games.length) return toast('Ajoute d\'abord ton jeu (.nds), puis glisse sa sauvegarde.', 'warn');
  let g = games.length === 1 ? games[0] : null;
  if (!g) {
    const choice = await confirmDialog('Importer cette sauvegarde dans quel jeu ?', [
      h('p', { class: 'tiny muted' }, 'C\'est une sauvegarde en jeu (celle du menu du jeu). Elle remplacera celle du jeu choisi, qui est copiée avant.'),
    ], [...games.slice(0, 6).map((x) => [x.id, x.name + (x.langLabel ? ` (${x.langLabel})` : '')]), ['cancel', 'Annuler']]);
    g = games.find((x) => x.id === choice);
  }
  if (g) await importFlow(g, file);
}

/** Une sauvegarde d'état glissée (même renommée en .nds) : expliquer quoi faire. */
async function stateDropped(text) {
  await confirmDialog('Ce fichier est une sauvegarde d\'état', [
    h('p', {}, text),
    h('p', { class: 'tiny muted' }, 'Sauvegarde en jeu = celle que tu fais dans le menu du jeu (fichier .SaveRAM de BizHawk) : elle passe d\'un émulateur à l\'autre. Sauvegarde d\'état = une photo de la console à un instant (QuickSave, .State) : elle reste dans son émulateur.'),
  ], [['ok', 'Compris']]);
}

async function importFlow(g, file) {
  const c = await A.saves.checkImport(g.id, file);
  if (!c) return;
  if (!c.ok) {
    toast(c.error, 'bad');
    return;
  }
  if (c.needsLaunch) {
    toast('Lance le jeu une fois avec l\'appli, ferme BizHawk, puis importe : il faut connaître le nom que BizHawk donne au jeu.', 'warn');
    return;
  }
  const choice = await confirmDialog('Importer cette sauvegarde ?', [
    h('p', {}, `Taille : ${Math.round(c.size / 1024)} Ko.`),
    ...c.notes.map((n) => h('p', { class: 'tiny muted' }, n)),
    c.warn ? h('p', { style: 'color:var(--warn)' }, `⚠️ ${c.warn}`) : null,
    h('p', { class: 'tiny muted' }, 'La sauvegarde actuelle est copiée dans le dossier « backups » avant d\'être remplacée.'),
  ], [['yes', 'Importer'], ['cancel', 'Annuler']]);
  if (choice !== 'yes') return;
  const r = await A.saves.import(g.id, c.file);
  toast(`Sauvegarde importée dans « Sauvegarde en jeu » de ${g.name}. Lance le jeu et choisis « Continuer » dans son menu.${r.backup ? ' L\'ancienne est gardée en copie.' : ''}`, 'good');
  savesGame = g.id;
  go('saves');
  render();
}

// ---- Archipelago ------------------------------------------------------------------------------------------------

// ---- rejoindre une partie -----------------------------------------------------------------------------------------

const joinForm = { gameId: '', patch: '', info: null, checking: false };

function joinCard() {
  const st = S.settings;
  const dsGames = S.games.filter((g) => g.system === 'nds');
  if (!joinForm.gameId && !joinForm.patch) {
    const ap = dsGames.find((g) => g.apSlot) || dsGames.find((g) => g.gen === 5 && ['IRBO', 'IRAO'].includes(g.code));
    joinForm.gameId = ap?.id || dsGames[0]?.id || '';
  }
  const server = h('input', { type: 'text', value: st.apServer || 'archipelago.gg:62266', placeholder: 'archipelago.gg:62266', style: 'width:100%' });
  const name = h('input', { type: 'text', value: st.apName || '', placeholder: 'ton nom de joueur', style: 'width:100%' });
  const pass = h('input', { type: 'password', value: st.apPassword || '', placeholder: 'vide s\'il n\'y en a pas', style: 'width:100%' });
  const infoBox = h('div', { class: 'tiny' });
  const slotHint = h('div', { class: 'tiny muted' });
  const showInfo = () => {
    const i = joinForm.info;
    clear(infoBox);
    if (joinForm.checking) return infoBox.append(h('span', { class: 'muted' }, 'Je contacte le serveur…'));
    if (!i) return;
    if (!i.ok) return infoBox.append(h('span', { style: 'color:var(--bad)' }, `✗ ${i.error}`));
    const bw = i.games.some((x) => /pok[eé]mon.*(black|white|noir|blanc)/i.test(x));
    infoBox.append(h('span', { style: 'color:var(--good)' }, `✓ Le serveur répond (Archipelago ${i.version}).`), ' ',
      h('span', { class: 'muted' }, `${i.password ? 'Mot de passe demandé.' : 'Pas de mot de passe.'} Jeux de la partie : ${i.games.filter((x) => x !== 'Archipelago').join(', ') || '?'}.`),
      bw ? null : h('div', { style: 'color:var(--warn)' }, 'Je ne vois pas Pokémon Noir/Blanc dans cette partie : vérifie l\'adresse.'));
  };
  const showSlot = async () => {
    clear(slotHint);
    if (joinForm.patch) return slotHint.append(`Fichier : ${joinForm.patch.split(/[\\/]/).pop()} – le client crée la ROM et l'appli l'ouvre.`);
    if (!joinForm.gameId) return;
    const slot = await A.ap.slotName(joinForm.gameId).catch(() => '');
    if (slot) {
      slotHint.append(`ROM patchée pour le joueur « ${slot} ».`);
      if (!name.value) name.value = slot;
    } else slotHint.append(h('span', { style: 'color:var(--warn)' }, 'Cette ROM n\'est pas patchée par Archipelago : choisis plutôt ton fichier .apblack.'));
  };
  const gameSel = h('select', { style: 'width:100%', onchange: (e) => {
    if (e.target.value === '__patch') {
      run(async () => {
        const f = await A.ap.pickPatch();
        if (f) {
          joinForm.patch = f;
          joinForm.gameId = '';
        }
        render();
      })();
      return;
    }
    joinForm.gameId = e.target.value;
    joinForm.patch = '';
    showSlot();
  } },
  ...dsGames.map((g) => h('option', { value: g.id, selected: !joinForm.patch && g.id === joinForm.gameId }, g.name + (g.langLabel ? ` (${g.langLabel})` : ''))),
  joinForm.patch ? h('option', { value: '', selected: true }, `📄 ${joinForm.patch.split(/[\\/]/).pop()}`) : null,
  h('option', { value: '__patch' }, '📄 Mon fichier .apblack / .apwhite…'));
  showInfo();
  showSlot();
  const check = run(async () => {
    joinForm.checking = true;
    showInfo();
    try {
      joinForm.info = await A.ap.serverInfo(server.value.trim());
    } finally {
      joinForm.checking = false;
      showInfo();
    }
  });
  return h('div', { class: 'card stack join' },
    h('div', { class: 'row' }, h('h3', { class: 'grow' }, '🌐 Rejoindre une partie'), S.running?.ap ? h('span', { class: `pill ${S.running.apStatus?.connected ? 'good' : 'warn'}` }, S.running.apStatus?.connected ? 'Client connecté au jeu' : 'Jeu prêt, en attente du client') : null),
    h('div', { class: 'join-grid' },
      h('label', { class: 'field' }, h('span', {}, 'Serveur (adresse:port)'), server),
      h('label', { class: 'field' }, h('span', {}, 'Nom de joueur'), name),
      h('label', { class: 'field' }, h('span', {}, 'Mot de passe'), pass),
      h('label', { class: 'field' }, h('span', {}, 'Jeu'), gameSel),
    ),
    slotHint,
    h('div', { class: 'row' },
      h('button', { onclick: check }, '📡 Tester le serveur'),
      h('button', { class: 'primary', onclick: run(async () => {
        const r = await A.ap.join({ server: server.value.trim(), name: name.value.trim(), password: pass.value, gameId: joinForm.gameId, patch: joinForm.patch });
        toast(r.via === 'patch' ? `Le client d'Archipelago crée ta ROM et se connecte à ${r.address}…` : `Jeu lancé, le client d'Archipelago se connecte à ${r.address}…`, 'good');
        for (const w of r.warnings || []) toast(w, 'warn');
        refresh();
      }) }, '▶ Rejoindre'),
      infoBox,
    ),
    h('p', { class: 'tiny faint' }, 'L\'appli ouvre le client BizHawk d\'Archipelago déjà réglé sur ce serveur et ce mot de passe : il se connecte au jeu tout seul. Le nom de joueur est celui inscrit dans la ROM patchée. « Tester » ne fait que demander au serveur s\'il répond, sans rejoindre la partie.'),
  );
}

function apPage() {
  const a = S.archipelago;
  const ok = (b, yes, no, extra = null) => h('div', { class: 'check' }, h('span', { class: 'ic' }, b ? '✅' : '⚠️'), h('div', { class: 'grow' }, h('div', {}, b ? yes : no), extra));
  return [
    h('div', { class: 'page-head' },
      h('h2', {}, 'Archipelago'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.settings.apMode, onchange: run(async (e) => {
        S = await A.setSettings({ apMode: e.target.checked });
        render();
      }) }), 'Mode Archipelago'),
    ),
    joinCard(),
    h('div', { class: 'card checks' },
      ok(!!a.dir, `Archipelago trouvé : ${a.dir}`, 'Archipelago introuvable.', a.dir ? null : h('button', { onclick: run(async () => {
        S = await A.ap.pick();
        render();
      }) }, 'Indiquer son dossier')),
      S.settings.engine === 'bizhawk'
        ? ok(!!a.connector, 'Connecteur BizHawk d\'Archipelago présent.', 'Connecteur BizHawk introuvable (data\\lua\\connector_bizhawk_generic.lua).')
        : ok(true, 'Émulateur intégré : le client BizHawk d\'Archipelago s\'y connecte comme à BizHawk (port 43055), rien à installer.', ''),
      ok(a.worlds.length > 0, `Monde Pokémon Noir/Blanc installé : ${a.worlds.join(', ')}`, 'Monde Pokémon Noir/Blanc non trouvé dans custom_worlds (installe le .apworld de la communauté).',
        a.worlds.length ? null : h('button', { class: 'ghost', onclick: () => A.openUrl('https://github.com/BlastSlimey/PokemonBWAP') }, 'Page du monde Noir/Blanc ↗')),
      S.settings.engine === 'bizhawk' ? ok(S.bizhawk.verdict?.ok === true, `BizHawk ${S.bizhawk.version} : la bonne version.`, S.bizhawk.verdict?.text || 'BizHawk n\'est pas choisi.') : null,
      ok(a.usesApp, 'Archipelago lance les jeux à travers l\'appli.', 'Archipelago lance encore BizHawk directement (sans le panneau en direct ni les sauvegardes de l\'appli).',
        h('div', { class: 'row', style: 'margin-top:6px' },
          h('button', { class: a.usesApp ? '' : 'primary', disabled: !a.dir, onclick: run(async () => {
            const c = await confirmDialog('Régler Archipelago ?', [
              h('p', {}, 'L\'appli modifie host.yaml d\'Archipelago (une copie est gardée) :'),
              h('p', { class: 'tiny' }, h('span', { class: 'mono' }, `rom_start: "${a.appExe}" --ap-rom`)),
              h('p', { class: 'tiny muted' }, 'Ferme Archipelago avant : il réécrit host.yaml en quittant.'),
            ], [['yes', 'Régler'], ['cancel', 'Annuler']]);
            if (c !== 'yes') return;
            S = await A.ap.setRomStart();
            toast('Archipelago passera par l\'appli.', 'good');
            render();
          }) }, a.usesApp ? 'Régler à nouveau' : 'Régler Archipelago pour passer par l\'appli'),
        )),
    ),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Jouer à Pokémon Noir en multiworld'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Il faut la ', h('b', {}, 'ROM anglaise'), ' (USA / Europe, code IRBO) : les patchs d\'Archipelago sont faits pour elle.'),
        h('li', {}, 'Dans le ', h('b', {}, 'lanceur d\'Archipelago'), ', ouvre ton fichier ', h('code', {}, '.apblack'), '. Il crée la ROM patchée et ouvre le client BizHawk.'),
        h('li', {}, 'Si Archipelago est réglé pour passer par l\'appli, le jeu s\'ouvre ici tout seul, avec le panneau en direct. Sinon : ajoute la ROM patchée à la bibliothèque, active le ', h('b', {}, 'mode Archipelago'), ' et clique sur Jouer.'),
        h('li', {}, 'Avec l\'émulateur intégré, la barre du jeu affiche « Archipelago connecté » dès que le client BizHawk d\'Archipelago l\'a trouvé.'),
        h('li', {}, 'Le plus simple : la carte « Rejoindre une partie » en haut de cette page. Sinon, dans le client BizHawk d\'Archipelago, connecte-toi au serveur (', h('code', {}, '/connect adresse:port'), ').'),
      ),
      h('div', { class: 'row' },
        h('button', { disabled: !a.client, onclick: run(() => A.ap.openClient()) }, 'Ouvrir le client d\'Archipelago'),
        h('button', { class: 'ghost', onclick: () => A.openUrl('https://archipelago.gg/') }, 'archipelago.gg ↗'),
      ),
    ),
  ];
}

// ---- réglages ---------------------------------------------------------------------------------------------------

function settings() {
  const b = S.bizhawk;
  const verdict = b.verdict;
  const set = (k, conv = (x) => x) => run(async (e) => {
    const v = e.target.type === 'checkbox' ? e.target.checked : conv(e.target.value);
    S = await A.setSettings({ [k]: v });
  });
  const prog = h('div', { class: `stack ${installing ? '' : 'hidden'}` }, h('div', { class: 'progress' }, h('div', { style: `width:${Math.round((installing?.p || 0) * 100)}%` })), h('div', { class: 'tiny muted' }, installing?.text || ''));
  prog.id = 'install-progress';
  const engine = S.settings.engine === 'bizhawk' ? 'bizhawk' : 'integre';
  return [
    h('h2', {}, 'Réglages'),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Moteur des jeux DS'),
      h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'engine', checked: engine === 'integre', onchange: run(async () => {
        S = await A.setSettings({ engine: 'integre' });
        render();
      }) }), h('span', {}, h('b', {}, 'Émulateur intégré'), ' (recommandé) : le jeu dans la fenêtre de l\'appli, vitesse ×1 à ×4, Archipelago s\'y connecte comme à BizHawk. Tes sauvegardes en jeu de BizHawk sont reprises.')),
      h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'engine', checked: engine === 'bizhawk', onchange: run(async () => {
        S = await A.setSettings({ engine: 'bizhawk' });
        render();
      }) }), h('span', {}, h('b', {}, 'BizHawk à côté'), ' : l\'appli lance ton BizHawk (utile pour tes anciennes sauvegardes d\'état BizHawk, qui ne se chargent que dans BizHawk).')),
      engine === 'integre' ? h('label', { class: 'field' }, h('span', {}, 'Volume de l\'émulateur intégré'), h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: S.settings.volume ?? 0.6, onchange: set('volume', Number) })) : null,
      h('p', { class: 'tiny muted' }, 'Les jeux Game Boy et GBA passent toujours par BizHawk.'),
    ),
    engine === 'integre' ? keysCard() : null,
    updateCard(),
    h('div', { class: 'card stack' },
      h('h3', {}, 'BizHawk'),
      b.path
        ? h('div', { class: 'stack' },
          h('div', { class: 'row' }, h('span', { class: `pill ${verdict?.ok === true ? 'good' : verdict?.ok === false ? 'bad' : 'warn'}` }, b.version ? `Version ${b.version}` : 'Version ?'), h('span', { class: 'tiny' }, verdict?.text || '')),
          h('span', { class: 'mono' }, b.path))
        : h('p', { class: 'muted' }, 'Aucun BizHawk choisi. L\'appli peut l\'installer pour toi (environ 100 Mo).'),
      h('div', { class: 'row' },
        h('button', { class: b.path && verdict?.ok ? '' : 'primary', disabled: !!installing, onclick: run(async () => {
          installing = { p: 0, text: 'Démarrage…' };
          render();
          try {
            S = await A.bizhawk.install();
            toast(`BizHawk ${b.wanted} est installé.`, 'good');
          } finally {
            installing = null;
            render();
          }
        }) }, `⬇ Installer BizHawk ${b.wanted}`),
        h('button', { onclick: run(async () => {
          const list = await A.bizhawk.find();
          if (!list.length) toast('Aucun BizHawk trouvé dans les dossiers habituels.', 'warn');
          else {
            const c = await confirmDialog('BizHawk trouvés', list.map((x) => h('p', { class: 'tiny' }, h('b', {}, x.version || '?'), ' ', h('span', { class: 'mono' }, x.path))), [...list.slice(0, 3).map((x, i) => [String(i), `Utiliser ${x.version || 'celui-ci'}${list.length > 1 ? ` (${i + 1})` : ''}`]), ['cancel', 'Fermer']]);
            if (c && c !== 'cancel') S = await A.bizhawk.use(list[Number(c)].path);
          }
          refresh();
        }) }, '🔎 Chercher'),
        h('button', { onclick: run(async () => {
          S = await A.bizhawk.pick();
          render();
        }) }, 'Choisir EmuHawk.exe…'),
        h('button', { class: 'ghost', onclick: () => A.openUrl(b.prereqs) }, 'Prérequis de BizHawk ↗'),
      ),
      prog,
      h('p', { class: 'tiny muted' }, 'Tu as déjà BizHawk ? Choisis-le : ses sauvegardes restent où elles sont, et l\'appli les retrouve. Si BizHawk ne démarre pas, installe ses prérequis (lien ci-dessus).'),
    ),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Pendant le jeu'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.settings.live, onchange: set('live') }), 'Panneau en direct (lieu, combat, équipe)'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.settings.panelOnTop, onchange: set('panelOnTop') }), 'Panneau toujours au premier plan'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.settings.typesOnTop, onchange: set('typesOnTop') }), 'Table des types toujours au premier plan'),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, h('span', {}, 'Sauvegarde automatique (minutes, 0 = jamais)'), h('input', { type: 'number', min: 0, max: 120, value: S.settings.autosaveMin, onchange: set('autosaveMin', Number) })),
        h('label', { class: 'field' }, h('span', {}, 'Emplacement de la sauvegarde rapide (1 à 10)'), h('input', { type: 'number', min: 1, max: 10, value: S.settings.quickSlot, onchange: set('quickSlot', (v) => Math.min(10, Math.max(1, Number(v) || 1))) })),
        h('label', { class: 'field' }, h('span', {}, 'Lecture de la mémoire (toutes les N images)'), h('input', { type: 'number', min: 5, max: 120, value: S.settings.liveInterval, onchange: set('liveInterval', (v) => Math.min(120, Math.max(5, Number(v) || 20))) })),
      ),
      h('p', { class: 'tiny muted' }, 'Ces réglages servent au prochain lancement. Si BizHawk ralentit, augmente le nombre d\'images entre deux lectures (BizHawk seulement).'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked: S.settings.startApClient, onchange: set('startApClient') }), 'En mode Archipelago, ouvrir aussi le client BizHawk d\'Archipelago'),
    ),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Diagnostic'),
      h('p', { class: 'tiny muted' }, 'Si le panneau en direct n\'affiche rien ou se trompe, crée un diagnostic pendant que le jeu tourne et envoie le fichier. Il ne contient ni ta ROM ni ta sauvegarde.'),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', id: 'diag-ram' }), 'Joindre la mémoire du jeu à cet instant (4 Mo, utile pour corriger la lecture)'),
      h('div', { class: 'row' },
        h('button', { onclick: run(async () => {
          const r = await A.saveDiagnostics(document.getElementById('diag-ram').checked);
          if (r) toast(`Diagnostic enregistré${r.ram ? ' avec la mémoire' : ''}.`, 'good');
        }) }, '🩺 Créer un diagnostic'),
        h('button', { class: 'ghost', onclick: () => A.openData() }, 'Ouvrir le dossier de données'),
      ),
    ),
    h('p', { class: 'tiny faint' }, `Aileron ${S.version} · licence GPL-3.0 · lecture de la mémoire et données tirées de Souldew (GPL-3.0).`),
  ];
}

// les touches de l'émulateur intégré : clic sur une touche, puis appui sur la nouvelle
let keyWaiting = null;
// ---- mises à jour -----------------------------------------------------------------------------------------------
const upd = { status: null, msg: '', busy: false, progress: 0 };

async function installUpdate(o, label) {
  const ok = await confirmDialog(`Installer ${label} ?`, [
    h('p', {}, 'Aileron va se fermer, se mettre à jour puis se rouvrir tout seul (quelques secondes à une minute).'),
    h('p', { class: 'tiny muted' }, 'Tes sauvegardes, ta bibliothèque et tes réglages ne sont pas dans le dossier de l\'appli : ils restent tels quels.'),
  ], [['yes', 'Mettre à jour'], ['cancel', 'Annuler']]);
  if (ok !== 'yes') return;
  upd.busy = true;
  upd.msg = o.online ? 'Téléchargement…' : 'Préparation…';
  render();
  try {
    await A.update.install(o);
    upd.msg = 'Aileron se ferme pour se mettre à jour…';
  } catch (e) {
    upd.busy = false;
    upd.msg = '';
    toast(e.message, 'bad');
  }
  render();
}

function updateCard() {
  if (!upd.status) A.update.status().then((st) => { upd.status = st; render(); }).catch(() => {});
  const st = upd.status || {};
  const av = st.available;
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' },
      h('h3', { class: 'grow' }, 'Mises à jour'),
      h('span', { class: 'pill' }, `Version ${st.current || '…'}`),
    ),
    av ? h('div', { class: 'row' },
      h('span', { class: 'grow' }, h('b', {}, `Nouvelle version ${av.version} disponible.`)),
      h('button', { class: 'primary', disabled: upd.busy || !st.canApply, onclick: run(() => installUpdate({ online: true }, `la version ${av.version}`)) }, '⬇ Mettre à jour'),
    ) : null,
    upd.busy ? h('p', {}, upd.msg + (upd.progress ? ` ${Math.round(upd.progress * 100)} %` : '')) : upd.msg ? h('p', { class: 'tiny muted' }, upd.msg) : null,
    h('div', { class: 'row' },
      st.repo ? h('button', { disabled: upd.busy, onclick: run(async () => {
        upd.msg = 'Recherche…';
        render();
        const r = await A.update.check().catch((e) => ({ error: e.message }));
        if (r.error) upd.msg = r.error;
        else upd.msg = r.available ? '' : `Tu as déjà la dernière version (${r.current}).`;
        upd.status = await A.update.status();
        render();
      }) }, '🔎 Chercher une mise à jour') : null,
      h('button', { disabled: upd.busy, onclick: run(async () => {
        const r = await A.update.pickZip();
        if (!r) return;
        if (r.error) return toast(r.error, 'bad');
        if (r.newer < 0 && (await confirmDialog('Version plus ancienne', [h('p', {}, `Ce zip contient la version ${r.version}, plus ancienne que la tienne (${r.current}). L'installer quand même ?`)], [['yes', 'Installer quand même'], ['cancel', 'Annuler']])) !== 'yes') return;
        await installUpdate({ file: r.file }, `la version ${r.version}`);
      }) }, '📦 Installer depuis un zip…'),
    ),
    st.repo ? h('label', { class: 'row tiny' }, h('input', { type: 'checkbox', checked: S.settings.autoUpdateCheck !== false, onchange: run(async (e) => {
      S = await A.setSettings({ autoUpdateCheck: e.target.checked });
    }) }), ' Chercher les nouvelles versions au démarrage (une fois par jour)') : null,
    h('p', { class: 'tiny muted' }, st.canApply === false
      ? 'L\'installation en un clic marche dans la version Windows (dossier décompressé).'
      : 'Tu as téléchargé un zip Aileron-x.y.z-windows-x64.zip ? « Installer depuis un zip » le met en place sans le décompresser toi-même. Tes sauvegardes et réglages restent.'),
  );
}

A.on('update:progress', (p) => {
  if (Math.round(p * 100) === Math.round(upd.progress * 100)) return;
  upd.progress = p;
  if (document.querySelector('.nav.on')?.dataset.page === 'settings') render();
});
A.on('update:available', (av) => {
  upd.status = { ...(upd.status || {}), available: av };
  toast(`Nouvelle version d'Aileron : ${av.version}. Réglages → Mises à jour pour l'installer.`, 'good');
});

function keysCard() {
  const saved = S.settings.keys || {};
  const keys = keysFrom(saved);
  const save = run(async (next) => {
    S = await A.setSettings({ keys: next });
    render();
  });
  const grid = h('div', { class: 'keys-grid' }, ...keys.map((k) => h('div', { class: 'key-row' },
    h('span', { class: 'kname' }, k.name),
    h('button', { class: keyWaiting === k.i ? 'primary' : '', onclick: () => {
      keyWaiting = k.i;
      render();
      const onKey = (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.removeEventListener('keydown', onKey, true);
        keyWaiting = null;
        if (e.key === 'Escape') return render();
        if (RESERVED[e.keyCode]) {
          toast(`${RESERVED[e.keyCode]} sert déjà à l'appli (vitesse, sauvegardes, pause, plein écran, son).`, 'warn');
          return render();
        }
        const next = { ...saved };
        // (une touche ne sert qu'à un bouton : elle est retirée de l'ancien)
        for (const o of keys) if (o.i !== k.i && o.code === e.keyCode) next[o.i] = { code: 0, label: '' };
        next[k.i] = { code: e.keyCode, label: keyLabel(e) };
        for (const [i, v] of Object.entries(next)) if (!v.code) delete next[i];
        save(next);
      };
      window.addEventListener('keydown', onKey, true);
    } }, keyWaiting === k.i ? 'Appuie sur une touche…' : h('kbd', {}, k.label)),
  )));
  return h('div', { class: 'card stack' },
    h('div', { class: 'row' }, h('h3', { class: 'grow' }, 'Touches de la DS'), h('button', { class: 'ghost', onclick: () => save({}) }, 'Touches par défaut')),
    grid,
    h('p', { class: 'tiny muted' }, 'Clique sur une touche puis appuie sur la nouvelle (Échap pour annuler). Une manette branchée marche directement. Servent au prochain lancement du jeu.'),
  );
}

// ---- aide -------------------------------------------------------------------------------------------------------

function help() {
  return [
    h('h2', {}, 'Aide'),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Démarrer'),
      h('ol', { class: 'steps' },
        h('li', {}, 'Dans ', h('b', {}, 'Bibliothèque'), ', ajoute ta ROM (glisser-déposer marche aussi).'),
        h('li', {}, 'Clique sur ', h('b', {}, 'Jouer'), '. Un jeu DS s\'ouvre dans la fenêtre de l\'appli, avec le ', h('b', {}, 'panneau en direct'), ' à droite : lieu, combat, chances de capture, équipe.'),
        h('li', {}, 'Touches : X = A, C = B, S = X, D = Y, Q = L, E = R, Entrée = Start, V = Select, les flèches pour la croix. L\'écran du bas se touche à la souris.'),
        h('li', {}, h('b', {}, 'Vitesse'), ' : les boutons ×1 à ×4 en haut, ou Tab. « réel ×… » montre ce que ton PC atteint vraiment.'),
        h('li', {}, 'Tu préfères BizHawk ? Choisis « BizHawk à côté » dans les ', h('b', {}, 'Réglages'), ' (installe-le ou indique le tien).'),
      ),
    ),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Sauvegardes'),
      h('ul', { class: 'steps' },
        h('li', {}, h('b', {}, 'Sauvegarde rapide'), ' : le bouton 💾 ou F5 dans la fenêtre du jeu, chargement : 📂 ou F8. Avec BizHawk : Maj+F1 et F1.'),
        h('li', {}, h('b', {}, 'Sauvegarde en jeu'), ' (celle du menu du jeu) : au premier lancement dans l\'émulateur intégré, l\'appli reprend celle de BizHawk. Les boutons « Reprendre celle de BizHawk » et « Copier vers BizHawk » passent la partie de l\'un à l\'autre.'),
        h('li', {}, 'Les sauvegardes d\'état de BizHawk ne se chargent que dans BizHawk (et celles de l\'émulateur intégré seulement dans l\'appli) : chaque émulateur a son format.'),
        h('li', {}, h('b', {}, 'Sauvegarde automatique'), ' toutes les 10 minutes (réglable), les trois dernières sont gardées.'),
        h('li', {}, h('b', {}, 'Importer'), ' : une sauvegarde en jeu .sav, .srm ou .dsv d\'un autre émulateur. L\'ancienne est copiée avant.'),
      ),
    ),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Versions de Pokémon Noir'),
      h('p', { class: 'muted' }, 'L\'anglaise (USA / Europe, la même ROM) est entièrement prise en charge. Les versions française, allemande, espagnole et italienne se jouent normalement ; leur panneau en direct devrait marcher mais n\'a pas encore été vérifié en jeu, et Archipelago demande la version anglaise.'),
    ),
    h('div', { class: 'card stack' },
      h('h3', {}, 'Crédits'),
      h('p', { class: 'muted tiny' }, 'La lecture de la mémoire des jeux Pokémon, le calcul des chances de capture, la table des types et les données (noms, types, capacités, issus de PokeAPI) viennent de Souldew (github.com/souldewapp/souldew), sous licence GPL-3.0. Aileron est lui aussi sous GPL-3.0. BizHawk (licence MIT) et Archipelago sont des projets séparés, non modifiés. Pokémon est une marque de Nintendo, Creatures et Game Freak ; l\'appli ne contient aucun jeu.'),
    ),
  ];
}

// ---- petites boîtes de dialogue ---------------------------------------------------------------------------------

async function promptText(title, placeholder = '') {
  const input = h('input', { type: 'text', placeholder, style: 'width:100%' });
  const r = await confirmDialog(title, [input], [['ok', 'OK'], ['cancel', 'Annuler']], () => input.focus());
  return r === 'ok' ? input.value.trim() : null;
}

// ---- évènements -------------------------------------------------------------------------------------------------

A.on('game:start', refresh);
A.on('game:exit', () => {
  toast(S?.running?.engine === 'integre' ? 'Le jeu est fermé.' : 'BizHawk est fermé.');
  refresh();
});
A.on('saves:changed', () => {
  if (page === 'saves') render();
});
A.on('toast', (t) => toast(t.text, t.kind));
A.on('live:update', (u) => {
  const was = S?.live?.status;
  if (S) S.live = u;
  if (was !== u.status && S?.running) {
    const dot = document.querySelector('.nowplaying .dot');
    if (dot) dot.className = `dot ${u.status === 'live' ? 'live' : 'warn'}`;
  }
});
A.on('bizhawk:progress', (p) => {
  installing = p;
  const el = document.getElementById('install-progress');
  if (el) {
    el.classList.remove('hidden');
    el.querySelector('.progress > div').style.width = `${Math.round(p.p * 100)}%`;
    el.querySelector('.tiny').textContent = p.text;
  }
});

refresh();
