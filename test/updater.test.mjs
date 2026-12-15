import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, inspectZip, latestRelease } from '../src/updater.mjs';

// un zip minimal (entrées stockées, sans compression) avec son répertoire central
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const n = Buffer.from(name);
    const d = Buffer.from(text);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt32LE(d.length, 18);
    l.writeUInt32LE(d.length, 22);
    l.writeUInt16LE(n.length, 26);
    locals.push(l, n, d);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt32LE(d.length, 20);
    c.writeUInt32LE(d.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, n);
    offset += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('comparer les versions', () => {
  assert.ok(compareVersions('0.2.10', '0.2.9') > 0);
  assert.ok(compareVersions('0.3.0', '0.2.9') > 0);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.ok(compareVersions('0.2.3', '0.2.4') < 0);
});

test('reconnaître un zip d\'Aileron et sa version', () => {
  const ok = makeZip({ 'Aileron.exe': 'MZ', 'resources/app/package.json': JSON.stringify({ name: 'aileron', productName: 'Aileron', version: '0.2.4' }) });
  assert.deepEqual(inspectZip(ok), { ok: true, version: '0.2.4' });
  const other = makeZip({ 'jeu.nds': 'x' });
  assert.equal(inspectZip(other).ok, false);
  const noExe = makeZip({ 'resources/app/package.json': JSON.stringify({ productName: 'Aileron', version: '1.0.0' }) });
  assert.equal(inspectZip(noExe).ok, false);
  assert.equal(inspectZip(Buffer.from('pas un zip')).ok, false);
});

test('trouver la dernière version publiée', async () => {
  const fake = async (url) => {
    assert.match(url, /repos\/moi\/aileron\/releases\/latest$/);
    return { body: 'Nouveautés', html_url: 'https://example/rel', assets: [{ name: 'notes.txt' }, { name: 'Aileron-0.3.0-windows-x64.zip', browser_download_url: 'https://example/a.zip', size: 10 }] };
  };
  const r = await latestRelease(fake, 'moi/aileron');
  assert.equal(r.version, '0.3.0');
  assert.equal(r.url, 'https://example/a.zip');
  assert.equal(await latestRelease(async () => null, 'moi/aileron'), null);
  assert.equal(await latestRelease(fake, ''), null);
});
