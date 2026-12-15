// Le connecteur « comme BizHawk » : mêmes réponses que data/lua/connector_bizhawk_generic.lua, et le serveur TCP
// parle comme le client BizHawk d'Archipelago l'attend (worlds/_bizhawk/__init__.py).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { processLine, processBatch, ndsDomains, toBase64, fromBase64 } from '../src/ui/lib/connector.mjs';
import { ApServer } from '../src/apserver.mjs';

function fakeNds() {
  const mem = new Uint8Array(0x400000);
  // l'en-tête recopié en mémoire, comme le lit le client Noir/Blanc (0x3ffa80)
  mem.set(new TextEncoder().encode('POKEMON B\0\0\0IRBO01'), 0x3ffa80);
  const ram = { read: (o, n) => mem.slice(o, o + n), write: (o, b) => mem.set(b, o) };
  let locked = false;
  const env = {
    system: 'NDS', hash: 'ABC123',
    domains: ndsDomains(ram, null),
    lock: () => { locked = true; }, unlock: () => { locked = false; },
    message: () => {},
  };
  return { mem, env, locked: () => locked };
}

test('VERSION gives the script version on its own line', () => {
  assert.equal(processLine('VERSION', fakeNds().env), '1');
});

test('the requests the Black/White client makes get BizHawk\'s answers', () => {
  const { env, mem, locked } = fakeNds();
  const out = JSON.parse(processLine(JSON.stringify([
    { type: 'PING' }, { type: 'SYSTEM' }, { type: 'HASH' }, { type: 'MEMORY_SIZE', domain: 'Main RAM' },
    { type: 'READ', address: 0x3ffa80, size: 0xc0, domain: 'Main RAM' },
  ]), env));
  assert.deepEqual(out.slice(0, 4), [
    { type: 'PONG' }, { type: 'SYSTEM_RESPONSE', value: 'NDS' }, { type: 'HASH_RESPONSE', value: 'ABC123' }, { type: 'MEMORY_SIZE_RESPONSE', value: 0x400000 },
  ]);
  assert.equal(out[4].type, 'READ_RESPONSE');
  const header = fromBase64(out[4].value);
  assert.equal(header.length, 0xc0);
  assert.equal(new TextDecoder().decode(header.subarray(0, 18)), 'POKEMON B\0\0\0IRBO01');

  // écriture gardée : LOCK, GUARD juste, WRITE, UNLOCK
  mem[0x24] = 7;
  const res = processBatch([
    { type: 'LOCK' },
    { type: 'GUARD', address: 0x24, expected_data: toBase64(Uint8Array.of(7)), domain: 'Main RAM' },
    { type: 'WRITE', address: 0x100, value: toBase64(Uint8Array.of(1, 2, 3)), domain: 'Main RAM' },
  ], env);
  assert.deepEqual(res.map((r) => r.type), ['LOCKED', 'GUARD_RESPONSE', 'WRITE_RESPONSE']);
  assert.equal(res[1].value, true);
  assert.equal(res[1].address, 0x24);
  assert.deepEqual([...mem.subarray(0x100, 0x103)], [1, 2, 3]);
  assert.equal(locked(), true);
  processBatch([{ type: 'UNLOCK' }], env);
  assert.equal(locked(), false);
});

test('a failed GUARD skips the rest of the batch, like the Lua script', () => {
  const { env, mem } = fakeNds();
  const res = processBatch([
    { type: 'GUARD', address: 0x24, expected_data: toBase64(Uint8Array.of(9)), domain: 'Main RAM' },
    { type: 'WRITE', address: 0x200, value: toBase64(Uint8Array.of(5)), domain: 'Main RAM' },
  ], env);
  assert.deepEqual(res, [{ type: 'GUARD_RESPONSE', value: false, address: 0x24 }, { type: 'GUARD_RESPONSE', value: false, address: 0x24 }]);
  assert.equal(mem[0x200], 0);
});

test('errors come back as ERROR responses', () => {
  const { env } = fakeNds();
  const res = processBatch([{ type: 'READ', address: 0x3ffff0, size: 0x20, domain: 'Main RAM' }, { type: 'NOPE' }, { type: 'READ', address: 0, size: 1, domain: 'Nope' }], env);
  assert.deepEqual(res.map((r) => r.type), ['ERROR', 'ERROR', 'ERROR']);
  assert.match(res[1].err, /Unknown command: NOPE/);
});

test('the ARM9 system bus maps main RAM at 0x02000000', () => {
  const { env, mem } = fakeNds();
  mem[0x2349b4] = 0x42;
  const [r] = processBatch([{ type: 'READ', address: 0x022349b4, size: 1, domain: 'ARM9 System Bus' }], env);
  assert.deepEqual([...fromBase64(r.value)], [0x42]);
});

test('the TCP server answers line by line on the first free port from 43055', async () => {
  const { env } = fakeNds();
  // un port déjà pris : le serveur passe au suivant, comme le script Lua
  const blocker = new ApServer({ answer: async () => '' , ports: [43055, 43055] });
  let blocked = false;
  try {
    await blocker.start();
    blocked = true;
  } catch {
    // 43055 déjà pris ailleurs : le test continue
  }
  let idles = 0;
  const srv = new ApServer({ answer: async (line) => processLine(line, env), idle: () => idles++ });
  const port = await srv.start();
  assert.ok(port >= 43055 && port <= 43059);
  if (blocked) assert.notEqual(port, 43055);
  const sock = connect(port, '127.0.0.1');
  const lines = [];
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  await new Promise((r) => sock.once('connect', r));
  sock.write('VERSION\n');
  sock.write(`${JSON.stringify([{ type: 'PING' }, { type: 'SYSTEM' }])}\n`);
  for (let i = 0; i < 50 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(lines[0], '1');
  assert.deepEqual(JSON.parse(lines[1]), [{ type: 'PONG' }, { type: 'SYSTEM_RESPONSE', value: 'NDS' }]);
  assert.equal(srv.status().connected, true);
  // un second client attend son tour (refusé), comme avec BizHawk
  const second = connect(port, '127.0.0.1');
  await new Promise((r) => second.once('close', r));
  sock.destroy();
  for (let i = 0; i < 50 && srv.status().connected; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(srv.status().connected, false);
  assert.ok(idles >= 1, 'a dropped client releases a LOCK');
  srv.stop();
  blocker.stop();
});

test('adresse du serveur : formes acceptées, port 38281 par défaut', async () => {
  const { parseAddress } = await import('../src/apnet.mjs');
  assert.deepEqual(parseAddress('archipelago.gg:62266'), { host: 'archipelago.gg', port: 62266, scheme: null });
  assert.deepEqual(parseAddress(' /connect archipelago.gg:62266 '), { host: 'archipelago.gg', port: 62266, scheme: null });
  assert.deepEqual(parseAddress('wss://archipelago.gg:62266'), { host: 'archipelago.gg', port: 62266, scheme: 'wss' });
  assert.deepEqual(parseAddress('archipelago://Testeur:x@archipelago.gg:62266'), { host: 'archipelago.gg', port: 62266, scheme: null });
  assert.deepEqual(parseAddress('localhost'), { host: 'localhost', port: 38281, scheme: null });
  assert.equal(parseAddress(''), null);
  assert.equal(parseAddress('a:99999'), null);
});

test('le client BizHawk d\'Archipelago : par le lanceur quand l\'ancien .exe n\'existe plus', async () => {
  const { clientCommand } = await import('../src/archipelago.mjs');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const os = (await import('node:os')).default;
  const dir = mkdtempSync(join(os.tmpdir(), 'aileron-ap-'));
  assert.equal(clientCommand(dir), null);
  writeFileSync(join(dir, 'ArchipelagoLauncher.exe'), '');
  assert.deepEqual(clientCommand(dir, { connect: 'archipelago.gg:62266', password: 'pw' }).args, ['BizHawk Client', '--', '--connect', 'archipelago.gg:62266', '--password', 'pw']);
  writeFileSync(join(dir, 'ArchipelagoBizHawkClient.exe'), '');
  const c = clientCommand(dir, { patch: 'C:/x/partie.apblack' });
  assert.match(c.cmd, /ArchipelagoBizHawkClient\.exe$/);
  assert.deepEqual(c.args, ['C:/x/partie.apblack']);
});

test('nom de joueur inscrit dans une ROM Noir/Blanc patchée', async () => {
  const { apSlotName } = await import('../src/roms.mjs');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const os = (await import('node:os')).default;
  const dir = mkdtempSync(join(os.tmpdir(), 'aileron-rom-'));
  const rom = new Uint8Array(0x400);
  rom.set(new TextEncoder().encode('POKEMON B\0\0\0IRBO01'), 0);
  writeFileSync(join(dir, 'vanilla.nds'), rom);
  assert.equal(apSlotName(join(dir, 'vanilla.nds')), '');
  rom[0x9d] = 0x80;
  rom.set(new TextEncoder().encode('Testeur'), 0xa0);
  writeFileSync(join(dir, 'patch.nds'), rom);
  assert.equal(apSlotName(join(dir, 'patch.nds')), 'Testeur');
});
