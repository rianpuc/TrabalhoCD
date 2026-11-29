// Proxy TCP de injeção de falhas ("caos"), escrito à mão com o módulo net.
//
// Cada LINK DIRECIONADO i -> j do cluster passa por um proxy próprio: o nó i
// conecta no proxy, que repassa os bytes ao nó j (e as respostas de volta).
// Assim dá para estragar a comunicação entre dois nós sem Docker e sem
// privilégios de administrador (funciona no Windows):
//
//   setDelay(ms) -> atraso fixo em cada pedaço de dados, nos dois sentidos;
//   freeze()     -> "buraco negro": a conexão continua aberta, mas nada passa.
//                   É o caso do nó travado/partição: sem prazo (deadline), a
//                   chamada gRPC ficaria pendurada para sempre;
//   unfreeze()   -> volta a passar; o que estava retido é entregue (como a
//                   retransmissão do TCP faria);
//   cut()        -> derruba as conexões e recusa novas (cabo desconectado);
//   heal()       -> desfaz tudo.
//
// Se a ponta que enviou morre enquanto o link está congelado, os dados retidos
// são descartados (o kernel dela não vai mais retransmitir).

import net from 'node:net';

export class LinkProxy {
  /**
   * @param {object} opts
   * @param {number} opts.listenPort  porta onde o nó de origem conecta.
   * @param {number} opts.targetPort  porta gRPC do nó de destino.
   * @param {string} [opts.host]
   * @param {string} [opts.name]      ex.: "3->1"
   */
  constructor({ listenPort, targetPort, host = '127.0.0.1', name = '' }) {
    this.listenPort = listenPort;
    this.targetPort = targetPort;
    this.host = host;
    this.name = name || `${listenPort}->${targetPort}`;
    this.delayMs = 0;
    this.frozen = false;
    this.isCut = false;
    this._sockets = new Set();
    this._flushers = new Set();
    this._server = null;
  }

  listen() {
    this._server = net.createServer((client) => this._onConnection(client));
    return new Promise((resolve, reject) => {
      this._server.once('error', reject);
      this._server.listen(this.listenPort, this.host, () => resolve(this));
    });
  }

  setDelay(ms) {
    this.delayMs = Math.max(0, ms);
  }

  freeze() {
    this.frozen = true;
  }

  unfreeze() {
    this.frozen = false;
    for (const flush of this._flushers) flush();
  }

  cut() {
    this.isCut = true;
    for (const s of this._sockets) s.destroy();
  }

  heal() {
    this.isCut = false;
    this.delayMs = 0;
    this.unfreeze();
  }

  close() {
    this.cut();
    return new Promise((resolve) => (this._server ? this._server.close(() => resolve()) : resolve()));
  }

  _onConnection(client) {
    if (this.isCut) {
      client.destroy();
      return;
    }
    const upstream = net.connect(this.targetPort, this.host);
    // Sem Nagle: senão o atraso artificial se soma ao "ACK atrasado" do TCP
    // (200 ms no Windows) e o proxy mediria a si mesmo, não a rede simulada.
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    this._sockets.add(client);
    this._sockets.add(upstream);
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
      this._sockets.delete(client);
      this._sockets.delete(upstream);
    };
    client.on('error', closeBoth);
    upstream.on('error', closeBoth);
    this._pipe(client, upstream, closeBoth);
    this._pipe(upstream, client, closeBoth);
  }

  /** Atraso médio efetivamente aplicado (ms) desde o último reset. */
  measuredDelay() {
    return this._delayN ? this._delaySum / this._delayN : 0;
  }

  resetStats() {
    this._delaySum = 0;
    this._delayN = 0;
  }

  /**
   * Copia src -> dst respeitando atraso e congelamento, sem reordenar.
   *
   * Precisão do atraso: no Windows o setTimeout tem resolução de ~15,6 ms
   * (setTimeout(5) dispara em ~15 ms). Por isso o timer só é usado para
   * esperas longas; perto do prazo, a espera é feita com setImmediate, que
   * volta ao laço de eventos a cada volta (sem bloquear o I/O).
   */
  _pipe(src, dst, closeBoth) {
    const queue = []; // { chunk, at, arrived } — horários em performance.now()
    let scheduled = false;
    let srcClosed = false;
    const COARSE_MS = 20;

    const schedule = () => {
      if (scheduled || !queue.length || this.frozen) return;
      scheduled = true;
      const wait = queue[0].at - performance.now();
      if (wait > COARSE_MS) setTimeout(run, wait - COARSE_MS);
      else setImmediate(run);
    };
    const run = () => {
      scheduled = false;
      flush();
    };
    const flush = () => {
      if (this.frozen) return;
      const now = performance.now();
      while (queue.length && queue[0].at <= now) {
        const item = queue.shift();
        if (!dst.destroyed) dst.write(item.chunk);
        this._delaySum = (this._delaySum ?? 0) + (now - item.arrived);
        this._delayN = (this._delayN ?? 0) + 1;
      }
      if (queue.length) schedule();
      else if (srcClosed) {
        this._flushers.delete(flush);
        closeBoth();
      }
    };
    this._flushers.add(flush);

    src.on('data', (chunk) => {
      const arrived = performance.now();
      queue.push({ chunk, at: arrived + this.delayMs, arrived });
      if (this.delayMs === 0 && queue.length === 1) flush();
      else schedule();
    });
    src.on('close', () => {
      srcClosed = true;
      if (this.frozen) {
        // A origem morreu com dados retidos: eles nunca chegam.
        queue.length = 0;
        this._flushers.delete(flush);
        closeBoth();
        return;
      }
      flush();
    });
  }
}
