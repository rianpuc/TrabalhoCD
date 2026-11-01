// Motor de jogo do Uno: partida pura, sem rede. Consumido pelo node-server.
// A projeção pública segue o GameState em packages/proto/uno.proto.

export { buildDeck, shuffle, COLORS, ACTIONS } from './deck.js';
export { isPlayable, nextPlayerIndex } from './rules.js';
export { Match, GameError } from './match.js';
