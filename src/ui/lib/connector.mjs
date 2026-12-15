// Le connecteur « comme BizHawk » : traite les requêtes que le client BizHawk d'Archipelago envoie au script
// data/lua/connector_bizhawk_generic.lua (même format, mêmes réponses), mais sur la mémoire de l'émulateur intégré.
// Code pur, sans DOM ni Node : utilisé par la page du jeu (player.js) et par les tests.
//
// Référence : Archipelago, data/lua/connector_bizhawk_generic.lua (SCRIPT_VERSION 1) et worlds/_bizhawk/__init__.py.

export const SCRIPT_VERSION = 1;

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(text) {
  const s = atob(String(text || ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * Une ligne reçue du client → la réponse à renvoyer (sans le saut de ligne).
 * `env` : { system, hash, domains: { nom: { size, read(addr, len), write?(addr, bytes) } }, lock(), unlock(), message(text) }
 */
export function processLine(line, env) {
  if (line === 'VERSION') return String(SCRIPT_VERSION);
  let reqs;
  try {
    reqs = JSON.parse(line);
  } catch {
    return JSON.stringify([{ type: 'ERROR', err: 'Invalid JSON' }]);
  }
  return JSON.stringify(processBatch(Array.isArray(reqs) ? reqs : [reqs], env));
}

/** Comme le script Lua : une requête GUARD qui échoue fait sauter toutes les suivantes (elles reçoivent sa réponse). */
export function processBatch(reqs, env) {
  const out = [];
  let failedGuard = null;
  for (const req of reqs) {
    if (failedGuard) {
      out.push(failedGuard);
      continue;
    }
    let res;
    try {
      res = one(req || {}, env);
    } catch (e) {
      res = { type: 'ERROR', err: String(e?.message || e || 'Unknown error') };
    }
    out.push(res);
    if (res.type === 'GUARD_RESPONSE' && !res.value) failedGuard = res;
  }
  return out;
}

function domainOf(env, name) {
  const d = env.domains[name];
  if (!d) throw new Error(`Memory domain '${name}' not found`);
  return d;
}

function check(d, addr, len) {
  if (!Number.isInteger(addr) || !Number.isInteger(len) || addr < 0 || len < 0 || addr + len > d.size) {
    throw new Error(`Address out of range (0x${Number(addr).toString(16)}+${len})`);
  }
}

function one(req, env) {
  switch (req.type) {
    case 'PING':
      return { type: 'PONG' };
    case 'SYSTEM':
      return { type: 'SYSTEM_RESPONSE', value: env.system };
    case 'PREFERRED_CORES':
      return { type: 'PREFERRED_CORES_RESPONSE', value: {} };
    case 'HASH':
      return { type: 'HASH_RESPONSE', value: env.hash };
    case 'MEMORY_SIZE':
      return { type: 'MEMORY_SIZE_RESPONSE', value: domainOf(env, req.domain).size };
    case 'GUARD': {
      const d = domainOf(env, req.domain);
      const want = fromBase64(req.expected_data);
      check(d, req.address, want.length);
      const have = d.read(req.address, want.length);
      let same = true;
      for (let i = 0; same && i < want.length; i++) same = have[i] === want[i];
      return { type: 'GUARD_RESPONSE', value: same, address: req.address };
    }
    case 'LOCK':
      env.lock?.();
      return { type: 'LOCKED' };
    case 'UNLOCK':
      env.unlock?.();
      return { type: 'UNLOCKED' };
    case 'READ': {
      const d = domainOf(env, req.domain);
      check(d, req.address, req.size);
      return { type: 'READ_RESPONSE', value: toBase64(d.read(req.address, req.size)) };
    }
    case 'WRITE': {
      const d = domainOf(env, req.domain);
      if (!d.write) throw new Error(`Memory domain '${req.domain}' is read-only`);
      const bytes = fromBase64(req.value);
      check(d, req.address, bytes.length);
      d.write(req.address, bytes);
      return { type: 'WRITE_RESPONSE' };
    }
    case 'DISPLAY_MESSAGE':
      env.message?.(String(req.message ?? ''));
      return { type: 'DISPLAY_MESSAGE_RESPONSE' };
    case 'SET_MESSAGE_INTERVAL':
      return { type: 'SET_MESSAGE_INTERVAL_RESPONSE' };
    default:
      return { type: 'ERROR', err: `Unknown command: ${req.type}` };
  }
}

/**
 * Les domaines de mémoire d'une DS, comme BizHawk (melonDS) les nomme, sur la mémoire principale (4 Mo) de l'émulateur.
 * `ram` : { read(off, len) → Uint8Array, write(off, bytes) } sur 0..0x3fffff ; `rom` : Uint8Array ou null.
 */
export function ndsDomains(ram, rom = null) {
  const SIZE = 0x400000;
  const main = { size: SIZE, read: (a, n) => ram.read(a, n), write: (a, b) => ram.write(a, b) };
  // (le bus de l'ARM9 : la mémoire principale est à 0x02000000, répétée jusqu'à 0x02FFFFFF)
  const bus = {
    size: 0x100000000,
    read(a, n) {
      if (a < 0x02000000 || a + n > 0x03000000) throw new Error('Only main RAM can be read on the system bus here');
      return ram.read((a - 0x02000000) & 0x3fffff, n);
    },
    write(a, b) {
      if (a < 0x02000000 || a + b.length > 0x03000000) throw new Error('Only main RAM can be written on the system bus here');
      ram.write((a - 0x02000000) & 0x3fffff, b);
    },
  };
  const domains = { 'Main RAM': main, 'ARM9 System Bus': bus, 'System Bus': bus };
  if (rom) domains.ROM = { size: rom.length, read: (a, n) => rom.subarray(a, a + n) };
  return domains;
}
