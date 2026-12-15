// Le panneau en direct sur une mémoire de Pokémon Noir fabriquée : l'équipe est lue au bon endroit et nommée en
// français, et un jeu en français (lu par recherche en mémoire) trouve aussi l'équipe du dresseur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { LiveEngine, parseSnapshot, typeChartData } from '../src/live.mjs';
import { encryptPK4 } from '../vendor/souldew/shared/gen4save.mjs';

function pk5({ pid, species, level = 9, hp = 25, maxHp = 30, tid = 31337, sid = 4242, moves = [] }) {
  const mon = new Uint8Array(220);
  const dv = new DataView(mon.buffer);
  dv.setUint32(0, pid, true);
  dv.setUint16(0x08, species, true);
  dv.setUint16(0x0c, tid, true);
  dv.setUint16(0x0e, sid, true);
  moves.forEach((m, i) => dv.setUint16(0x28 + 2 * i, m, true));
  mon[0x8c] = level;
  dv.setUint16(0x8e, hp, true);
  dv.setUint16(0x90, maxHp, true);
  for (let i = 0x92; i < 0x9c; i += 2) dv.setUint16(i, 20 + i, true);
  return encryptPK4(mon);
}
const core = (mons) => Uint8Array.from([6, 0, 0, 0, mons.length, 0, 0, 0, ...mons.flatMap((x) => [...x])]);

// un snap.bin comme celui du script Lua : 4 Mo de mémoire principale à 0x02000000
function snap(writes, magic = 'AILF') {
  const ram = Buffer.alloc(0x400000);
  for (const [addr, bytes] of writes) Buffer.from(bytes).copy(ram, addr - 0x02000000);
  const head = Buffer.alloc(18);
  head.write(magic);
  head.writeUInt32LE(1234, 4);
  head.writeUInt16LE(1, 8);
  head.writeUInt32LE(0x02000000, 10);
  head.writeUInt32LE(ram.length, 14);
  return Buffer.concat([head, ram]);
}

async function engineFor(game) {
  const dataDir = mkdtempSync(join(os.tmpdir(), 'aileron-test-'));
  const e = new LiveEngine({ dataDir });
  await e.start({ path: join(dataDir, 'absente.nds'), ...game }, join(dataDir, 'session'));
  e.stop();
  return e;
}

test('snap.bin : les zones et leurs adresses', () => {
  const s = parseSnapshot(snap([[0x02000010, [1, 2, 3]]]));
  assert.equal(s.frame, 1234);
  assert.equal(s.regions[0].addr, 0x02000000);
  assert.deepEqual([...s.regions[0].b.subarray(0x10, 0x13)], [1, 2, 3]);
  assert.equal(parseSnapshot(Buffer.from('n importe quoi')), null);
});

test('Noir (anglais) : l\'équipe à son adresse, en français, avec types et PV', async () => {
  const e = await engineFor({ system: 'nds', code: 'IRBO', title: 'POKEMON B', gameId: 'pokemon-black', name: 'Pokémon Version Noire' });
  assert.equal(e.entry.id, 'black_us');
  e.compute(parseSnapshot(snap([[0x022349ac, core([pk5({ pid: 0x11112222, species: 498, level: 5, hp: 21, maxHp: 21, moves: [33, 39] }), pk5({ pid: 0x33334444, species: 506, level: 4, hp: 0, maxHp: 17 })])]])));
  const v = e.view;
  assert.equal(e.status, 'live');
  assert.deepEqual(v.team.map((m) => m.name), ['Gruikui', 'Ponchiot']);
  assert.deepEqual(v.team[0].types.map((t) => t.name), ['Feu']);
  assert.equal(v.team[0].hp, 21);
  assert.equal(v.team[1].fainted, true);
  assert.equal(v.battle, null, 'pas de combat');
});

test('Noir en français (IRBF) : reconnu, et l\'équipe du dresseur trouvée en mémoire', async () => {
  const e = await engineFor({ system: 'nds', code: 'IRBF', title: 'POKEMON B', gameId: 'pokemon-black-fr', name: 'Pokémon Version Noire' });
  assert.equal(e.entry.gen, 5);
  assert.equal(e.entry.scanOnly, true);
  const SAVE = 0x02234a00;
  e.compute(parseSnapshot(snap([
    [SAVE, core([pk5({ pid: 0x5eed0001, species: 495 })])],
    [SAVE + 0x600 + 0x14, [31337 & 0xff, 31337 >> 8, 4242 & 0xff, 4242 >> 8]],
  ])));
  assert.deepEqual(e.view.team.map((m) => m.name), ['Vipélierre']);
});

test('table des types de la Gén 5, en français, sans Fée', async () => {
  const d = await typeChartData(mkdtempSync(join(os.tmpdir(), 'aileron-test-')), 5);
  const i = (n) => d.types.findIndex((t) => t.name === n);
  assert.equal(d.types.length, 17);
  assert.equal(i('Fée'), -1);
  assert.equal(d.grid[i('Feu')][i('Plante')], 2);
  assert.equal(d.grid[i('Eau')][i('Feu')], 2);
  assert.equal(d.grid[i('Normal')][i('Spectre')], 0);
  assert.equal(d.grid[i('Spectre')][i('Acier')], 0.5, 'Gén 5 : l\'Acier résiste encore au Spectre');
});

test('après une copie complète, seules les pages lues sont demandées, et l\'équipe se lit sur une copie partielle', async () => {
  const sent = [];
  const e = await engineFor({ system: 'nds', code: 'IRBO', title: 'POKEMON B', gameId: 'pokemon-black', name: 'Noir' });
  e.send = (...a) => sent.push(a);
  const team = core([pk5({ pid: 0x11112222, species: 498, level: 5, hp: 21, maxHp: 21 })]);
  const full = parseSnapshot(snap([[0x022349ac, team]]));
  assert.equal(full.full, true);
  e.full = { ...full, at: Date.now() };
  e.compute(full);
  e.adjustRegions();
  const regions = sent.find(([c]) => c === 'regions');
  assert.ok(regions, 'les pages lues sont demandées');
  assert.match(regions[1], /22340/i, 'la page de l\'équipe en fait partie');
  // une copie partielle : la page de l'équipe seulement, avec 3 PV de moins
  const page = Buffer.alloc(0x1000);
  Buffer.from(core([pk5({ pid: 0x11112222, species: 498, level: 5, hp: 18, maxHp: 21 })])).copy(page, 0x9ac);
  const head = Buffer.alloc(18);
  head.write('AIL1');
  head.writeUInt16LE(1, 8);
  head.writeUInt32LE(0x02234000, 10);
  head.writeUInt32LE(page.length, 14);
  e.compute(parseSnapshot(Buffer.concat([head, page])));
  assert.equal(e.view.team[0].hp, 18);
});

test('émulateur intégré : la mémoire arrive par feed() (copie complète puis pages demandées)', async () => {
  const dataDir = mkdtempSync(join(os.tmpdir(), 'aileron-test-'));
  const sent = [];
  const e = new LiveEngine({ dataDir, send: (...a) => sent.push(a) });
  await e.start({ path: join(dataDir, 'absente.nds'), system: 'nds', code: 'IRBO', title: 'POKEMON B', gameId: 'pokemon-black', name: 'Noir' }, null);
  e.stop();
  const ram = new Uint8Array(0x400000);
  ram.set(core([pk5({ pid: 0x11112222, species: 498, level: 5, hp: 21, maxHp: 21 })]), 0x022349ac - 0x02000000);
  // comme la page du jeu : un Uint8Array par zone (pas de Buffer)
  e.feed({ frame: 10, full: true, regions: [{ addr: 0x02000000, b: ram }] });
  assert.equal(e.status, 'live');
  assert.deepEqual(e.view.team.map((m) => m.name), ['Gruikui']);
  const regions = sent.find(([c]) => c === 'regions');
  assert.ok(regions && /22340/i.test(regions[1]), 'la page de l\'équipe est demandée à la page du jeu');
  const page = ram.slice(0x234000, 0x235000);
  page.set(core([pk5({ pid: 0x11112222, species: 498, level: 5, hp: 7, maxHp: 21 })]), 0x9ac);
  e.feed({ frame: 11, full: false, regions: [{ addr: 0x02234000, b: page }] });
  assert.equal(e.view.team[0].hp, 7);
});
