import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateRawSync } from 'node:zlib';
import { ndsHeaderOk, whatIsFile, identifyFile } from '../src/roms.mjs';

// un zip minimal (une entrée stockée) comme les sauvegardes d'état de BizHawk
function zipWith(name, data) {
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  return Buffer.concat([local, n, data]);
}

const dir = mkdtempSync(join(tmpdir(), 'aileron-kind-'));
const nds = Buffer.alloc(0x200);
nds.write('POKEMON B', 0);
nds.write('IRBO', 0x0c);
nds[0x15c] = 0x56;
nds[0x15d] = 0xcf;

test('une vraie ROM DS passe, un fichier renommé en .nds non', () => {
  writeFileSync(join(dir, 'jeu.nds'), nds);
  writeFileSync(join(dir, 'faux.nds'), Buffer.alloc(0x200, 0x11));
  assert.equal(ndsHeaderOk(join(dir, 'jeu.nds')), true);
  assert.equal(ndsHeaderOk(join(dir, 'faux.nds')), false);
  assert.ok(identifyFile(join(dir, 'jeu.nds')));
  assert.equal(identifyFile(join(dir, 'faux.nds')), null);
  assert.equal(whatIsFile(join(dir, 'faux.nds')), 'rom-bad');
});

test('une sauvegarde d\'état de BizHawk est reconnue, même renommée', () => {
  const st = zipWith('Core.bin', deflateRawSync(Buffer.alloc(10)));
  writeFileSync(join(dir, 'Jeu.MelonDS.QuickSave1.State'), st);
  copyFileSync(join(dir, 'Jeu.MelonDS.QuickSave1.State'), join(dir, 'Jeu.MelonDS.QuickSave1.nds'));
  copyFileSync(join(dir, 'Jeu.MelonDS.QuickSave1.State'), join(dir, 'renomme.nds'));
  assert.equal(whatIsFile(join(dir, 'Jeu.MelonDS.QuickSave1.State')), 'state');
  assert.equal(whatIsFile(join(dir, 'Jeu.MelonDS.QuickSave1.nds')), 'state');
  assert.equal(whatIsFile(join(dir, 'renomme.nds')), 'state');
});

test('les sauvegardes en jeu sont reconnues', () => {
  for (const n of ['Jeu.SaveRAM', 'jeu.sav', 'jeu.dsv']) {
    writeFileSync(join(dir, n), Buffer.alloc(1024, 0xff));
    assert.equal(whatIsFile(join(dir, n)), 'save', n);
  }
});
