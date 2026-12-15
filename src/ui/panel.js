// Panneau en direct : « Tu es ici », le combat (adversaire, chances de capture, capacités, faiblesses) et l'équipe.
import { h, clear, typeTag, multText, multClass, multLabel } from './dom.js';

const A = window.aileron;
const root = document.getElementById('panel');
const open = { foeChart: true, myChart: false };

const STATUS = {
  idle: ['', 'En attente d\'un jeu'],
  waiting: ['warn', 'En attente du jeu…'],
  searching: ['warn', 'Recherche de l\'équipe…'],
  live: ['live', 'en direct'],
  paused: ['warn', 'en pause'],
  unsupported: ['', 'Jeu non suivi'],
};

function hpBar(hp, max) {
  const f = max > 0 ? Math.max(0, Math.min(1, hp / max)) : 0;
  return h('div', { class: `hp ${f <= 0.2 ? 'low' : f <= 0.5 ? 'mid' : ''}` }, h('div', { style: `width:${Math.round(f * 100)}%` }));
}

function types(list) {
  return h('span', { class: 'row', style: 'gap:10px' }, ...(list || []).map((t) => typeTag(t)));
}

function chartBlock(title, c, key) {
  const rows = [['faible ×4', c.x4], ['faible ×2', c.x2], ['résiste ×½', c.half], ['résiste ×¼', c.quarter], ['immunisé', c.immune]].filter(([, l]) => l?.length);
  const body = h('div', { class: open[key] ? '' : 'hidden' }, ...rows.map(([k, l]) => h('div', { class: 'chart-row' }, h('span', { class: 'k' }, k), h('span', { class: 'ts' }, ...l.map((t) => typeTag(t))))));
  return h('div', { class: 'stack', style: 'gap:6px' },
    h('button', { class: 'ghost', style: 'justify-content:space-between;padding:4px 0', onclick: () => {
      open[key] = !open[key];
      body.classList.toggle('hidden', !open[key]);
    } }, h('h4', {}, title), open[key] ? '▴' : '▾'),
    body);
}

function battle(b) {
  const e = b.enemy;
  const card = h('div', { class: 'card stack' },
    h('div', { class: 'row' }, h('h4', { class: 'grow' }, 'Combat'), h('span', { class: 'pill' }, b.kind === 'wild' ? 'sauvage' : 'dresseur')),
    h('div', { class: 'foe' },
      h('div', { class: 'row' },
        h('span', { class: 'f-name' }, e.name),
        h('span', { class: 'mono muted' }, `N.${e.level}`),
        e.shiny ? h('span', { class: 'pill warn' }, '✦ chromatique') : null,
        e.status ? h('span', { class: 'pill warn' }, e.status.name) : null),
      types(e.types),
      hpBar(e.hp, e.maxHp),
      h('div', { class: 'tiny muted', style: 'text-align:right' }, e.maxHp ? `${e.hp} / ${e.maxHp} PV` : ''),
    ),
  );
  if (b.catchRow) {
    card.append(h('div', { class: 'stack', style: 'gap:6px' },
      h('h4', { title: `Une Ball, calculée comme le jeu : taux de capture ${e.catchRate}. Les captures critiques ne sont pas comptées${e.statusRead ? '' : ' ; le statut n\'est pas lu dans ce jeu'}.` }, 'Chance de capture'),
      h('div', { class: 'balls' }, ...b.catchRow.map((x) => h('div', {}, h('div', { class: 'b' }, x.name), h('div', { class: `p ${x.p >= 0.5 ? 'hi' : x.p < 0.1 ? 'lo' : ''}` }, x.text)))),
    ));
  }
  if (b.active && b.moves.length) {
    card.append(h('div', { class: 'stack', style: 'gap:6px' },
      h('h4', {}, `Capacités de ${b.active.nickname || b.active.name}`),
      h('div', { class: 'moves' }, ...b.moves.map((m) => h('div', { class: 'mv' },
        m.type ? typeTag({ ...m.type, name: m.name }) : h('span', {}, m.name),
        h('span', { class: `mult ${multClass(m.mult)}`, title: multLabel(m.mult) }, m.status ? 'statut' : `${multText(m.mult)} ${multLabel(m.mult)}`)))),
    ));
  }
  card.append(chartBlock(`${e.name} face aux types`, b.foeChart, 'foeChart'));
  if (b.myChart) card.append(chartBlock(`Ton ${b.active.nickname || b.active.name} face aux types`, b.myChart, 'myChart'));
  return card;
}

function team(list) {
  const slots = [...list];
  while (slots.length < 6) slots.push(null);
  return h('div', { class: 'card stack' },
    h('h4', {}, 'Équipe'),
    h('div', { class: 'team' }, ...slots.map((m) => (m
      ? h('div', { class: `mon ${m.fainted ? 'ko' : ''}` },
        h('div', { class: 'm-name', title: m.nickname ? `${m.nickname} (${m.name})` : m.name }, m.isEgg ? 'Œuf' : m.nickname || m.name, m.isEgg ? null : h('span', { class: 'm-lv' }, `N.${m.level}`), m.shiny ? '✦' : null),
        m.nickname ? h('div', { class: 'tiny faint', style: 'margin-top:-4px' }, m.name) : null,
        m.isEgg ? null : types(m.types),
        m.isEgg ? null : hpBar(m.hp, m.maxHp),
        m.isEgg ? null : h('div', { class: 'm-hp' }, m.fainted ? 'K.O.' : `${m.hp}/${m.maxHp}${m.status ? ` · ${m.status.name}` : ''}`))
      : h('div', { class: 'mon empty' })))),
  );
}

function render(u) {
  clear(root);
  const [dot, label] = STATUS[u?.status || 'idle'] || STATUS.idle;
  const v = u?.view;
  root.append(h('div', { class: 'p-head' },
    h('span', { class: `dot ${dot}` }),
    h('div', { class: 'grow' }, h('div', { class: 'p-game' }, v?.game || u?.entry || 'Panneau en direct'), h('div', { class: 'tiny muted' }, label + (u?.scanOnly ? ' · lecture par recherche (version non anglaise)' : ''))),
    h('button', { class: 'ghost', title: 'Table des types', onclick: () => A.openTypes() }, '📊'),
  ));
  if (!u || u.status === 'idle') {
    root.append(h('div', { class: 'empty-state' }, 'Lance un jeu depuis la bibliothèque.', h('br'), 'Le panneau se remplit tout seul.'));
    return;
  }
  if (u.status === 'unsupported') {
    root.append(h('div', { class: 'empty-state' }, 'Ce jeu n\'est pas suivi en direct.', h('br'), 'Les sauvegardes et la table des types marchent quand même.'));
    return;
  }
  if (v?.here) root.append(h('div', { class: 'sign' }, h('div', { class: 'k' }, '📍 Tu es ici'), h('div', { class: 'v' }, v.here)));
  if (v?.battle) root.append(battle(v.battle));
  if (v?.team?.length) root.append(team(v.team));
  else if (u.status !== 'live') {
    root.append(h('div', { class: 'empty-state' },
      u.status === 'waiting' ? 'Le jeu démarre… (avec BizHawk : garde la console Lua ouverte)' : 'L\'équipe apparaîtra dès que tu auras un Pokémon et que le jeu sera chargé.',
      u.rom === 'loading' ? h('div', { class: 'tiny faint', style: 'margin-top:8px' }, 'Lecture de la ROM pour les noms des lieux…') : null));
  }
}

A.on('live:update', render);
A.lastLive().then((u) => render(u));
