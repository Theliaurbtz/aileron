// Table des types : choisis 1 ou 2 types en défense (ou un type en attaque), ou lis la grille complète.
import { h, clear, typeTag, multText, multClass } from './dom.js';

const A = window.aileron;
const root = document.getElementById('types');
const GENS = [[5, 'Gén 2 à 5 (Noir/Blanc)'], [1, 'Gén 1'], [6, 'Gén 6 et plus (avec Fée)']];
let gen = 5;
let mode = 'def'; // 'def' | 'atk'
let picked = [];
let data = null;

async function load() {
  data = await A.typeChart(gen);
  picked = picked.filter((k) => data.types.some((t) => t.key === k));
  render();
}

const idx = (k) => data.types.findIndex((t) => t.key === k);
const mult = (a, d) => data.grid[idx(a)][idx(d)];

function result() {
  if (!picked.length) return h('p', { class: 'muted' }, mode === 'def' ? 'Choisis un ou deux types : tu verras ce qui est efficace contre ce Pokémon.' : 'Choisis un type d\'attaque : tu verras sur quoi il frappe fort.');
  const groups = new Map();
  for (const t of data.types) {
    const m = mode === 'def' ? picked.reduce((acc, d) => acc * mult(t.key, d), 1) : mult(picked[0], t.key);
    if (m === 1) continue;
    if (!groups.has(m)) groups.set(m, []);
    groups.get(m).push(t);
  }
  const order = [4, 2, 0.5, 0.25, 0];
  const label = mode === 'def'
    ? { 4: 'Très faible (×4)', 2: 'Faible (×2)', 0.5: 'Résiste (×½)', 0.25: 'Résiste beaucoup (×¼)', 0: 'Immunisé (×0)' }
    : { 2: 'Super efficace (×2) contre', 0.5: 'Pas très efficace (×½) contre', 0: 'Aucun effet (×0) sur' };
  const rows = order.filter((m) => groups.has(m)).map((m) => h('div', { class: 'chart-row', style: 'grid-template-columns:190px 1fr' },
    h('span', { class: `mult ${multClass(m)}`, style: 'justify-self:start' }, label[m] || multText(m)),
    h('span', { class: 'ts' }, ...groups.get(m).map((t) => typeTag(t, true)))));
  return h('div', { class: 'stack', style: 'gap:6px' }, ...rows, rows.length ? null : h('p', { class: 'muted' }, 'Rien de particulier : tout est ×1.'));
}

function grid() {
  const hl = mode === 'def' ? new Set(picked) : new Set();
  const hlAtk = mode === 'atk' ? new Set(picked) : new Set();
  return h('div', { style: 'overflow:auto' }, h('table', { class: 'tgrid' },
    h('tr', {}, h('th', { class: 'atk faint' }, 'Attaque ↓  Défense →'), ...data.types.map((t) => h('th', { class: `def ${hl.has(t.key) ? 'hl' : ''}` }, typeTag(t)))),
    ...data.types.map((a, i) => h('tr', {},
      h('th', { class: `atk ${hlAtk.has(a.key) ? 'hl' : ''}` }, typeTag(a)),
      ...data.types.map((d, j) => {
        const m = data.grid[i][j];
        const cls = m === 2 ? 'c2' : m === 0.5 ? 'ch' : m === 0 ? 'c0' : '';
        return h('td', { class: `${cls} ${hl.has(d.key) || hlAtk.has(a.key) ? 'hl' : ''}`, title: `${a.name} → ${d.name} : ${multText(m)}` }, m === 1 ? '' : m === 0.5 ? '½' : m === 0 ? '0' : '2');
      })))));
}

function render() {
  clear(root);
  root.append(
    h('div', { class: 'row' },
      h('h2', { class: 'grow' }, 'Table des types'),
      h('select', { onchange: (e) => {
        gen = Number(e.target.value);
        load();
      } }, ...GENS.map(([g, n]) => h('option', { value: g, selected: g === gen }, n))),
    ),
    h('div', { class: 'row' },
      h('button', { class: mode === 'def' ? 'primary' : '', onclick: () => {
        mode = 'def';
        picked = picked.slice(0, 2);
        render();
      } }, '🛡 En défense'),
      h('button', { class: mode === 'atk' ? 'primary' : '', onclick: () => {
        mode = 'atk';
        picked = picked.slice(0, 1);
        render();
      } }, '⚔ En attaque'),
      picked.length ? h('button', { class: 'ghost', onclick: () => {
        picked = [];
        render();
      } }, 'Effacer') : null,
    ),
    h('div', { class: 'tpick' }, ...data.types.map((t) => h('button', { class: `t-${t.key} ${picked.includes(t.key) ? 'on' : ''}`, onclick: () => {
      if (picked.includes(t.key)) picked = picked.filter((k) => k !== t.key);
      else picked = mode === 'def' ? [...picked, t.key].slice(-2) : [t.key];
      render();
    } }, t.name))),
    h('div', { class: 'card' }, result()),
    h('h4', {}, 'Grille complète'),
    grid(),
  );
}

load();
