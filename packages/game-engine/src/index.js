// Ponto de entrada do motor de jogo — Frente A (Rian).
// Partida de Uno pura (sem rede). Consumida pelo node-server (Frente B).
// Contrato de projeção: message GameState em packages/proto/uno.proto.

export { buildDeck, shuffle, COLORS, ACTIONS } from './deck.js';
export { isPlayable, nextPlayerIndex } from './rules.js';
export { Match, GameError } from './match.js';
