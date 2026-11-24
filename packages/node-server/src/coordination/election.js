// Eleição de líder pelo algoritmo do Valentão (Bully), feito à mão.
// Ver docs/03-requisitos-distribuidos.md item 3.
//
// Só a lógica mora aqui; o transporte (gRPC) entra por callbacks, pra não
// invadir a camada de transporte.
//
// Resumo do Bully: cada nó tem um id numérico e vence o maior id vivo.
//  - Ao achar que o líder caiu, manda Election pra todos de id MAIOR.
//      * ninguém maior responde no timeout -> ele se declara líder e anuncia
//        Coordinator pra todos.
//      * alguém maior responde (OK) -> ele desiste e espera o Coordinator; se
//        não vier a tempo, recomeça.
//  - Recebeu Election de um id MENOR: responde OK e abre a própria eleição.
//  - Recebeu Coordinator(id): registra `id` como líder.
//
// Entrega 2 — ÉPOCA (term), para tolerar falhas sem dois líderes valendo:
//  - Cada nó guarda a maior época que já viu. Quem vence uma eleição passa a
//    liderar a época `term + 1` e a anuncia no Coordinator.
//  - Toda mensagem entre nós carrega a época do remetente. Ao ver uma época
//    maior que a sua, o nó a adota; se ele era líder, deixa de ser (um líder
//    que ficou isolado e voltou descobre que caducou).
//  - Coordinator de época menor que a conhecida é recusado. Na mesma época,
//    vale o de maior id (desempate determinístico).
//  - O envio do Coordinator também tem prazo: um peer travado não pode deixar
//    a eleição pendurada (falha da Entrega 1, corrigida).

const DEFAULT_ELECTION_TIMEOUT = 1500; // ms esperando resposta de alguém maior
const DEFAULT_COORDINATOR_TIMEOUT = 3000; // ms esperando o anúncio do novo líder
const DEFAULT_ANNOUNCE_TIMEOUT = 1000; // ms máx. por envio de Coordinator

export class BullyElection {
  /**
   * @param {object}   opts
   * @param {number}   opts.nodeId          id deste nó.
   * @param {number[]} opts.peerIds         ids dos outros nós.
   * @param {object}   [opts.transport]     callbacks { sendElection(id, term), sendCoordinator(id, term) }.
   * @param {(leaderId:number|null, term:number)=>void} [opts.onLeaderChange]
   *        `null` = este nó deixou de ser líder (viu época maior).
   * @param {object}   [opts.timeouts]      { election, coordinator, announce } em ms.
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
    this.announceTimeout = timeouts.announce ?? DEFAULT_ANNOUNCE_TIMEOUT;

    this.leaderId = null;
    this.term = 0; // maior época conhecida
    this.state = 'idle'; // idle | electing | waiting-coordinator | leader | follower
    // Promessa da eleição em andamento (evita eleições concorrentes neste nó).
    this._inflight = null;
    this._coordinatorWaiter = null;
    this._announcedDuring = null;
  }

  /** Ids de peers com id MAIOR que o deste nó (os "valentões"). */
  higherPeers() {
    return this.peerIds.filter((id) => id > this.nodeId);
  }

  isLeader() {
    return this.leaderId === this.nodeId;
  }

  isElecting() {
    return this._inflight !== null;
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

  /**
   * Viu a época `term` numa mensagem. Se for maior que a conhecida, adota; se
   * este nó era líder, deixa de ser (fencing).
   * @returns {boolean} `true` se a época era nova.
   */
  observeTerm(term) {
    const t = Number(term) || 0;
    if (t <= this.term) return false;
    this.term = t;
    if (this.isLeader()) {
      this.leaderId = null;
      this.state = 'follower';
      this.onLeaderChange(null, t);
    }
    return true;
  }

  async _runElection() {
    const higher = this.higherPeers();

    // Caso base: sou o maior id conhecido -> venço imediatamente.
    if (higher.length === 0) {
      await this._becomeLeader();
      return this.nodeId;
    }

    this.state = 'electing';
    // Anúncio de um líder maior que chegue DURANTE esta eleição. Correção de
    // uma corrida da Entrega 1: o maior pode vencer e anunciar antes de a
    // resposta OK dele chegar aqui; sem guardar isso, o anúncio se perdia, o
    // nó esperava o timeout e repetia a eleição em laço.
    this._announcedDuring = null;

    // Envia Election a todos os ids maiores, em paralelo, com timeout.
    const results = await Promise.all(higher.map((id) => this._sendElectionWithTimeout(id)));
    const someoneHigherAlive = results.some((ok) => ok === true);

    if (this._announcedDuring != null && this._announcedDuring > this.nodeId && this.leaderId === this._announcedDuring) {
      this._announcedDuring = null;
      return this.leaderId; // o maior já assumiu e avisou
    }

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
    return this._withTimeout(
      Promise.resolve().then(() => this.transport.sendElection(toId, this.term)),
      this.electionTimeout,
      false, // nó inalcançável ou lento conta como "não respondeu".
    );
  }

  /**
   * Resolve `true` quando onCoordinator() for chamado dentro do timeout;
   * `false` se estourar o tempo.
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
    // Nova liderança = nova época. Se já era líder (re-eleição pedida por um
    // nó menor), só reanuncia a época atual.
    if (!this.isLeader()) this.term += 1;
    this._setLeader(this.nodeId);
    this.state = 'leader';
    // Anuncia a todos os peers que ESTE nó é o novo coordenador, com prazo.
    if (typeof this.transport.sendCoordinator === 'function') {
      const term = this.term;
      await Promise.all(
        this.peerIds.map((id) =>
          this._withTimeout(
            Promise.resolve().then(() => this.transport.sendCoordinator(id, term)),
            this.announceTimeout,
            undefined,
          ),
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
  onElection(fromId, term) {
    this.observeTerm(term);
    if (fromId < this.nodeId) {
      // Sou maior: respondo OK e começo minha eleição (sem aguardar aqui).
      this.startElection();
      return true;
    }
    // Remetente é maior ou igual: deixo ele seguir (sem OK bloqueante).
    return false;
  }

  /**
   * Recebeu Coordinator(id, term): registra o novo líder.
   * @returns {boolean} `false` se o anúncio é de uma época antiga (recusado).
   */
  onCoordinator(leaderId, term) {
    const id = Number(leaderId);
    const t = term == null ? this.term : Number(term) || 0;
    if (t < this.term) return false; // líder de época antiga: recusa
    if (t === this.term && this.leaderId != null && this.leaderId !== id && id < this.leaderId) {
      return false; // mesma época, dois anúncios: vale o maior id
    }
    if (t > this.term) {
      this.term = t;
    }
    this._setLeader(id);
    this.state = id === this.nodeId ? 'leader' : 'follower';
    if (this._inflight) this._announcedDuring = id;
    if (this._coordinatorWaiter) this._coordinatorWaiter();
    return true;
  }

  _setLeader(leaderId) {
    const changed = this.leaderId !== leaderId;
    this.leaderId = leaderId;
    if (changed) this.onLeaderChange(leaderId, this.term);
  }

  // ---- utilitário ----

  /** Resolve a promessa `p`, ou `fallback` se demorar mais que `ms` ou falhar. */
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
