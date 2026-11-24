// Detector de falhas por heartbeat, feito à mão.
// Ver docs/03-requisitos-distribuidos.md item 5.
//
// Protocolo:
//  - A cada `interval` ms, o nó manda Heartbeat a todos os peers. Cada envio
//    tem um prazo próprio (`rpc`): um peer travado, que aceita a conexão mas
//    não responde, NÃO pode congelar a rodada (falha da Entrega 1, corrigida).
//  - Todo contato bom (Ack do nosso heartbeat, ou heartbeat recebido dele)
//    atualiza lastSeen[peer].
//  - Cada peer passa por três estados, conforme o tempo em silêncio:
//
//        VIVO --(silêncio > suspect)--> SUSPEITO --(silêncio > timeout)--> MORTO
//          ^                                |                                |
//          +----------- qualquer contato ---+--------------------------------+
//
//    SUSPEITO só gera log (é um aviso: "pode ser só lentidão"). MORTO dispara
//    onPeerDown e, se o peer era o líder, onLeaderDown (que abre a eleição).
//  - O alarme de líder caído toca UMA vez por líder e rearma quando ele volta
//    a responder ou quando um novo líder é registrado.
//
// Limitação (inevitável em rede assíncrona): um nó só lento demais é tratado
// como morto. A época (term) na eleição/replicação impede que esse "falso
// morto", quando volta, sobrescreva o estado novo.
//
// Como na coordenação, aqui é só lógica; o transporte entra por callback.

import { withTimeout } from './retry.js';

export const DEFAULT_HEARTBEAT_INTERVAL = 1000; // ms entre heartbeats
export const DEFAULT_HEARTBEAT_TIMEOUT = 3000; // ms em silêncio -> MORTO

export const PeerStatus = Object.freeze({
  ALIVE: 'ALIVE',
  SUSPECT: 'SUSPECT',
  DEAD: 'DEAD',
});

export class FailureDetector {
  /**
   * @param {object}   opts
   * @param {number}   opts.nodeId
   * @param {number[]} opts.peerIds
   * @param {object}   [opts.transport]   { sendHeartbeat(id, msg) -> Promise<boolean> }
   * @param {()=>number|null} [opts.getLeaderId]
   * @param {()=>object} [opts.buildHeartbeat]  campos extras do heartbeat (term, version).
   * @param {(id:number, silentMs:number)=>void} [opts.onLeaderDown]
   * @param {(id:number, silentMs:number)=>void} [opts.onPeerDown]
   * @param {(id:number, silentMs:number)=>void} [opts.onPeerSuspect]
   * @param {(id:number, prev:string)=>void}     [opts.onPeerUp]   peer voltou (de SUSPEITO ou MORTO).
   * @param {LamportClock} [opts.clock]
   * @param {object}   [opts.timeouts]  { interval, timeout, suspect, rpc } em ms.
   * @param {()=>number} [opts.now]     relógio físico injetável (testes).
   */
  constructor({
    nodeId,
    peerIds = [],
    transport = {},
    getLeaderId = () => null,
    buildHeartbeat = () => ({}),
    onLeaderDown = () => {},
    onPeerDown = () => {},
    onPeerSuspect = () => {},
    onPeerUp = () => {},
    clock = null,
    timeouts = {},
    now = () => Date.now(),
  }) {
    this.nodeId = nodeId;
    this.peerIds = [...peerIds];
    this.transport = transport;
    this.getLeaderId = getLeaderId;
    this.buildHeartbeat = buildHeartbeat;
    this.onLeaderDown = onLeaderDown;
    this.onPeerDown = onPeerDown;
    this.onPeerSuspect = onPeerSuspect;
    this.onPeerUp = onPeerUp;
    this.clock = clock;
    this.now = now;

    this.interval = timeouts.interval ?? DEFAULT_HEARTBEAT_INTERVAL;
    this.timeout = timeouts.timeout ?? DEFAULT_HEARTBEAT_TIMEOUT;
    this.suspectAfter = timeouts.suspect ?? Math.floor(this.timeout / 2);
    // Prazo de cada heartbeat: menor que o intervalo, para a rodada acabar
    // antes da próxima começar.
    this.rpcTimeout = timeouts.rpc ?? Math.max(100, Math.floor(this.interval * 0.8));

    // Começa "visto agora" para dar ao cluster o tempo de um timeout no boot.
    const t0 = this.now();
    this.lastSeen = new Map(this.peerIds.map((id) => [id, t0]));
    this._status = new Map(this.peerIds.map((id) => [id, PeerStatus.ALIVE]));
    this._alarmedLeader = null; // líder para o qual já disparamos onLeaderDown
    this._timer = null;
    this._beating = false;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this.beat().catch(() => {});
    }, this.interval);
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
  }

  /** VIVO ou SUSPEITO contam como vivos (ainda recebem replicação). */
  isAlive(id) {
    return this._status.get(id) !== PeerStatus.DEAD;
  }

  status(id) {
    return this._status.get(id);
  }

  /** Ids dos peers que não estão MORTOS. */
  alivePeers() {
    return this.peerIds.filter((id) => this.isAlive(id));
  }

  /** Uma rodada: heartbeat a todos (com prazo) e depois verificação de timeouts. */
  async beat() {
    // Se a rodada anterior ainda não acabou, não empilha outra; mas os
    // timeouts são verificados mesmo assim.
    if (this._beating) {
      this.check();
      return;
    }
    this._beating = true;
    try {
      const leaderId = this.getLeaderId();
      await Promise.all(
        this.peerIds.map(async (id) => {
          if (typeof this.transport.sendHeartbeat !== 'function') return;
          const msg = {
            nodeId: this.nodeId,
            isLeader: leaderId === this.nodeId,
            lamport: this.clock ? this.clock.tick() : 0,
            ...this.buildHeartbeat(),
          };
          try {
            const ok = await withTimeout(this.transport.sendHeartbeat(id, msg), this.rpcTimeout, {
              label: `heartbeat p/ ${id}`,
            });
            if (ok) this._markSeen(id);
          } catch {
            // peer inalcançável ou lento demais: só não atualiza lastSeen.
          }
        }),
      );
    } finally {
      this._beating = false;
    }
    this.check();
  }

  /**
   * Heartbeat recebido de outro nó (chamado pela camada gRPC).
   * @param {{nodeId:number, isLeader?:boolean, lamport?:number}} msg
   * @returns {boolean} Ack.
   */
  onHeartbeat(msg = {}) {
    if (this.clock && msg.lamport != null) this.clock.update(msg.lamport);
    this._markSeen(Number(msg.nodeId));
    return true;
  }

  /** Qualquer outra mensagem bem-sucedida de `id` também prova que ele vive. */
  markSeen(id) {
    this._markSeen(Number(id));
  }

  /** Verifica timeouts e dispara os callbacks de suspeita/queda. */
  check() {
    const t = this.now();
    for (const id of this.peerIds) {
      const silentFor = t - (this.lastSeen.get(id) ?? 0);
      const st = this._status.get(id);
      if (silentFor > this.timeout && st !== PeerStatus.DEAD) {
        this._status.set(id, PeerStatus.DEAD);
        this.onPeerDown(id, silentFor);
      } else if (silentFor > this.suspectAfter && st === PeerStatus.ALIVE) {
        this._status.set(id, PeerStatus.SUSPECT);
        this.onPeerSuspect(id, silentFor);
      }
    }

    const leaderId = this.getLeaderId();
    if (leaderId == null || leaderId === this.nodeId) return;
    if (!this.isAlive(leaderId) && this._alarmedLeader !== leaderId) {
      this._alarmedLeader = leaderId;
      this.onLeaderDown(leaderId, t - (this.lastSeen.get(leaderId) ?? 0));
    }
  }

  _markSeen(id) {
    if (!this.lastSeen.has(id)) return; // id desconhecido: ignora
    this.lastSeen.set(id, this.now());
    const prev = this._status.get(id);
    if (prev !== PeerStatus.ALIVE) {
      this._status.set(id, PeerStatus.ALIVE);
      this.onPeerUp(id, prev);
    }
    // O líder voltou a responder: rearma o alarme para ele.
    if (this._alarmedLeader === id) this._alarmedLeader = null;
  }
}
