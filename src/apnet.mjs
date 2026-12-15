// Parler au serveur d'Archipelago sans rejoindre de partie : l'appli ouvre la connexion, lit le « RoomInfo » que le
// serveur envoie tout de suite (version, mot de passe demandé ou non, jeux de la partie) et referme. Aucun « Connect » :
// rien ne change côté serveur, aucun emplacement de joueur n'est pris.
// Protocole : https://github.com/ArchipelagoMW/Archipelago/blob/main/docs/network%20protocol.md

export const DEFAULT_SERVER = 'archipelago.gg:62266';

/** « archipelago.gg:62266 », « ws://… », « /connect archipelago.gg:62266 » → { host, port, scheme|null } */
export function parseAddress(text) {
  let s = String(text || '').trim().replace(/^\/connect\s+/i, '');
  if (!s) return null;
  let scheme = null;
  const m = /^(wss?|archipelago):\/\//i.exec(s);
  if (m) {
    scheme = m[1].toLowerCase() === 'archipelago' ? null : m[1].toLowerCase();
    s = s.slice(m[0].length);
  }
  s = s.replace(/^[^@/]*@/, '').replace(/\/.*$/, '');
  const hp = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(s);
  if (!hp) return null;
  const port = hp[2] ? Number(hp[2]) : 38281;
  if (!port || port > 65535) return null;
  return { host: hp[1], port, scheme };
}

export const addressText = (a) => `${a.host}:${a.port}`;

function once(url, ms) {
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      reject(e);
      return;
    }
    const t = setTimeout(() => {
      try { ws.close(); } catch { /* déjà fermé */ }
      reject(new Error('pas de réponse'));
    }, ms);
    ws.onmessage = (ev) => {
      try {
        const packets = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
        const info = (Array.isArray(packets) ? packets : [packets]).find((p) => p?.cmd === 'RoomInfo');
        if (!info) return;
        clearTimeout(t);
        try { ws.close(); } catch { /* déjà fermé */ }
        resolve(info);
      } catch (e) {
        clearTimeout(t);
        reject(e);
      }
    };
    ws.onerror = () => {
      clearTimeout(t);
      reject(new Error('connexion refusée'));
    };
    ws.onclose = () => {
      clearTimeout(t);
      reject(new Error('connexion fermée'));
    };
  });
}

/**
 * Le serveur répond-il ? → { ok, address, url, version, password, games, seedName, generatorVersion } ou { ok:false, error }
 * Comme le client d'Archipelago : wss:// d'abord, puis ws:// (sauf si l'adresse en impose un).
 */
export async function serverInfo(text, { timeout = 6000 } = {}) {
  const a = parseAddress(text);
  if (!a) return { ok: false, error: 'Adresse invalide (exemple : archipelago.gg:62266).' };
  const schemes = a.scheme ? [a.scheme] : ['wss', 'ws'];
  let last = null;
  for (const scheme of schemes) {
    const url = `${scheme}://${a.host}:${a.port}`;
    try {
      const info = await once(url, timeout);
      const v = (x) => (x ? `${x.major}.${x.minor}.${x.build}` : '');
      return {
        ok: true,
        address: addressText(a),
        url,
        version: v(info.version),
        generatorVersion: v(info.generator_version),
        password: !!info.password,
        games: Array.isArray(info.games) ? info.games : [],
        seedName: info.seed_name || '',
      };
    } catch (e) {
      last = e;
    }
  }
  return { ok: false, address: addressText(a), error: `Le serveur ne répond pas (${last?.message || 'erreur'}). Vérifie l'adresse et le port : ils changent quand la partie est relancée sur archipelago.gg.` };
}
