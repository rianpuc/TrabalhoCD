// Ponto de entrada do motor de jogo — frente P1.
// TODO(P1): implementar a classe Match (estado da partida + aplicar ações).
// Contrato do GameState: ver packages/proto/uno.proto (message GameState).

export { buildDeck, shuffle, COLORS, ACTIONS } from './deck.js';
export { isPlayable, nextPlayerIndex } from './rules.js';

/**
 * Esqueleto da partida. Dono: P1.
 * Deve expor:
 *  - startMatch(playerIds, rng?)   -> estado inicial
 *  - applyAction(state, action)    -> novo estado (imutável de preferência)
 *  - toGameState(state, forPlayer) -> projeção pública + mão privada (p/ serializar)
 */
export class Match {
  constructor() {
    throw new Error('TODO(P1): implementar Match — ver docs/04-regras-do-uno.md');
  }
}
