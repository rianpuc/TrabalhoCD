// Serviço de partida por nó — frente B (Transporte).
// Faz a cola entre: motor de jogo (Frente A), conexões WebSocket (browsers) e
// o transporte gRPC (encaminhar ao líder / replicar).
//
// Responsabilidades:
//  - manter o estado da partida (quando este nó é líder, é a verdade;
//    quando é réplica, é a última cópia replicada pelo líder);
//  - registrar jogadores (roster, no líder) e suas conexões WS (locais ao nó);
//  - aplicar/encaminhar ações (inclusive JOIN, para jogadores em qualquer nó);
//  - projetar o GameState e empurrar StateUpdate para cada browser (com mão privada).
//
// Toda réplica guarda o estado COMPLETO do motor (campo `engineState` do
// GameState replicado). Assim ela consegue mostrar a mão dos jogadores
// conectados a ela e, se for promovida a líder, continuar a partida.

import { Match } from '@uno/game-engine';

const DEFAULT_MATCH_ID = 'match-1';
const MIN_PLAYERS = 2;

export class MatchService {
  /**
   * @param {object} deps
   *   - matchId   id da partida (default "match-1")
   *   - isLeader  () => boolean   este nó é o líder autoritativo?
   *   - forwardToLeader (action) => Promise<Ack>  encaminha ação ao líder (gRPC)
   *   - replicate (gameStateMsg) => void  líder replica estado às réplicas
   *   - serialize (action, task) => Promise  seção crítica (exclusão mútua, Frente C)
   *   - log       (msg) => void
   */
  constructor({ matchId = DEFAULT_MATCH_ID, isLeader, forwardToLeader, replicate, serialize, log } = {}) {
    this.matchId = matchId;
    this.isLeader = isLeader ?? (() => true);
    this.forwardToLeader = forwardToLeader ?? (async () => ({ ok: false, message: 'sem líder' }));
    this.replicate = replicate ?? (() => {});
    this.serialize = serialize ?? ((_action, task) => Promise.resolve().then(task));
    this.log = log ?? (() => {});

    this.state = null;               // estado interno do motor (líder: verdade; réplica: cópia)
    this.roster = [];                // jogadores inscritos antes da partida começar
    this.connections = new Map();    // playerId -> ws (só os conectados a ESTE nó)
    this.lastGameState = null;       // última projeção pública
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
  leave(playerId) {
    this.connections.delete(playerId);
    this.log(`leave: ${playerId}`);
  }

  /**
   * Processa uma ação vinda de um browser (via WS) ou de outro nó (via gRPC).
   * Se este nó NÃO for líder, encaminha ao líder. Retorna um Ack-like.
   * @param {object} action { type, playerId, card?, chosenColor? }
   */
  async submitAction(action) {
    if (!this.isLeader()) {
      this.log(`encaminhando ${action.type} de ${action.playerId} ao líder`);
      return this.forwardToLeader(action);
    }
    // Seção crítica: só uma mutação do estado por vez, em ordem de Lamport.
    return this.serialize(action, () => this.applyLocally(action));
  }

  /** Aplica a ação no motor (só o líder chama isto) e replica/empurra o novo estado. */
  applyLocally(action) {
    if (action.type === 'JOIN') return this.#applyJoin(action.playerId);
    if (!this.state) {
      return { ok: false, message: 'partida ainda não iniciada' };
    }
    try {
      this.state = Match.applyAction(this.state, action);
      this.state = { ...this.state, matchId: this.matchId };
      this.#afterMutation();
      return { ok: true, message: '' };
    } catch (err) {
      this.#sendError(action.playerId, err.message);
      return { ok: false, message: err.message };
    }
  }

  /**
   * Réplica recebe o GameState do líder (via gRPC ReplicateState), restaura o
   * estado completo do motor e repassa aos browsers conectados a ela.
   */
  onReplicatedState(gameStateMsg) {
    if (gameStateMsg?.engineState) {
      try {
        const { state, roster } = JSON.parse(gameStateMsg.engineState);
        this.state = state ?? null;
        this.roster = roster ?? [];
      } catch {
        this.log('engineState inválido recebido; mantendo cópia anterior');
      }
    }
    this.lastGameState = this.#publicState();
    for (const playerId of this.connections.keys()) this.#pushTo(playerId);
  }

  /** Mensagem GameState completa (público + engineState) para replicação. */
  snapshot() {
    return { ...this.#publicState(), engineState: JSON.stringify({ state: this.state, roster: this.roster }) };
  }

  // ---- internos ---------------------------------------------------------

  #applyJoin(playerId) {
    if (!playerId) return { ok: false, message: 'JOIN exige playerId' };
    if (this.state) {
      // Partida em andamento: só aceita quem já está nela (reconexão).
      if (this.state.players.includes(playerId)) return { ok: true, message: 'reconectado' };
      return { ok: false, message: 'partida em andamento; aguarde a próxima' };
    }
    if (!this.roster.includes(playerId)) this.roster = [...this.roster, playerId];
    if (this.roster.length >= MIN_PLAYERS) {
      this.state = { ...Match.startMatch(this.roster), matchId: this.matchId };
      this.log(`partida iniciada com ${this.roster.length} jogadores`);
    }
    this.#afterMutation();
    return { ok: true, message: '' };
  }

  #publicState() {
    if (this.state) return Match.toGameState(this.state); // sem forPlayer => só público
    return {
      matchId: this.matchId,
      players: this.roster.map((id) => ({ playerId: id, cardCount: 0 })),
      currentTurn: '',
    };
  }

  /** Após toda mutação local (líder): replica o estado e empurra aos browsers. */
  #afterMutation() {
    this.lastGameState = this.#publicState();
    this.replicate(this.snapshot());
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
    const state = Match.toGameState(this.state, playerId); // inclui `hand`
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
