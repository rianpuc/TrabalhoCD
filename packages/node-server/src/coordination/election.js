// Eleição de líder — algoritmo do Valentão (Bully) — frente C (Coordenação).
// Implementação MANUAL (requisito da matéria: sem biblioteca de eleição).
// Ver docs/03-requisitos-distribuidos.md item 3.
//
// Esta classe contém APENAS a lógica do algoritmo. O transporte (gRPC) é
// injetado via callbacks, para não invadir a frente de Transporte (grpc/).
//
// Ideia do Bully:
//  - Cada nó tem um id numérico. Vence a eleição o MAIOR id vivo.
//  - Quando um nó percebe que o líder caiu, ele manda Election para todos
//    com id MAIOR que o seu.
//      * Se ninguém maior responde (dentro de um timeout) -> ele se declara
//        líder e anuncia Coordinator para todos.
//      * Se alguém maior responde (OK), ele desiste e espera o anúncio de
//        Coordinator; se o anúncio não vier a tempo, recomeça a eleição.
//  - Ao receber Election de um id MENOR: responde OK e inicia a própria eleição.
//  - Ao receber Coordinator(id): registra `id` como líder.

const DEFAULT_ELECTION_TIMEOUT = 1500; // ms p/ esperar resposta de alguém maior
const DEFAULT_COORDINATOR_TIMEOUT = 3000; // ms p/ esperar o anúncio do novo líder

export class BullyElection {
  /**
   * @param {object}   opts
   * @param {number}   opts.nodeId          id numérico deste nó.
   * @param {number[]} opts.peerIds         ids numéricos dos OUTROS nós.
   * @param {object}   [opts.transport]     callbacks de transporte (injetados):
   *   @param {(toId:number)=>Promise<boolean>} transport.sendElection
   *          envia Election ao nó `toId`; resolve `true` se recebeu OK.
   *   @param {(toId:number)=>Promise<void>}    transport.sendCoordinator
   *          anuncia que ESTE nó é o líder ao nó `toId`.
   * @param {(leaderId:number)=>void} [opts.onLeaderChange] notificação de novo líder.
   * @param {object}   [opts.timeouts]      { election, coordinator } em ms.
   * @param {()=>number} [opts.now]         relógio injetável (testes).
   */
  constructor({
    nodeId,
    peerIds = [],
    transport = {},
    onLeaderChange = () => {},
    timeouts = {},
    now = () => Date.now(),
  }) {
    this.nodeId = nodeId;
    this.peerIds = [...peerIds];
    this.transport = transport;
    this.onLeaderChange = onLeaderChange;
    this.now = now;

    this.electionTimeout = timeouts.election ?? DEFAULT_ELECTION_TIMEOUT;
    this.coordinatorTimeout = timeouts.coordinator ?? DEFAULT_COORDINATOR_TIMEOUT;

    this.leaderId = null;
    this.state = 'idle'; // idle | electing | waiting-coordinator | leader | follower
    // Promessa da eleição em andamento (evita eleições concorrentes neste nó).
    this._inflight = null;
  }

  /** Ids de peers com id MAIOR que o deste nó (os "valentões"). */
  higherPeers() {
    return this.peerIds.filter((id) => id > this.nodeId);
  }

  isLeader() {
    return this.leaderId === this.nodeId;
  }

  /**
   * Inicia uma eleição (chamada pelo detector de falha quando o líder cai,
   * ou no bootstrap). Reentrante: se já há uma eleição em curso, devolve a
   * mesma promessa.
   * @returns {Promise<number>} resolve com o id do líder eleito.
   */
  startElection() {
    if (this._inflight) return this._inflight;
    this._inflight = this._runElection().finally(() => {
      this._inflight = null;
    });
    return this._inflight;
  }

  async _runElection() {
    const higher = this.higherPeers();

    // Caso base: sou o maior id conhecido -> venço imediatamente.
    if (higher.length === 0) {
      await this._becomeLeader();
      return this.nodeId;
    }

    this.state = 'electing';

    // Envia Election a todos os ids maiores, em paralelo, com timeout.
    const results = await Promise.all(
      higher.map((id) => this._sendElectionWithTimeout(id)),
    );
    const someoneHigherAlive = results.some((ok) => ok === true);

    if (!someoneHigherAlive) {
      // Ninguém maior respondeu -> eu venço.
      await this._becomeLeader();
      return this.nodeId;
    }

    // Alguém maior está vivo e vai assumir. Espero o anúncio Coordinator.
    this.state = 'waiting-coordinator';
    const announced = await this._waitForCoordinator();
    if (announced) return this.leaderId;

    // Timeout esperando o Coordinator (o "maior" pode ter caído no meio) ->
    // recomeça a eleição.
    return this._runElection();
  }

  async _sendElectionWithTimeout(toId) {
    if (typeof this.transport.sendElection !== 'function') return false;
    try {
      return await this._withTimeout(
        Promise.resolve(this.transport.sendElection(toId)),
        this.electionTimeout,
        false,
      );
    } catch {
      return false; // nó inalcançável conta como "não respondeu".
    }
  }

  /**
   * Resolve `true` quando onCoordinator() for chamado com um líder de id
   * maior/igual dentro do timeout; `false` se estourar o tempo.
   */
  _waitForCoordinator() {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this._coordinatorWaiter = null;
        resolve(false);
      }, this.coordinatorTimeout);

      this._coordinatorWaiter = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._coordinatorWaiter = null;
        resolve(true);
      };
    });
  }

  async _becomeLeader() {
    this._setLeader(this.nodeId);
    this.state = 'leader';
    // Anuncia a todos os peers que ESTE nó é o novo coordenador.
    if (typeof this.transport.sendCoordinator === 'function') {
      await Promise.all(
        this.peerIds.map((id) =>
          Promise.resolve(this.transport.sendCoordinator(id)).catch(() => {}),
        ),
      );
    }
  }

  // ---- Handlers de mensagens recebidas (chamados pela camada gRPC) ----

  /**
   * Recebeu Election de `fromId`.
   * Regra do Bully: se MEU id é maior, respondo OK (assumo o controle) e inicio
   * minha própria eleição; o nó menor desiste.
   * @returns {boolean} `true` = "OK, eu assumo" (resposta ao remetente).
   */
  onElection(fromId) {
    if (fromId < this.nodeId) {
      // Sou maior: respondo OK e começo minha eleição (sem aguardar aqui).
      this.startElection();
      return true;
    }
    // Remetente é maior ou igual: deixo ele seguir (sem OK bloqueante).
    return false;
  }

  /** Recebeu Coordinator(id): registra o novo líder. */
  onCoordinator(leaderId) {
    this._setLeader(leaderId);
    this.state = leaderId === this.nodeId ? 'leader' : 'follower';
    if (this._coordinatorWaiter) this._coordinatorWaiter();
  }

  _setLeader(leaderId) {
    const changed = this.leaderId !== leaderId;
    this.leaderId = leaderId;
    if (changed) this.onLeaderChange(leaderId);
  }

  // ---- utilitário ----

  /** Resolve a promessa `p`, ou `fallback` se demorar mais que `ms`. */
  _withTimeout(p, ms, fallback) {
    return new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        resolve(fallback);
      }, ms);
      p.then(
        (v) => {
          if (done) return;
          done = true;
          clearTimeout(t);
          resolve(v);
        },
        () => {
          if (done) return;
          done = true;
          clearTimeout(t);
          resolve(fallback);
        },
      );
    });
  }
}
