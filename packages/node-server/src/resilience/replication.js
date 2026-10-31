// Detecção de falha (heartbeat) + replicação de estado — frente D (Resiliência).
// Implementação MANUAL (requisito da matéria). Ver docs/03-requisitos-distribuidos.md
// itens 5 e 6.
//
// Assim como em coordination/, estas classes contêm APENAS a lógica. O
// transporte (gRPC) é injetado via callbacks, para não invadir a frente de
// Transporte (grpc/).

const DEFAULT_HEARTBEAT_INTERVAL = 1000; // ms entre heartbeats enviados
const DEFAULT_HEARTBEAT_TIMEOUT = 3000; // ms sem notícia do líder -> morto

// ---------------------------------------------------------------------------
// FailureDetector — heartbeats periódicos + timeout.
// ---------------------------------------------------------------------------
//
// Ideia:
//  - A cada `interval` ms, o nó envia Heartbeat a todos os peers.
//  - Todo contato bem-sucedido com um peer (Ack do heartbeat que enviamos, ou
//    heartbeat recebido dele) atualiza `lastSeen[peer]`.
//  - Se o LÍDER atual (diferente de mim) ficar mais de `timeout` ms sem dar
//    notícia, ele é considerado morto -> onLeaderDown() (dispara eleição Bully).
//  - O alarme dispara UMA vez por líder; volta a armar quando um novo líder é
//    registrado (ou o mesmo volta a responder).
//  - Detecção não é perfeita: um nó lento pode parecer morto (ver glossário).

export class FailureDetector {
  /**
   * @param {object}   opts
   * @param {number}   opts.nodeId          id numérico deste nó.
   * @param {number[]} opts.peerIds         ids numéricos dos OUTROS nós.
   * @param {object}   [opts.transport]     callbacks de transporte (injetados):
   *   @param {(toId:number, msg:object)=>Promise<boolean>} transport.sendHeartbeat
   *          envia HeartbeatMsg ao nó `toId`; resolve `true` se recebeu Ack.
   * @param {()=>number|null} opts.getLeaderId  id do líder atual (ex.: election.leaderId).
   * @param {()=>void} [opts.onLeaderDown]  callback quando o líder é dado como morto.
   * @param {(id:number)=>void} [opts.onPeerDown] notificação de peer caído.
   * @param {(id:number)=>void} [opts.onPeerUp]   notificação de peer (re)visto.
   * @param {LamportClock} [opts.clock]     relógio de Lamport (carimba heartbeats).
   * @param {object}   [opts.timeouts]      { interval, timeout } em ms.
   * @param {()=>number} [opts.now]         relógio físico injetável (testes).
   */
  constructor({
    nodeId,
    peerIds = [],
    transport = {},
    getLeaderId = () => null,
    onLeaderDown = () => {},
    onPeerDown = () => {},
    onPeerUp = () => {},
    clock = null,
    timeouts = {},
    now = () => Date.now(),
  }) {
    this.nodeId = nodeId;
    this.peerIds = [...peerIds];
    this.transport = transport;
    this.getLeaderId = getLeaderId;
    this.onLeaderDown = onLeaderDown;
    this.onPeerDown = onPeerDown;
    this.onPeerUp = onPeerUp;
    this.clock = clock;
    this.now = now;

    this.interval = timeouts.interval ?? DEFAULT_HEARTBEAT_INTERVAL;
    this.timeout = timeouts.timeout ?? DEFAULT_HEARTBEAT_TIMEOUT;

    // Começa "visto agora" para dar ao cluster o tempo de um timeout no boot.
    const t0 = this.now();
    this.lastSeen = new Map(this.peerIds.map((id) => [id, t0]));
    this.alive = new Set(this.peerIds);
    this._alarmedLeader = null; // líder para o qual já disparamos onLeaderDown
    this._timer = null;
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

  isAlive(id) {
    return this.alive.has(id);
  }

  /** Uma rodada: envia heartbeats a todos os peers e depois verifica timeouts. */
  async beat() {
    const leaderId = this.getLeaderId();
    await Promise.all(
      this.peerIds.map(async (id) => {
        if (typeof this.transport.sendHeartbeat !== 'function') return;
        const msg = {
          nodeId: this.nodeId,
          isLeader: leaderId === this.nodeId,
          lamport: this.clock ? this.clock.tick() : 0,
        };
        try {
          const ok = await this.transport.sendHeartbeat(id, msg);
          if (ok) this._markSeen(id);
        } catch {
          // peer inalcançável: apenas não atualiza lastSeen.
        }
      }),
    );
    this.check();
  }

  /**
   * Handler de Heartbeat recebido (chamado pela camada gRPC).
   * @param {{nodeId:number, isLeader?:boolean, lamport?:number}} msg
   * @returns {boolean} Ack.
   */
  onHeartbeat(msg = {}) {
    if (this.clock && msg.lamport != null) this.clock.update(msg.lamport);
    this._markSeen(Number(msg.nodeId));
    return true;
  }

  /** Verifica timeouts; dispara callbacks de queda. */
  check() {
    const t = this.now();
    for (const id of this.peerIds) {
      const silentFor = t - (this.lastSeen.get(id) ?? 0);
      if (silentFor > this.timeout && this.alive.has(id)) {
        this.alive.delete(id);
        this.onPeerDown(id);
      }
    }

    const leaderId = this.getLeaderId();
    if (leaderId == null || leaderId === this.nodeId) return;
    if (!this.alive.has(leaderId) && this._alarmedLeader !== leaderId) {
      this._alarmedLeader = leaderId;
      this.onLeaderDown(leaderId);
    }
  }

  _markSeen(id) {
    if (!this.lastSeen.has(id)) return; // id desconhecido: ignora
    this.lastSeen.set(id, this.now());
    if (!this.alive.has(id)) {
      this.alive.add(id);
      this.onPeerUp(id);
    }
    // O líder voltou a responder: rearma o alarme para ele.
    if (this._alarmedLeader === id) this._alarmedLeader = null;
  }
}

// ---------------------------------------------------------------------------
// StateReplicator — replicação primário-backup do GameState.
// ---------------------------------------------------------------------------
//
// Ideia:
//  - No LÍDER (primário): após cada mutação, replicate(state) carimba o estado
//    com Lamport + leaderId e chama ReplicateState em todas as réplicas.
//  - Nas RÉPLICAS (backups): onReplicateState(state) guarda a cópia mais
//    recente. Estados com Lamport menor que o último aplicado são descartados
//    (mensagem atrasada/fora de ordem), garantindo que a réplica nunca regride.
//  - Se o líder cair, a réplica promovida continua a partida a partir de
//    latest() — o ponto exato da última jogada confirmada.
//  - Reintegração: um nó que volta recebe o estado completo na próxima
//    replicação (cada ReplicateState carrega o GameState inteiro).

export class StateReplicator {
  /**
   * @param {object}   opts
   * @param {number}   opts.nodeId
   * @param {number[]} opts.peerIds
   * @param {object}   [opts.transport]
   *   @param {(toId:number, state:object)=>Promise<boolean>} transport.sendReplicate
   *          envia GameState ao nó `toId`; resolve `true` se recebeu Ack ok.
   * @param {LamportClock} [opts.clock]
   * @param {(id:number)=>boolean} [opts.isAlive] filtra peers (ex.: detector.isAlive).
   * @param {(state:object)=>void} [opts.onApply] chamado quando uma réplica aplica estado.
   * @param {number}   [opts.timeout]       ms máx. esperando cada Ack.
   */
  constructor({
    nodeId,
    peerIds = [],
    transport = {},
    clock = null,
    isAlive = () => true,
    onApply = () => {},
    timeout = 1000,
  }) {
    this.nodeId = nodeId;
    this.peerIds = [...peerIds];
    this.transport = transport;
    this.clock = clock;
    this.isAlive = isAlive;
    this.onApply = onApply;
    this.timeout = timeout;

    this._latest = null; // último GameState conhecido (primário ou backup)
    this._behind = new Set(); // réplicas que não confirmaram o último estado
  }

  /** A réplica `id` ficou sem o último estado (falhou/estava fora)? */
  isBehind(id) {
    return this._behind.has(id);
  }

  /**
   * LÍDER: reenvia o último estado a uma réplica que ficou para trás (ex.:
   * nó que voltou após falha). Chamado quando ela volta a responder heartbeat.
   * @returns {Promise<boolean>} `true` se a réplica confirmou.
   */
  async syncPeer(id) {
    if (!this._latest) return false;
    const ok = await this._sendWithTimeout(id, this._latest);
    if (ok) this._behind.delete(id);
    return ok;
  }

  /** Último estado conhecido (usado pelo novo líder para retomar a partida). */
  latest() {
    return this._latest;
  }

  /**
   * LÍDER: replica `state` para as réplicas vivas.
   * @returns {Promise<{acked:number[], failed:number[], state:object}>}
   */
  async replicate(state) {
    const stamped = {
      ...state,
      lamport: this.clock ? this.clock.tick() : (state.lamport ?? 0),
      leaderId: String(this.nodeId),
    };
    this._latest = stamped;

    const targets = this.peerIds.filter((id) => this.isAlive(id));
    const acked = [];
    const failed = [];
    // Quem está morto fica "para trás" até ser ressincronizado.
    for (const id of this.peerIds) if (!targets.includes(id)) this._behind.add(id);
    await Promise.all(
      targets.map(async (id) => {
        const ok = await this._sendWithTimeout(id, stamped);
        (ok ? acked : failed).push(id);
        if (ok) this._behind.delete(id);
        else this._behind.add(id);
      }),
    );
    return { acked, failed, state: stamped };
  }

  /**
   * RÉPLICA: handler de ReplicateState recebido (chamado pela camada gRPC).
   * @returns {{ok:boolean, message:string}} Ack.
   */
  onReplicateState(state = {}) {
    const incoming = Number(state.lamport) || 0;
    if (this.clock) this.clock.update(incoming);

    const current = this._latest ? Number(this._latest.lamport) || 0 : -1;
    if (incoming < current) {
      return { ok: false, message: `estado obsoleto (${incoming} < ${current})` };
    }
    this._latest = state;
    this.onApply(state);
    return { ok: true, message: 'replicado' };
  }

  async _sendWithTimeout(id, state) {
    if (typeof this.transport.sendReplicate !== 'function') return false;
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), this.timeout);
      Promise.resolve()
        .then(() => this.transport.sendReplicate(id, state))
        .then(
          (ok) => { clearTimeout(t); resolve(Boolean(ok)); },
          () => { clearTimeout(t); resolve(false); },
        );
    });
  }
}
