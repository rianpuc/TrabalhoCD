// Serviço de partida por nó: a cola entre o motor, as conexões WebSocket dos
// browsers e o transporte gRPC (encaminhar ao líder / replicar).
//
// O que ele faz:
//  - guarda o estado da partida (no líder é a verdade; na réplica, a cópia);
//  - registra jogadores e suas conexões WS (locais ao nó);
//  - dá um id único a cada ação e a manda ao líder (rota injetada, com retry);
//  - no líder: calcula o novo estado, GRAVA no cluster (commit com quórum) e só
//    então aplica e responde;
//  - projeta o GameState e empurra o StateUpdate pra cada browser, com a mão
//    privada de cada um.
//
// Entrega 2 — idempotência:
//   Com retry, a mesma ação pode chegar ao líder mais de uma vez (ex.: a 1ª
//   tentativa foi aplicada, mas a resposta se perdeu quando o líder caiu). Por
//   isso cada ação leva um `actionId` ("nó.boot.seq") e o líder guarda os ids
//   das últimas ações aplicadas DENTRO do estado replicado (`applied`). Um id
//   repetido é respondido como sucesso sem aplicar de novo — inclusive por um
//   novo líder, que herdou a lista junto com a partida.
//
// Toda réplica guarda o estado completo do motor (campo engineState do estado
// replicado), pra mostrar a mão de quem está nela e poder assumir como líder.

import { Match } from '@uno/game-engine';
import { transientAck, ErrorCode } from '../resilience/retry.js';

const DEFAULT_MATCH_ID = 'match-1';
const MIN_PLAYERS = 2;
const DEFAULT_DEDUP_WINDOW = 256; // quantos actionIds recentes o líder lembra

export class MatchService {
  /**
   * @param {object} deps
   *   - nodeId     id deste nó (prefixo dos actionIds)
   *   - matchId    id da partida (default "match-1")
   *   - isLeader   () => boolean   este nó é o líder autoritativo?
   *   - route      (action) => Promise<Ack>  leva a ação até o líder (com retry).
   *                Padrão: aplica aqui se for líder, senão chama forwardToLeader.
   *   - forwardToLeader (action) => Promise<Ack>  encaminha ao líder (gRPC).
   *   - commit     (snapshot) => Promise<{ok, message, version}>  grava no cluster.
   *   - replicate  (snapshot) => void  [Entrega 1] replicação sem confirmação.
   *   - serialize  (action, task) => Promise  seção crítica (exclusão mútua)
   *   - dedupWindow  nº de actionIds lembrados (padrão 256)
   *   - log        (msg) => void
   */
  constructor({
    nodeId = 0,
    matchId = DEFAULT_MATCH_ID,
    isLeader,
    route,
    forwardToLeader,
    commit,
    replicate,
    serialize,
    dedupWindow = DEFAULT_DEDUP_WINDOW,
    log,
  } = {}) {
    this.nodeId = nodeId;
    this.matchId = matchId;
    this.isLeader = isLeader ?? (() => true);
    this.forwardToLeader = forwardToLeader ?? (async () => transientAck(ErrorCode.NO_LEADER, 'sem líder'));
    this.route = route ?? ((action) => this.#defaultRoute(action));
    // Sem `commit`, mantém o comportamento da Entrega 1 (replica e segue).
    this.commit =
      commit ??
      (async (snapshot) => {
        replicate?.(snapshot);
        return { ok: true, message: '', version: this.version + 1 };
      });
    this.serialize = serialize ?? ((_action, task) => Promise.resolve().then(task));
    this.dedupWindow = dedupWindow;
    this.log = log ?? (() => {});

    this.state = null; //            estado interno do motor (líder: verdade; réplica: cópia)
    this.roster = []; //             jogadores inscritos antes da partida começar
    this.applied = []; //            actionIds recentes já aplicados (idempotência)
    this.version = 0; //             versão do estado (vem do commit/replicação)
    this.connections = new Map(); // playerId -> ws (só os conectados a ESTE nó)
    this.lastGameState = null; //    última projeção pública

    this._bootId = Date.now().toString(36);
    this._seq = 0;
  }

  /** Id único de ação: "nó.boot.seq" (o boot evita colisão após reinício). */
  newActionId() {
    this._seq += 1;
    return `${this.nodeId}.${this._bootId}.${this._seq}`;
  }

  /**
   * Registra a conexão de um jogador e o inscreve na partida (via líder).
   * Também serve para reconexão após falha de um nó.
   */
  async join(playerId, ws) {
    this.connections.set(playerId, ws);
    this.log(`join: ${playerId} (${this.connections.size} conexão(ões) neste nó)`);
    const ack = await this.submitAction({ type: 'JOIN', playerId, matchId: this.matchId });
    if (ack && ack.ok === false) this.#sendError(playerId, ack.message || 'não foi possível entrar');
    this.#pushTo(playerId);
    return ack;
  }

  /** Remove a conexão de um jogador (desconexão WS). */
  leave(playerId, ws) {
    // Só remove se for a mesma conexão (o jogador pode já ter reconectado).
    if (ws && this.connections.get(playerId) !== ws) return;
    this.connections.delete(playerId);
    this.log(`leave: ${playerId}`);
  }

  /**
   * Processa uma ação vinda de um browser. Dá um actionId (se ainda não tem)
   * e a leva até o líder pela rota injetada. Retorna um Ack-like com o id.
   * @param {object} action { type, playerId, card?, chosenColor?, actionId? }
   */
  async submitAction(action) {
    const a = {
      ...action,
      matchId: action.matchId || this.matchId,
      actionId: action.actionId || this.newActionId(),
      originNode: action.originNode || this.nodeId,
    };
    const ack = await this.route(a);
    return { ...ack, actionId: a.actionId };
  }

  /** LÍDER: aplica a ação dentro da seção crítica (fila serial). */
  applyAsLeader(action) {
    return this.serialize(action, () => this.applyLocally(action));
  }

  /**
   * LÍDER: calcula o novo estado, grava no cluster e só então aplica.
   * Só deve rodar dentro da seção crítica (applyAsLeader).
   */
  async applyLocally(action) {
    if (!this.isLeader()) return transientAck(ErrorCode.NOT_LEADER, 'este nó não é o líder');

    // Idempotência: ação já aplicada (reenvio após falha) -> sucesso, sem reaplicar.
    if (action.actionId && this.applied.includes(action.actionId)) {
      this.log(`ação ${action.actionId} (${action.type} de ${action.playerId}) repetida: já aplicada, ignorando`);
      return { ok: true, message: `duplicada: já aplicada (v=${this.version})`, duplicate: true };
    }

    let next;
    try {
      next = this.#compute(action);
    } catch (err) {
      // Erro de regra (jogada inválida, fora da vez...). Quem enviou a ação
      // recebe o Error pelo Ack, no nó onde o browser está conectado.
      return { ok: false, message: err.message };
    }
    if (next.noop) return { ok: true, message: next.message ?? '' };

    const applied = action.actionId ? [...this.applied, action.actionId].slice(-this.dedupWindow) : this.applied;
    const res = await this.commit(this.#snapshotOf(next.state, next.roster, applied));
    if (!res?.ok) {
      // Sem quórum: nada muda aqui; o retry de quem pediu tenta de novo.
      return { ok: false, message: res?.message || `${ErrorCode.NO_QUORUM}: commit não confirmado` };
    }

    this.state = next.state;
    this.roster = next.roster;
    this.applied = applied;
    this.version = Number(res.version) || this.version + 1;
    if (next.started) this.log(`partida iniciada com ${this.roster.length} jogadores`);
    this.#pushAll();
    return { ok: true, message: `v=${this.version}` };
  }

  /**
   * LÍDER recém-eleito: regrava o estado atual com a nova época (alinha as
   * réplicas). Não muda a partida.
   */
  async recommit() {
    const res = await this.commit(this.snapshot());
    if (res?.ok) this.version = Number(res.version) || this.version;
    return res;
  }

  /**
   * Réplica recebe o GameState do líder (via ReplicateState) — ou o novo líder
   * adota uma cópia na recuperação —, restaura o estado completo do motor e
   * repassa aos browsers conectados a ela.
   */
  onReplicatedState(gameStateMsg) {
    if (gameStateMsg?.engineState) {
      try {
        const { state, roster, applied } = JSON.parse(gameStateMsg.engineState);
        this.state = state ?? null;
        this.roster = roster ?? [];
        this.applied = applied ?? [];
      } catch {
        this.log('engineState inválido recebido; mantendo cópia anterior');
      }
    }
    this.version = Number(gameStateMsg?.version) || this.version;
    this.#pushAll();
  }

  /** Mensagem GameState completa (público + engineState) para replicação. */
  snapshot() {
    return this.#snapshotOf(this.state, this.roster, this.applied);
  }

  // ---- internos ---------------------------------------------------------

  #defaultRoute(action) {
    if (this.isLeader()) return this.applyAsLeader(action);
    this.log(`encaminhando ${action.type} de ${action.playerId} ao líder`);
    return this.forwardToLeader(action);
  }

  /** Calcula (sem aplicar) o resultado da ação. Lança erro de regra. */
  #compute(action) {
    const { type, playerId } = action;
    if (type === 'JOIN') {
      if (!playerId) throw new Error('JOIN exige playerId');
      if (this.state) {
        // Partida em andamento: só aceita quem já está nela (reconexão).
        if (this.state.players.includes(playerId)) return { noop: true, message: 'reconectado' };
        throw new Error('partida em andamento; aguarde a próxima');
      }
      if (this.roster.includes(playerId)) return { noop: true, message: 'já inscrito' };
      const roster = [...this.roster, playerId];
      const state = roster.length >= MIN_PLAYERS ? { ...Match.startMatch(roster), matchId: this.matchId } : null;
      return { state, roster, started: Boolean(state) };
    }
    if (!this.state) throw new Error('partida ainda não iniciada');
    const state = { ...Match.applyAction(this.state, action), matchId: this.matchId };
    return { state, roster: this.roster };
  }

  #publicStateOf(state, roster) {
    if (state) return Match.toGameState(state); // sem forPlayer => só público
    return {
      matchId: this.matchId,
      players: roster.map((id) => ({ playerId: id, cardCount: 0 })),
      currentTurn: '',
    };
  }

  #snapshotOf(state, roster, applied) {
    return { ...this.#publicStateOf(state, roster), engineState: JSON.stringify({ state, roster, applied }) };
  }

  #pushAll() {
    this.lastGameState = this.#publicStateOf(this.state, this.roster);
    for (const playerId of this.connections.keys()) this.#pushTo(playerId);
  }

  /** Envia o StateUpdate a um jogador específico, incluindo sua mão privada. */
  #pushTo(playerId) {
    const ws = this.connections.get(playerId);
    if (!ws) return;
    if (!this.state) {
      const n = this.roster.length;
      this.#send(ws, { type: 'Info', message: `aguardando jogadores (${n}/${MIN_PLAYERS})` });
      return;
    }
    const state = { ...Match.toGameState(this.state, playerId), version: this.version }; // inclui `hand`
    this.#send(ws, { type: 'StateUpdate', state, you: playerId });
  }

  #sendError(playerId, message) {
    const ws = this.connections.get(playerId);
    if (ws) this.#send(ws, { type: 'Error', message });
  }

  #send(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      /* conexão possivelmente fechada; ignora */
    }
  }
}
