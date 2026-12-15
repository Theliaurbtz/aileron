// Le panneau en direct : le script Lua copie la mémoire du jeu dans snap.bin, ce module la lit avec le code de Souldew
// (shared/live/*) et prépare ce que le panneau affiche, en français.
import { readFileSync, statSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SHARED_DIR = join(HERE, '..', 'vendor', 'souldew', 'shared');

let V = null; // modules de Souldew, chargés une fois
async function vendor(dataDir) {
  if (V) return V;
  process.env.SLS_DATA_DIR = process.env.SLS_DATA_DIR || join(dataDir, 'souldew-data');
  const [parse, location, catchrate, typechart, selfcheck] = await Promise.all([
    import('../vendor/souldew/shared/live/parse.mjs'),
    import('../vendor/souldew/shared/live/location.mjs'),
    import('../vendor/souldew/shared/catchrate.mjs'),
    import('../vendor/souldew/shared/typechart.mjs'),
    import('../vendor/souldew/shared/live/selfcheck.mjs'),
  ]);
  const j = (f) => JSON.parse(readFileSync(join(SHARED_DIR, 'data', f), 'utf8'));
  const data = {
    addresses: j('addresses.json'), maps: j('maps.json'), pokeapi: j('pokeapi.json'), moves: j('moves.json'),
    loc2: j('locations_gen2_crystal.json'), loc3: j('locations_gen3.json'), gen4: j('gen4.json'),
  };
  const T = new parse.LiveTables({
    charsetGen1: j('charset_gen1.json'), charsetGen2: j('charset_gen2.json'), charsetGen3: j('charset_gen3.json'),
    gen1Index: j('gen1_index_to_dex.json'), gen3Index: j('gen3_index_to_dex.json'), gen4: data.gen4,
    gbBase: selfcheck.gbBaseFromApi(data.pokeapi),
  });
  V = { parse, location, catchrate, typechart, data, T };
  return V;
}

// ---- noms en français -------------------------------------------------------------------------------------------

const STATUS_FR = { slp: 'Endormi', frz: 'Gelé', par: 'Paralysé', psn: 'Empoisonné', tox: 'Gravement empoisonné', brn: 'Brûlé' };
const BALLS_FR = { poke: 'Poké Ball', great: 'Super Ball', ultra: 'Hyper Ball', safari: 'Safari Ball', net: 'Filet Ball', nest: 'Faiblo Ball', beast: 'Ultra Ball' };

function names(v) {
  const P = v.data.pokeapi;
  const pick = (table, id) => table?.fr?.[id] || table?.en?.[id] || '';
  return {
    species: (id) => pick(P.names, id) || `#${id}`,
    speciesEn: (id) => P.names?.en?.[id] || '',
    move: (id) => pick(P.moves, id) || `Capacité ${id}`,
    type: (k) => P.typeNames?.fr?.[k] || P.typeNames?.en?.[k] || k,
  };
}

/** Les types d'une espèce dans une génération (pokeapi.json typesGen : la valeur vaut jusqu'à cette génération). */
function speciesTypes(P, species, gen) {
  const past = P.typesGen?.[species];
  if (past) {
    const k = Object.keys(past).map(Number).sort((a, b) => a - b).find((x) => x >= gen);
    if (k !== undefined) return past[k];
  }
  return P.types?.[species] || [];
}

// ---- lecture de snap.bin ----------------------------------------------------------------------------------------

/** snap.bin → { frame, regions: [{ addr, b }] } ou null. */
export function parseSnapshot(buf) {
  const magic = buf && buf.length >= 10 ? buf.toString('ascii', 0, 4) : '';
  if (magic !== 'AIL1' && magic !== 'AILF') return null;
  const frame = buf.readUInt32LE(4);
  const n = buf.readUInt16LE(8);
  let p = 10;
  const regions = [];
  for (let i = 0; i < n; i++) {
    if (p + 8 > buf.length) return null;
    const addr = buf.readUInt32LE(p);
    const len = buf.readUInt32LE(p + 4);
    p += 8;
    if (p + len > buf.length) return null;
    regions.push({ addr, b: new Uint8Array(buf.buffer, buf.byteOffset + p, len) });
    p += len;
  }
  return { frame, regions, full: magic === 'AILF' };
}

const PAGE = 0x1000;
const BIG = 0x10000; // une lecture plus grande est une recherche dans toute la mémoire

/**
 * Lecteur sur le bus du jeu : la copie partielle la plus récente, sinon la dernière copie complète (`full`, quelques
 * secondes au plus), sinon la ROM (GBA). `seen(addr, len, hit)` est appelé pour chaque lecture.
 */
export function readerOf(snap, rom = null, full = null, seen = null) {
  const find = (regions, addr, len) => {
    for (const { addr: a, b } of regions) if (addr >= a && addr + len <= a + b.length) return b.subarray(addr - a, addr - a + len);
    return null;
  };
  return (addr, len) => {
    let r = find(snap.regions, addr, len);
    const fresh = !!r;
    if (!r && full && full !== snap) r = find(full.regions, addr, len);
    // (la ROM d'une cartouche GBA est sur le bus à 0x08000000 : lue depuis le fichier)
    if (!r && rom && addr >= 0x08000000 && addr + len <= 0x08000000 + rom.length) return rom.subarray(addr - 0x08000000, addr - 0x08000000 + len);
    seen?.(addr, len, fresh);
    return r;
  };
}

// ---- le moteur --------------------------------------------------------------------------------------------------

export class LiveEngine {
  constructor({ dataDir, onUpdate, send = null, log = () => {} }) {
    this.dataDir = dataDir;
    this.onUpdate = onUpdate;
    this.send = send; // (cmd, ...args) → ordre au script Lua, sans attendre
    this.log = log;
    this.timer = null;
    this.reset();
  }

  reset() {
    this.game = null;
    this.entry = null;
    this.state = {};
    this.rom = null; // romData()
    this.romBytes = null; // GBA seulement
    this.lastStamp = '';
    this.lastParty = null;
    this.status = 'idle';
    this.view = null;
    this.diagLog = [];
    this.full = null; // dernière copie complète de la mémoire
    this.pages = new Map(); // page (adresse) → dernière lecture (ms)
    this.wantKey = '';
    this.fullAskedAt = 0;
    this.fedAt = 0;
  }

  note(what) {
    this.diagLog.push({ t: Date.now(), ...what });
    if (this.diagLog.length > 200) this.diagLog.splice(0, this.diagLog.length - 200);
  }

  /** Un nouveau jeu lancé : `game` = entrée de la bibliothèque, `sessionDir` = dossier où écrit le Lua (null : émulateur intégré, voir feed). */
  async start(game, sessionDir) {
    this.stop();
    this.reset();
    this.game = game;
    this.sessionDir = sessionDir;
    const v = await vendor(this.dataDir);
    this.entry = v.parse.findEntry(v.data.addresses, { platform: game.system === 'sgb' ? 'gb' : game.system, code: game.code, title: game.title, lang: v.parse.gameLang(game.gameId) });
    this.note({ type: 'entry', entry: this.entry?.id || null, scanOnly: !!this.entry?.scanOnly });
    this.status = this.entry ? 'waiting' : 'unsupported';
    this.push();
    if (this.entry) this.loadRom(game.path).catch((e) => this.note({ type: 'romdata', error: String(e?.message || e) }));
    this.timer = setInterval(() => this.tick().catch((e) => this.note({ type: 'tick', error: String(e?.stack || e).slice(0, 500) })), 250);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async loadRom(file) {
    const st = statSync(file);
    const key = createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|v1`).digest('hex').slice(0, 16);
    const cache = join(this.dataDir, 'cache', `romdata-${key}.json`);
    if (this.game.system === 'gba') this.romBytes = new Uint8Array(readFileSync(file));
    if (existsSync(cache)) {
      try {
        this.rom = JSON.parse(readFileSync(cache, 'utf8'));
        this.note({ type: 'romdata', cached: true });
        return;
      } catch {
        // refait plus bas
      }
    }
    const t0 = Date.now();
    const result = await new Promise((resolve, reject) => {
      const w = new Worker(new URL('./romdata-worker.mjs', import.meta.url), { workerData: { file, sharedDir: SHARED_DIR, dataDir: join(this.dataDir, 'souldew-data') }, resourceLimits: { maxOldGenerationSizeMb: 2048 } });
      w.once('message', (m) => (m.ok ? resolve(m.result) : reject(new Error(m.error))));
      w.once('error', reject);
    });
    this.rom = result;
    this.note({ type: 'romdata', ms: Date.now() - t0, vanilla: result?.vanilla ?? null, battle5: !!result?.battle5, failed: result?.failed || null });
    try {
      mkdirSync(dirname(cache), { recursive: true });
      writeFileSync(cache, JSON.stringify(result));
    } catch {
      // pas grave
    }
  }

  /** Une copie de la mémoire envoyée par l'émulateur intégré : { frame, full, regions: [{ addr, b }] }. */
  feed(snap) {
    if (!this.entry) return;
    const regions = snap.regions.filter((r) => r && Number.isInteger(r.addr) && r.b instanceof Uint8Array);
    const s = { frame: snap.frame | 0, regions, full: !!snap.full };
    this.fedAt = Date.now();
    this.snap = s;
    if (s.full) this.full = { ...s, at: Date.now() };
    this.compute(s);
    this.adjustRegions();
  }

  async tick() {
    if (!this.entry) return;
    if (!this.sessionDir) {
      // émulateur intégré : il envoie lui-même ; plus rien depuis 5 s = jeu en pause
      if (this.status === 'live' && this.fedAt && Date.now() - this.fedAt > 5000) {
        this.status = 'paused';
        this.push();
      }
      return;
    }
    const f = join(this.sessionDir, 'snap.bin');
    let st;
    try {
      st = statSync(f);
    } catch {
      return;
    }
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (stamp === this.lastStamp) {
      if (this.status === 'live' && Date.now() - st.mtimeMs > 5000) {
        this.status = 'paused';
        this.push();
      }
      return;
    }
    let buf;
    try {
      buf = readFileSync(f);
    } catch {
      return; // (le Lua est en train de le remplacer)
    }
    const snap = parseSnapshot(buf);
    if (!snap) return;
    this.lastStamp = stamp;
    this.snap = snap;
    if (snap.full) this.full = { ...snap, at: Date.now() };
    this.compute(snap);
    this.adjustRegions();
  }

  // Les pages lues dans les 20 dernières secondes sont demandées au script ; une recherche dans toute la mémoire
  // demande une copie complète si la dernière a plus de 2,5 s.
  seen(addr, len, fresh) {
    if (len >= BIG) {
      if (!this.full || Date.now() - this.full.at > 2500) this.needFull = true;
      return;
    }
    const now = Date.now();
    for (let p = Math.floor(addr / PAGE) * PAGE; p < addr + len; p += PAGE) this.pages.set(p, now);
    if (!fresh) this.missed = true;
  }

  adjustRegions() {
    if (!this.send) return;
    const now = Date.now();
    if (this.needFull && now - this.fullAskedAt > 2000) {
      this.fullAskedAt = now;
      this.send('full', '1');
    }
    this.needFull = false;
    for (const [p, t] of this.pages) if (now - t > 20000) this.pages.delete(p);
    const list = [...this.pages.keys()].sort((a, b) => a - b);
    // des plages contiguës
    const ranges = [];
    for (const p of list) {
      const last = ranges[ranges.length - 1];
      if (last && last[0] + last[1] === p) last[1] += PAGE;
      else ranges.push([p, PAGE]);
    }
    const key = ranges.map(([a, n]) => `${a.toString(16)}:${n.toString(16)}`).join(',');
    if (!key || key === this.wantKey || key.length > 3000) return;
    this.wantKey = key;
    this.send('regions', key);
  }

  compute(snap) {
    const v = V;
    const { parse, location } = v;
    const entry = this.entry;
    const read = readerOf(snap, this.romBytes, this.full, (a, n, fresh) => this.seen(a, n, fresh));
    const TT = this.rom ? v.T.withRom(this.rom) : v.T;
    const res = parse.readLiveParty(entry, read, TT, this.state);
    if (res?.party?.length) this.lastParty = res.party;
    const party = this.lastParty;
    let fight = null;
    if (party) {
      try {
        fight = parse.playerBattle(parse.readLiveBattle(entry, read, TT, this.state, party));
      } catch (e) {
        this.note({ type: 'battle', error: String(e?.message || e) });
      }
    }
    const shown = party ? parse.confirmFaints(parse.withBattleHp(party, fight, this.state), this.state, fight) : null;
    let here = null;
    try {
      const r = location.readLocation(v.data.maps, entry, read, { rom: this.rom?.data || null, state: this.state, gbMaps: this.rom?.gbMaps || null });
      if (r) {
        const table = location.locationLabel(r.gen, r.id, { maps: v.data.maps, loc2: v.data.loc2, loc3: v.data.loc3, gen4: v.data.gen4 }, 'en');
        here = location.placeName(r, { rom: this.rom?.data ? { ...this.rom.data, vanilla: this.rom.vanilla } : null, table, lang: 'fr' }) || null;
      }
    } catch (e) {
      this.note({ type: 'location', error: String(e?.message || e) });
    }
    this.status = party ? 'live' : 'searching';
    this.view = this.viewModel(shown, fight, here);
    this.push();
  }

  viewModel(party, fight, here) {
    const v = V;
    const N = names(v);
    const P = v.data.pokeapi;
    const gen = this.entry.gen;
    const { effectiveness, defenseChart, moveInfo } = v.typechart;
    const tn = (k) => ({ key: k, name: N.type(k) });
    const typesOf = (m) => (m?.types?.length ? m.types : speciesTypes(P, m.species, gen));
    const statusOf = (s) => {
      const k = v.catchrate.statusKind(s);
      return k ? { key: k, name: STATUS_FR[k] } : null;
    };
    const chart = (types) => {
      const c = defenseChart(types, gen);
      return {
        x4: (c[4] || []).map(tn), x2: (c[2] || []).map(tn), half: (c[0.5] || []).map(tn), quarter: (c[0.25] || []).map(tn), immune: (c[0] || []).map(tn),
      };
    };
    const mon = (m) => m && {
      key: m.key || `${m.species}-${m.level}`,
      species: m.species,
      name: N.species(m.species),
      // (le surnom seulement s'il n'est pas le nom de l'espèce, en anglais ou en français)
      nickname: m.nickname && ![N.species(m.species), N.speciesEn(m.species)].some((n) => n.toLowerCase() === m.nickname.toLowerCase()) ? m.nickname : '',
      level: m.level,
      hp: m.hp,
      maxHp: m.maxHp,
      isEgg: !!m.isEgg,
      shiny: !!m.shiny,
      gender: m.gender || '',
      status: statusOf(m.status),
      types: typesOf(m).map(tn),
      fainted: m.maxHp > 0 && m.hp === 0,
    };
    const team = (party || []).filter(Boolean).map(mon);
    let battle = null;
    if (fight?.enemy) {
      const e = fight.enemy;
      const foeTypes = typesOf(e);
      const active = fight.active && party ? party[fight.active.index] : null;
      const myTypes = active ? (fight.active.types?.length ? fight.active.types : typesOf(active)) : [];
      const moves = (active?.moves || []).map((id) => {
        const info = moveInfo(v.data.moves, id, gen);
        const m = !info || info.cls === 'status' || !info.type ? null : effectiveness(info.type, foeTypes, gen);
        return { id, name: N.move(id), type: info?.type ? tn(info.type) : null, power: info?.power || null, status: !info || info.cls === 'status', mult: m };
      });
      let catchRow = null;
      if (fight.kind === 'wild' && e.catchRate && fight.balls !== 'none') {
        const row = v.catchrate.catchRow({ gen, rate: e.catchRate, hp: e.hp, maxHp: e.maxHp, level: e.level, status: e.status, species: e.species }, { game: this.entry.id, types: foeTypes });
        catchRow = row ? row.map(({ ball, p }) => ({ ball, name: BALLS_FR[ball] || ball, p, text: v.catchrate.chanceText(p) })) : null;
      }
      battle = {
        kind: fight.kind,
        enemy: { ...mon(e), catchRate: e.catchRate || null, statusRead: e.status !== undefined },
        active: active ? { ...mon(active), types: myTypes.map(tn) } : null,
        moves,
        catchRow,
        foeChart: chart(foeTypes),
        myChart: active ? chart(myTypes) : null,
      };
    }
    return { here, team, battle, gen, game: this.game?.name || '' };
  }

  push() {
    this.onUpdate?.({ status: this.status, entry: this.entry?.name || null, scanOnly: !!this.entry?.scanOnly, view: this.view, rom: this.rom ? 'ok' : 'loading' });
  }

  /** Pour le diagnostic : ce que le moteur sait, sans la ROM ni la sauvegarde. */
  diagnostics() {
    return {
      game: this.game ? { system: this.game.system, code: this.game.code, title: this.game.title, lang: this.game.lang, gameId: this.game.gameId } : null,
      entry: this.entry?.id || null,
      status: this.status,
      romData: this.rom ? { vanilla: this.rom.vanilla ?? null, battle5: this.rom.battle5 || null, failed: this.rom.failed || null, header: this.rom.header || null, places: this.rom.data?.names ? Object.keys(this.rom.data.names).length : 0 } : null,
      snapshot: this.snap ? { frame: this.snap.frame, regions: this.snap.regions.map((r) => ({ addr: `0x${r.addr.toString(16)}`, len: r.b.length })) } : null,
      state: Object.fromEntries(Object.entries(this.state).filter(([, x]) => ['number', 'string', 'boolean'].includes(typeof x))),
      view: this.view,
      log: this.diagLog,
    };
  }
}

/** La table des types d'une génération, en français, pour la fenêtre « Table des types ». */
export async function typeChartData(dataDir, gen = 5) {
  const v = await vendor(dataDir);
  const N = names(v);
  const { typesOfGen, single } = v.typechart;
  const types = typesOfGen(gen);
  return {
    gen,
    types: types.map((k) => ({ key: k, name: N.type(k) })),
    grid: types.map((a) => types.map((d) => single(a, d, gen))),
  };
}
