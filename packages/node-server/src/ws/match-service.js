// Serviço de partida por nó — frente B (Transporte).
// Faz a cola entre: motor de jogo (Frente A), conexões WebSocket (browsers) e
// o transporte gRPC (encaminhar ao líder / replicar).
//
// Responsabilidades:
//  - manter o estado da partida (quando este nó é líder, é a verdade;
//    quando é réplica, é a última cópia replicada pelo líder);
//  - registrar jogadores e suas conexões WS;
//  - aplicar/encaminhar ações;
//  - projetar o GameState e empurrar StateUpdate para cada browser (com mão privada).

import { Match } from '@uno/game-engine';

const DEFAULT_MATCH_ID = 'match-1';

export class MatchService {
  /**
   * @param {object} deps
   *   - matchId   id da partida (default "match-1")
   *   - isLeader  () => boolean   este nó é o líder autoritativo?
   *   - forwardToLeader (action) => Promise<Ack>  encaminha ação ao líder (gRPC)
   *   - replicate (gameStateMsg) => void  líder replica estado às réplicas
   *   - log       (msg) => void
   */
  constructor({ matchId = DEFAULT_MATCH_ID, isLeader, forwardToLeader, replicate, log } = {}) {
    this.matchId = matchId;
    this.isLeader = isLeader ?? (() => true);
    this.forwardToLeader = forwardToLeader ?? (async () => ({ ok: false, message: 'sem líder' }));
    this.replicate = replicate ?? (() => {});
    this.log = log ?? (() => {});

    this.state = null;               // estado interno do motor (só válido no líder)
    this.connections = new Map();    // playerId -> ws
    this.lastGameState = null;       // última projeção pública (útil nas réplicas)
  }

  /** Registra a conexão de um jogador e, se possível, inicia/entra na partida. */
  join(playerId, ws) {
    this.connections.set(playerId, ws);
    this.log(`join: ${playerId} (${this.connections.size} jogador(es))`);

    if (this.isLeader()) {
      // Precisa de >= 2 jogadores para iniciar; antes disso, apenas aguarda.
      if (!this.state && this.connections.size >= 2) {
        this.state = Match.startMatch([...this.connections.keys()]);
        this.state = { ...this.state, matchId: this.matchId };
        this.log(`partida iniciada com ${this.connections.size} jogadores`);
        this.#afterMutation();
        return;
      }
    }
    // Ainda sem partida ou é réplica: manda o estado atual (se houver) só a quem entrou.
    this.#pushTo(playerId);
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
      this.log(`encaminhando ação de ${action.playerId} ao líder`);
      return this.forwardToLeader(action);
    }
    return this.applyLocally(action);
  }

  /** Aplica a ação no motor (só o líder chama isto) e replica/empurra o novo estado. */
  applyLocally(action) {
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
   * Réplica recebe o GameState público do líder (via gRPC ReplicateState) e
   * atualiza sua cópia, repassando aos browsers conectados a ela.
   */
  onReplicatedState(gameStateMsg) {
    this.lastGameState = gameStateMsg;
    for (const [playerId, ws] of this.connections) {
      // Réplica não tem as mãos privadas; envia o que recebeu, filtrando a mão do dono
      // se o líder a tiver incluído (no nosso modelo, o líder replica só o público).
      this.#send(ws, { type: 'StateUpdate', state: gameStateMsg, you: playerId });
    }
  }

  // ---- internos ---------------------------------------------------------

  /** Após toda mutação local (líder): replica o público e empurra o estado. */
  #afterMutation() {
    const publicState = Match.toGameState(this.state); // sem forPlayer => só público
    this.lastGameState = publicState;
    // Replica para as réplicas (só o público, sem mãos).
    this.replicate(publicState);
    // Empurra para cada browser a projeção com a mão privada dele.
    for (const playerId of this.connections.keys()) this.#pushTo(playerId);
  }

  /** Envia o StateUpdate a um jogador específico, incluindo sua mão privada. */
  #pushTo(playerId) {
    const ws = this.connections.get(playerId);
    if (!ws) return;
    let state;
    if (this.isLeader() && this.state) {
      state = Match.toGameState(this.state, playerId); // inclui `hand`
    } else {
      state = this.lastGameState; // réplica / partida não iniciada
    }
    if (!state) return;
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
