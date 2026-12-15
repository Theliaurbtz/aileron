// Le serveur que le client BizHawk d'Archipelago trouve à la place de BizHawk : TCP sur 127.0.0.1, ports 43055 à 43059
// (le premier libre, comme le script Lua), une requête JSON par ligne, une réponse par ligne.
// Ce module ne connaît pas l'émulateur : `answer(line)` (une promesse) donne la réponse, la page du jeu la calcule.
import { createServer } from 'node:net';
import { EventEmitter } from 'node:events';

export const PORT_FIRST = 43055;
export const PORT_LAST = 43059;

export class ApServer extends EventEmitter {
  /**
   * @param {object} o
   * @param {(line: string) => Promise<string>} o.answer
   * @param {() => void} [o.idle] appelé quand le client se tait (> 1 s) ou part : pour lever un LOCK oublié
   */
  constructor({ answer, idle = () => {}, host = '127.0.0.1', ports = [PORT_FIRST, PORT_LAST] }) {
    super();
    this.answer = answer;
    this.idle = idle;
    this.host = host;
    this.ports = ports;
    this.server = null;
    this.port = 0;
    this.client = null;
    this.lastMessage = 0;
    this.idleTimer = null;
  }

  get connected() {
    return !!this.client;
  }

  status() {
    return { listening: !!this.server, port: this.port, connected: this.connected, lastMessage: this.lastMessage };
  }

  async start() {
    if (this.server) return this.port;
    for (let port = this.ports[0]; port <= this.ports[1]; port++) {
      const srv = createServer((sock) => this.accept(sock));
      const ok = await new Promise((resolve) => {
        srv.once('error', () => resolve(false));
        srv.listen(port, this.host, () => resolve(true));
      });
      if (ok) {
        this.server = srv;
        this.port = port;
        srv.on('error', (e) => this.emit('error', e));
        this.emit('status', this.status());
        return port;
      }
      srv.close();
    }
    throw new Error(`Les ports ${this.ports[0]} à ${this.ports[1]} sont tous pris (BizHawk avec le script d'Archipelago est peut-être ouvert).`);
  }

  stop() {
    clearInterval(this.idleTimer);
    this.idleTimer = null;
    this.client?.destroy();
    this.client = null;
    this.server?.close();
    this.server = null;
    this.port = 0;
    this.emit('status', this.status());
  }

  accept(sock) {
    // un seul client à la fois, comme le script Lua (il ferme son serveur une fois connecté)
    if (this.client) {
      sock.destroy();
      return;
    }
    this.client = sock;
    sock.setNoDelay(true);
    this.lastMessage = Date.now();
    this.emit('status', this.status());
    let buf = '';
    let chain = Promise.resolve();
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (!line) continue;
        this.lastMessage = Date.now();
        // une réponse à la fois, dans l'ordre
        chain = chain.then(async () => {
          let out;
          try {
            out = await this.answer(line);
          } catch (e) {
            out = JSON.stringify([{ type: 'ERROR', err: String(e?.message || e) }]);
          }
          if (!sock.destroyed) sock.write(`${out}\n`);
        });
      }
      if (buf.length > 4 << 20) sock.destroy(); // (pas un client d'Archipelago)
    });
    const gone = () => {
      if (this.client !== sock) return;
      this.client = null;
      this.idle();
      this.emit('status', this.status());
    };
    sock.on('close', gone);
    sock.on('error', gone);
    clearInterval(this.idleTimer);
    this.idleTimer = setInterval(() => {
      if (this.client && Date.now() - this.lastMessage > 1000) this.idle();
    }, 500);
  }
}
