// Sauvegardes (emplacements BizHawk existants, import d'un .dsv) et réglage d'Archipelago (host.yaml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { deflateRawSync } from 'node:zlib';
import { listStates, importSaveRam, checkSaveImport, safeName, zipEntry, saveRamPath } from '../src/saves.mjs';
import { readHost, setRomStart } from '../src/archipelago.mjs';

const tmp = () => mkdtempSync(join(os.tmpdir(), 'aileron-test-'));
const NAME = 'Pokemon - Black Version (USA, Europe) (NDSi Enhanced)';
const game = (over = {}) => ({ id: 'g1', system: 'nds', gen: 5, baseId: 'pokemon-black', bizName: NAME, romHash: 'H', ...over });

// un petit zip comme un état BizHawk (Framebuffer.bmp compressé)
function zip(name, data) {
  const c = deflateRawSync(data);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(c.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(8, 10);
  cen.writeUInt32LE(c.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(n.length, 28);
  cen.writeUInt32LE(0, 42);
  const cdOff = local.length + n.length + c.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cen.length + n.length, 12);
  end.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, n, c, cen, n, end]);
}

test('le nom de fichier que BizHawk donne au jeu', () => {
  assert.equal(safeName('Pokemon: Black/White "x".'), 'Pokemon - Black+White x');
});

test('les emplacements BizHawk existants sont retrouvés, avec leur miniature', () => {
  const biz = tmp();
  const data = tmp();
  mkdirSync(join(biz, 'NDS', 'State'), { recursive: true });
  writeFileSync(join(biz, 'NDS', 'State', `${NAME}.melonDS.QuickSave1.State`), zip('Framebuffer.bmp', Buffer.from('BMfake')));
  writeFileSync(join(biz, 'NDS', 'State', `${NAME}.melonDS.QuickSave0.State`), zip('Core.bin', Buffer.from('x')));
  writeFileSync(join(biz, 'NDS', 'State', 'Autre jeu.melonDS.QuickSave1.State'), 'x');
  const l = listStates(game(), biz, data);
  assert.deepEqual(l.map((s) => s.slot).sort(), [1, 10]);
  const s1 = l.find((s) => s.slot === 1);
  assert.match(s1.thumb, /^data:image\/bmp;base64,/);
  assert.equal(Buffer.from(s1.thumb.split(',')[1], 'base64').toString(), 'BMfake');
  assert.equal(zipEntry(readFileSync(s1.file), (n) => n === 'nope'), null);
});

test('import d\'un .dsv de DeSmuME : bloc de fin retiré, ancienne sauvegarde copiée', () => {
  const biz = tmp();
  const data = tmp();
  const target = saveRamPath(game(), biz);
  mkdirSync(join(biz, 'NDS', 'SaveRAM'), { recursive: true });
  writeFileSync(target, Buffer.alloc(512 * 1024, 7));
  const body = Buffer.alloc(512 * 1024, 0);
  body[100] = 42;
  // le bloc de fin de DeSmuME : texte, 6 mots (taille, taille remplie, type, adresses, taille de puce, version), cookie
  const nums = Buffer.alloc(24);
  [512 * 1024, 512 * 1024, 0, 3, 512 * 1024, 0].forEach((v, i) => nums.writeUInt32LE(v, i * 4));
  const footer = Buffer.concat([Buffer.from('|<--Snip above here to create a raw sav by excluding this DeSmuME savedata footer:'), nums, Buffer.from('|-DESMUME SAVE-|')]);
  const src = join(data, 'old.dsv');
  writeFileSync(src, Buffer.concat([body, footer]));
  const c = checkSaveImport(game(), biz, src);
  assert.equal(c.ok, true, c.error);
  const r = importSaveRam(game(), biz, data, src);
  assert.ok(r.backup && existsSync(r.backup));
  const now = readFileSync(target);
  assert.equal(now.length, 512 * 1024);
  assert.equal(now[100], 42);
  assert.equal(readFileSync(r.backup)[0], 7);
});

test('un fichier qui n\'est pas une sauvegarde DS est refusé', () => {
  const data = tmp();
  const src = join(data, 'x.sav');
  writeFileSync(src, Buffer.alloc(100, 1));
  assert.equal(checkSaveImport(game(), tmp(), src).ok, false);
});

test('host.yaml : rom_start passe par l\'appli, le reste du fichier est gardé', () => {
  const dir = tmp();
  const yaml = 'general_options:\n  output_path: "output"\nbizhawkclient_options:\n  # Le chemin d\'EmuHawk\n  emuhawk_path: "C:\\\\BizHawk\\\\EmuHawk.exe"\n  rom_start: true\npokemon_rb_options:\n  rom_file: "x.gb"\n';
  writeFileSync(join(dir, 'host.yaml'), yaml);
  const r = setRomStart(dir, 'C:\\Users\\Moi\\Aileron\\Aileron.exe', 'C:\\Users\\Moi\\BizHawk-2.11.1\\EmuHawk.exe');
  assert.equal(r.romStart, '"C:/Users/Moi/Aileron/Aileron.exe" --ap-rom');
  assert.equal(r.emuhawkPath, 'C:\\Users\\Moi\\BizHawk-2.11.1\\EmuHawk.exe');
  const text = readFileSync(join(dir, 'host.yaml'), 'utf8');
  assert.match(text, /pokemon_rb_options:\n {2}rom_file: "x.gb"/);
  assert.match(text, /# Le chemin d'EmuHawk/);
  assert.equal((text.match(/rom_start:/g) || []).length, 1);
  assert.ok(existsSync(join(dir, 'host.yaml.aileron-backup')));
  // sans bloc bizhawkclient_options : il est ajouté
  const d2 = tmp();
  writeFileSync(join(d2, 'host.yaml'), 'general_options:\n  x: 1\n');
  assert.equal(setRomStart(d2, 'C:\\A.exe').romStart, '"C:/A.exe" --ap-rom');
  assert.deepEqual(readHost(tmp()), { found: false, emuhawkPath: '', romStart: '' });
});

test('émulateur intégré : la sauvegarde en jeu de BizHawk est retrouvée par son nom, et les états sont rangés à part', async () => {
  const { findBizhawkSaveRam, writeIntegratedState, listIntegrated, writeSram, readSram } = await import('../src/saves.mjs');
  const root = mkdtempSync(join(os.tmpdir(), 'aileron-bh-'));
  const bh = join(root, 'BizHawk');
  mkdirSync(join(bh, 'NDS', 'SaveRAM'), { recursive: true });
  const save = new Uint8Array(0x80000).fill(0xff);
  save[0] = 0x42;
  writeFileSync(join(bh, 'NDS', 'SaveRAM', 'Pokemon - White Version (USA, Europe).SaveRAM'), new Uint8Array(0x80000));
  writeFileSync(join(bh, 'NDS', 'SaveRAM', 'Pokemon - Black Version (USA, Europe).SaveRAM'), save);
  const game = { id: 'g1', system: 'nds', gen: 5, code: 'IRBO', baseId: 'pokemon-black', title: 'POKEMON B', path: join(root, 'Pokemon Noir.nds'), bizName: '' };
  const found = findBizhawkSaveRam(game, bh);
  assert.ok(found, 'trouvée');
  assert.match(found.file, /Black Version/);
  assert.equal(found.bytes[0], 0x42);
  // rien pour un jeu sans fichier qui lui ressemble
  assert.equal(findBizhawkSaveRam({ ...game, baseId: 'pokemon-heartgold', title: 'POKEMON HG', path: join(root, 'hg.nds') }, bh), null);

  const data = join(root, 'data');
  writeSram(data, 'g1', save);
  writeSram(data, 'g1', save);
  assert.equal(readSram(data, 'g1')[0], 0x42);
  writeIntegratedState(data, 'g1', { kind: 'slot', slot: 3 }, new Uint8Array([1, 2, 3]), null);
  for (let i = 0; i < 4; i++) writeIntegratedState(data, 'g1', { kind: 'auto' }, new Uint8Array([i]), null);
  writeIntegratedState(data, 'g1', { kind: 'named', label: 'Avant l\'arène' }, new Uint8Array([9]), new Uint8Array([0x89, 0x50]));
  const list = listIntegrated({ id: 'g1' }, data, { thumbs: false });
  assert.deepEqual(list.map((s) => s.kind).sort(), ['auto', 'auto', 'auto', 'named', 'slot']);
  assert.equal(list.find((s) => s.kind === 'slot').slot, 3);
  assert.equal(list.find((s) => s.kind === 'named').label, 'Avant l\'arène');
  assert.ok(list.every((s) => s.engine === 'integre'));
});
