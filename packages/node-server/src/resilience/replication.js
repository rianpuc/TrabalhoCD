// Controle de réplicas (Entrega 2): primário-backup com QUÓRUM de escrita,
// época (term) + versão e recuperação do novo líder. Feito à mão.
// Ver docs/03-requisitos-distribuidos.md item 6.
//
// ---------------------------------------------------------------------------
// Modelo
// ---------------------------------------------------------------------------
// Cluster de N nós; o líder (primário) é o único que grava. Cada estado gravado
// tem uma POSIÇÃO (term, version):
//   - term (época): número do mandato do líder que gravou. Cresce a cada
//     eleição vencida (ver election.js);
//   - version: contador de commits; cresce a cada mutação.
// Duas cópias são comparadas pela posição, em ordem lexicográfica: primeiro a
// época, depois a versão. Uma réplica NUNCA troca sua cópia por outra de
// posição menor, e recusa qualquer estado de época menor que a que ela conhece
// (isso barra um líder antigo que "volta dos mortos" — fencing).
//
// Escrita (commit) — modo `quorum`, o padrão:
//   1. o líder calcula o novo estado SEM aplicá-lo ainda;
//   2. manda ReplicateState(novo estado) para as réplicas vivas, em paralelo;
//   3. espera confirmações até completar a MAIORIA do cluster (ele conta como
//      1): com N=3, basta 1 réplica confirmar;
//   4. com maioria -> o commit vale: o líder aplica, avisa os navegadores e
//      responde ao jogador. Sem maioria (timeout) -> NO_QUORUM: o líder
//      descarta o novo estado e o jogador recebe erro transitório (o retry,
//      com o mesmo actionId, tenta de novo sem duplicar).
//   Garantia: toda jogada confirmada ao jogador está em pelo menos
//   maioria(N) nós. Como duas maiorias sempre têm um nó em comum, ela
//   sobrevive à queda de até N - maioria(N) nós (1 de 3).
//
// Outros modos (para o experimento de desempenho, REPLICATION_MODE):
//   - `async`: responde sem esperar ninguém (o comportamento da Entrega 1);
//     mais rápido, mas a queda do líder logo após responder perde a jogada;
//   - `all`: espera TODAS as réplicas; a mais forte, mas qualquer nó caído
//     impede novas jogadas (perde disponibilidade).
//
// Recuperação (novo líder, antes de aceitar jogadas):
//   o Bully elege o MAIOR id vivo, que não é necessariamente o mais
//   atualizado. Por isso o novo líder pergunta a todos (FetchState) e adota a
//   cópia de maior posição. Com respostas de uma maioria, essa cópia contém
//   toda jogada já confirmada (interseção de maiorias). Depois ele grava o
//   estado com a sua época nova, alinhando as réplicas.
// ---------------------------------------------------------------------------

import { withTimeout, ErrorCode } from './retry.js';

// Compatibilidade: o detector morava neste arquivo na Entrega 1.
export { FailureDetector, PeerStatus } from './failure-detector.js';

export const ReplicationMode = Object.freeze({
  ASYNC: 'async',
  QUORUM: 'quorum',
  ALL: 'all',
});

/** Tamanho da maioria de um cluster de `n` nós. */
export function majority(n) {
  return Math.floor(n / 2) + 1;
}

/** Posição (term, version) de um estado; ausente conta como (0, 0). */
export function positionOf(state) {
  return { term: Number(state?.term) || 0, version: Number(state?.version) || 0 };
}

/** < 0 se a posição `a` é mais antiga que `b`; 0 se igual; > 0 se mais nova. */
export function comparePositions(a, b) {
  if (a.term !== b.term) return a.term - b.term;
  return a.version - b.version;
}

const fmt = (p) => `(T=${p.term}, v=${p.version})`;

export class StateReplicator {
  /**
   * @param {object}   opts
   * @param {number}   opts.nodeId
   * @param {number[]} opts.peerIds
   * @param {object}   [opts.transport]
   *   - sendReplicate(id, state) -> Promise<Ack|boolean>  envia ReplicateState.
   *   - fetchState(id)           -> Promise<GameState>    pede a cópia do nó.
   * @param {LamportClock} [opts.clock]
   * @param {(id:number)=>boolean} [opts.isAlive]  filtro do detector de falhas.
   * @param {()=>number} [opts.getTerm]            época atual (da eleição).
   * @param {(state:object, origin:string)=>void} [opts.onApply]
   *        chamado quando uma cópia nova é adotada (replicação ou recuperação).
   * @param {(term:number, fromId:number)=>void} [opts.onHigherTerm]
   *        alguém respondeu com época maior: este líder está obsoleto.
   * @param {number}   [opts.timeout=1000]  ms máx. por envio/consulta.
   * @param {'async'|'quorum'|'all'} [opts.mode='quorum']
   */
  constructor({
    nodeId,
    peerIds = [],
    transport = {},
    clock = null,
    isAlive = () => true,
    getTerm = () => 0,
    onApply = () => {},
    onHigherTerm = () => {},
    timeout = 1000,
    mode = ReplicationMode.QUORUM,
  }) {
    if (!Object.values(ReplicationMode).includes(mode)) {
      throw new Error(`REPLICATION_MODE inválido: ${mode} (use async, quorum ou all)`);
    }
    this.nodeId = nodeId;
    this.peerIds = [...peerIds];
    this.transport = transport;
    this.clock = clock;
    this.isAlive = isAlive;
    this.getTerm = getTerm;
    this.onApply = onApply;
    this.onHigherTerm = onHigherTerm;
    this.timeout = timeout;
    this.mode = mode;

    this._latest = null; //        última cópia confirmada/adotada
    this._versionCounter = 0; //   nunca reusa uma versão, mesmo após NO_QUORUM
    this._behind = new Set(); //   réplicas sem a última cópia
  }

  get clusterSize() {
    return this.peerIds.length + 1;
  }

  /** Quantas confirmações de RÉPLICAS (além do próprio líder) um commit exige. */
  requiredAcks() {
    if (this.mode === ReplicationMode.ASYNC) return 0;
    if (this.mode === ReplicationMode.ALL) return this.peerIds.length;
    return majority(this.clusterSize) - 1;
  }

  /** Última cópia conhecida (usada pelo líder novo para retomar a partida). */
  latest() {
    return this._latest;
  }

  /** Posição (term, version) da última cópia. */
  position() {
    return positionOf(this._latest);
  }

  /** A réplica `id` ficou sem a última cópia (caiu, não confirmou, atrasou)? */
  isBehind(id) {
    return this._behind.has(id);
  }

  /** LÍDER: uma réplica contou (via heartbeat) qual versão ela tem. */
  noteReplicaVersion(id, version) {
    if (!this._latest) return;
    if ((Number(version) || 0) < this.position().version) this._behind.add(id);
  }

  // =========================================================================
  // Lado do LÍDER
  // =========================================================================

  /**
   * Grava `state` no cluster (commit). Ver o protocolo no topo do arquivo.
   *
   * @param {object} state  GameState (público + engineState).
   * @param {object} [opts]
   * @param {number} [opts.term]  época do líder (padrão: getTerm()).
   * @returns {Promise<{ok:boolean, message:string, state:object, version:number,
   *           acked:number[], failed:number[], needed:number, done:Promise}>}
   */
  async replicate(state, { term } = {}) {
    const stamped = {
      ...state,
      term: term ?? this.getTerm(),
      version: this._nextVersion(),
      leaderId: String(this.nodeId),
      lamport: this.clock ? this.clock.tick() : Number(state?.lamport) || 0,
    };
    const needed = this.requiredAcks();
    const targets = this.peerIds.filter((id) => this.isAlive(id));
    for (const id of this.peerIds) if (!targets.includes(id)) this._behind.add(id);

    const acked = [];
    const failed = [];
    const base = { state: stamped, version: stamped.version, acked, failed, needed };

    // Falha rápida: nem há réplicas vivas suficientes para a maioria. Nada é
    // enviado, para nenhuma réplica guardar um estado que não vai valer.
    if (targets.length < needed) {
      return {
        ...base,
        ok: false,
        message: `${ErrorCode.NO_QUORUM}: só ${targets.length + 1}/${this.clusterSize} nós vivos, precisa de ${needed + 1}`,
        done: Promise.resolve({ acked, failed }),
      };
    }

    const sends = targets.map((id) =>
      this._sendWithTimeout(id, stamped).then((ok) => {
        (ok ? acked : failed).push(id);
        if (ok) this._behind.delete(id);
        else this._behind.add(id);
        return ok;
      }),
    );
    const done = Promise.all(sends).then(() => ({ acked, failed }));

    // Espera só até completar a maioria (não precisa esperar o mais lento).
    const ok = await new Promise((resolve) => {
      if (needed === 0) return resolve(true);
      let acks = 0;
      let settled = 0;
      for (const p of sends) {
        p.then((one) => {
          settled += 1;
          if (one) acks += 1;
          if (acks >= needed) resolve(true);
          else if (settled === sends.length) resolve(false);
        });
      }
    });

    if (!ok) {
      return {
        ...base,
        acked: [...acked],
        failed: [...failed],
        ok: false,
        message: `${ErrorCode.NO_QUORUM}: ${acked.length + 1}/${needed + 1} confirmações (falharam: ${failed.join(',') || '-'})`,
        done,
      };
    }
    this._latest = stamped;
    return { ...base, acked: [...acked], failed: [...failed], ok: true, message: `v=${stamped.version}`, done };
  }

  /**
   * LÍDER recém-eleito: consulta todos os nós e adota a cópia mais nova.
   * @returns {Promise<{ok:boolean, stale?:boolean, responders:number, needed:number,
   *           adopted:boolean, from:number, position:{term,version}, behind:number[]}>}
   */
  async recover() {
    const term = this.getTerm();
    const fetch = this.transport.fetchState;
    // Só pergunta a quem o detector não deu como morto: um nó travado custaria
    // o prazo inteiro. A garantia vem de ouvir uma MAIORIA, não todos.
    const replies = (
      await Promise.all(
        this.peerIds.filter((id) => this.isAlive(id)).map((id) =>
          typeof fetch === 'function'
            ? withTimeout(Promise.resolve().then(() => fetch(id)), this.timeout, { fallback: null }).then((s) =>
                s ? { id, s } : null,
              )
            : null,
        ),
      )
    ).filter(Boolean);

    const responders = replies.length + 1;
    const needed = this.mode === ReplicationMode.ASYNC ? 1 : majority(this.clusterSize);

    // Alguém tem estado gravado numa época MAIOR que a minha: há um líder
    // mais novo que eu. Desisto da liderança.
    const newer = replies.find((r) => positionOf(r.s).term > term);
    if (newer) {
      this.onHigherTerm(positionOf(newer.s).term, newer.id);
      return { ok: false, stale: true, responders, needed, adopted: false, from: newer.id, position: positionOf(newer.s), behind: [] };
    }

    let best = { id: this.nodeId, s: this._latest, pos: this.position() };
    for (const r of replies) {
      const pos = positionOf(r.s);
      if (r.s?.engineState && comparePositions(pos, best.pos) > 0) best = { id: r.id, s: r.s, pos };
    }
    const adopted = best.id !== this.nodeId;
    if (adopted) {
      this._latest = best.s;
      this.onApply(best.s, 'recover');
    }
    this._versionCounter = Math.max(this._versionCounter, best.pos.version);

    const behind = [];
    for (const r of replies) {
      if (comparePositions(positionOf(r.s), best.pos) < 0) {
        this._behind.add(r.id);
        behind.push(r.id);
      }
    }
    return { ok: responders >= needed, responders, needed, adopted, from: best.id, position: best.pos, behind };
  }

  /**
   * LÍDER: reenvia a última cópia a uma réplica que ficou para trás (ex.: nó
   * que voltou). Chamado quando ela volta a responder heartbeat.
   */
  async syncPeer(id) {
    if (!this._latest) return false;
    const ok = await this._sendWithTimeout(id, this._latest);
    if (ok) this._behind.delete(id);
    return ok;
  }

  // =========================================================================
  // Lado da RÉPLICA
  // =========================================================================

  /**
   * Handler de ReplicateState recebido (chamado pela camada gRPC).
   * Aceita só se a posição for maior que a da cópia atual e a época não for
   * menor que a conhecida.
   * @returns {{ok:boolean, message:string, term:number}} Ack.
   */
  onReplicateState(state = {}) {
    const incoming = positionOf(state);
    const myTerm = this.getTerm();
    if (incoming.term < myTerm) {
      return { ok: false, message: `${ErrorCode.STALE_TERM}: estado da época ${incoming.term}, já estou na ${myTerm}`, term: myTerm };
    }
    const cmp = comparePositions(incoming, this.position());
    if (cmp < 0) {
      return { ok: false, message: `estado obsoleto ${fmt(incoming)} < ${fmt(this.position())}`, term: myTerm };
    }
    if (cmp === 0 && this._latest) {
      return { ok: true, message: `duplicado ${fmt(incoming)}`, term: myTerm };
    }
    this._latest = state;
    this.onApply(state, 'replicate');
    return { ok: true, message: `replicado ${fmt(incoming)}`, term: myTerm };
  }

  /** Handler de FetchState: devolve a cópia local (ou uma vazia). */
  serveFetchState() {
    return this._latest ?? { term: 0, version: 0, engineState: '' };
  }

  // =========================================================================
  // internos
  // =========================================================================

  _nextVersion() {
    this._versionCounter = Math.max(this._versionCounter, this.position().version) + 1;
    return this._versionCounter;
  }

  /** Envia com prazo; `true` se a réplica confirmou. Nunca rejeita. */
  async _sendWithTimeout(id, state) {
    if (typeof this.transport.sendReplicate !== 'function') return false;
    const res = await withTimeout(
      Promise.resolve().then(() => this.transport.sendReplicate(id, state)),
      this.timeout,
      { fallback: false },
    );
    if (res && typeof res === 'object') {
      const theirTerm = Number(res.term) || 0;
      if (theirTerm > (Number(state.term) || 0)) this.onHigherTerm(theirTerm, id);
      return Boolean(res.ok);
    }
    return Boolean(res);
  }
}
