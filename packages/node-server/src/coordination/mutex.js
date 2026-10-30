// Exclusão mútua distribuída — frente C (Coordenação).
// Implementação MANUAL (requisito da matéria). Ver docs/03 item 4.
//
// Oferecemos DUAS estratégias, conforme o doc recomenda:
//
//  (1) LeaderSerializer — simples e suficiente para o prazo: o LÍDER é dono
//      da seção crítica (o "direito de jogar a vez"). Todas as mutações do
//      estado passam por uma FILA ÚNICA, garantindo que só um evento altere
//      o estado por vez. A ordem de atendimento respeita o relógio de Lamport
//      (ordem total, com desempate por nodeId).
//
//  (2) RicartAgrawala — algoritmo clássico distribuído (a "esticada" que
//      pontua mais): cada nó pede permissão a todos os outros antes de entrar
//      na seção crítica; entra quando recebe REPLY de todos. Também usa Lamport.
//
// Ambas são lógica pura: o transporte (gRPC) é injetado por callback.

import { compareEvents } from './lamport.js';

// ---------------------------------------------------------------------------
// (1) Serialização no líder — fila única de mutações.
// ---------------------------------------------------------------------------

export class LeaderSerializer {
  /**
   * @param {LamportClock} clock  relógio de Lamport do líder.
   */
  constructor(clock) {
    this.clock = clock;
    this._queue = []; // itens { event, task, resolve, reject }
    this._running = false;
    this._drainScheduled = false;
  }

  /**
   * Enfileira uma mutação para execução serializada.
   * @param {object}   event  { lamport, nodeId, playerId? } — usado p/ ordenar.
   * @param {()=>any}  task   função (possivelmente async) que aplica a mutação.
   * @returns {Promise<any>}  resolve com o retorno de `task`.
   */
  enqueue(event, task) {
    return new Promise((resolve, reject) => {
      this._queue.push({ event, task, resolve, reject });
      // Mantém a fila ordenada pela regra de ordem total de Lamport.
      this._queue.sort((a, b) => compareEvents(a.event, b.event));
      // Adia o início do dreno por uma microtask: itens enfileirados no mesmo
      // "tick" são reordenados juntos antes de a execução começar. Depois que
      // o dreno arranca, novos itens entram na fila já ordenada e são
      // atendidos em seguida (ninguém fura a execução em andamento).
      this._scheduleDrain();
    });
  }

  _scheduleDrain() {
    if (this._running || this._drainScheduled) return;
    this._drainScheduled = true;
    queueMicrotask(() => {
      this._drainScheduled = false;
      this._drain();
    });
  }

  async _drain() {
    if (this._running) return;
    this._running = true;
    try {
      while (this._queue.length > 0) {
        const { task, resolve, reject } = this._queue.shift();
        try {
          const result = await task();
          resolve(result);
        } catch (err) {
          reject(err);
        }
      }
    } finally {
      this._running = false;
    }
  }

  get pending() {
    return this._queue.length;
  }
}

// ---------------------------------------------------------------------------
// (2) Ricart–Agrawala — exclusão mútua distribuída baseada em permissões.
// ---------------------------------------------------------------------------
//
// Estados por nó:
//  - RELEASED: fora da seção crítica, sem interesse.
//  - WANTED:   quer entrar; enviou REQUEST a todos e aguarda REPLY de todos.
//  - HELD:     dentro da seção crítica.
//
// Regras:
//  - Ao querer entrar: marca WANTED, registra (ts, nodeId) do pedido, envia
//    REQUEST(ts, nodeId) a todos os peers e espera REPLY de TODOS.
//  - Ao receber REQUEST(ts_j, j):
//      * se RELEASED: responde REPLY imediatamente.
//      * se HELD: adia (coloca j na fila de adiados).
//      * se WANTED: compara (ts_j, j) com o próprio pedido; se o pedido alheio
//        tem prioridade (vem antes na ordem de Lamport), responde REPLY; senão
//        adia.
//  - Ao sair (release): responde REPLY a todos os pedidos adiados.

export const MutexState = Object.freeze({
  RELEASED: 'RELEASED',
  WANTED: 'WANTED',
  HELD: 'HELD',
});

export class RicartAgrawala {
  /**
   * @param {object} opts
   * @param {number}   opts.nodeId
   * @param {number[]} opts.peerIds
   * @param {LamportClock} opts.clock
   * @param {(toId:number, request:{lamport:number,nodeId:number})=>void} opts.sendRequest
   * @param {(toId:number)=>void} opts.sendReply
   */
  constructor({ nodeId, peerIds = [], clock, sendRequest, sendReply }) {
    this.nodeId = nodeId;
    this.peerIds = [...peerIds];
    this.clock = clock;
    this.sendRequest = sendRequest ?? (() => {});
    this.sendReply = sendReply ?? (() => {});

    this.state = MutexState.RELEASED;
    this.myRequest = null; // { lamport, nodeId } do pedido corrente.
    this._deferred = new Set(); // ids de nós cujo REPLY ficou adiado.
    this._pendingReplies = new Set(); // ids de quem ainda devo receber REPLY.
    this._enterResolve = null; // resolve da promessa de enter().
  }

  /**
   * Pede para entrar na seção crítica. Resolve quando todos os peers
   * concederem permissão (REPLY).
   * @returns {Promise<void>}
   */
  enter() {
    if (this.state !== MutexState.RELEASED) {
      return Promise.reject(
        new Error('RicartAgrawala: enter() chamado fora do estado RELEASED'),
      );
    }
    this.state = MutexState.WANTED;
    const ts = this.clock.tick();
    this.myRequest = { lamport: ts, nodeId: this.nodeId };
    this._pendingReplies = new Set(this.peerIds);

    // Sem peers -> entra direto.
    if (this._pendingReplies.size === 0) {
      this.state = MutexState.HELD;
      return Promise.resolve();
    }

    const promise = new Promise((resolve) => {
      this._enterResolve = resolve;
    });
    for (const peer of this.peerIds) {
      this.sendRequest(peer, { ...this.myRequest });
    }
    return promise;
  }

  /** Recebeu REQUEST(ts_j, j) de outro nó. */
  onRequest(fromId, request) {
    // Atualiza o relógio com o timestamp recebido.
    this.clock.update(request.lamport);
    const other = { lamport: request.lamport, nodeId: fromId };

    const grantNow =
      this.state === MutexState.RELEASED ||
      (this.state === MutexState.WANTED &&
        compareEvents(other, this.myRequest) < 0);

    if (grantNow) {
      this.sendReply(fromId);
    } else {
      // HELD, ou WANTED com prioridade minha: adia a resposta.
      this._deferred.add(fromId);
    }
  }

  /** Recebeu REPLY de `fromId`. */
  onReply(fromId) {
    if (this.state !== MutexState.WANTED) return;
    this._pendingReplies.delete(fromId);
    if (this._pendingReplies.size === 0) {
      this.state = MutexState.HELD;
      const resolve = this._enterResolve;
      this._enterResolve = null;
      if (resolve) resolve();
    }
  }

  /** Sai da seção crítica e libera os pedidos adiados. */
  release() {
    if (this.state !== MutexState.HELD) return;
    this.state = MutexState.RELEASED;
    this.myRequest = null;
    const toRelease = [...this._deferred];
    this._deferred.clear();
    for (const id of toRelease) this.sendReply(id);
  }
}
