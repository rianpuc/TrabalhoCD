// Regras de jogada válida.

/** Diz se a carta pode ser jogada em cima do topo, dada a cor ativa. */
export function isPlayable(card, discardTop, activeColor) {
  if (card.color === 'WILD') return true;              // coringa sempre pode
  if (card.color === activeColor) return true;         // mesma cor ativa
  if (card.value === discardTop.value) return true;    // mesmo número/símbolo
  return false;
}

/** Próximo índice de jogador, considerando o sentido e o skip. */
export function nextPlayerIndex(current, total, clockwise, skip = 0) {
  const step = (1 + skip) * (clockwise ? 1 : -1);
  return ((current + step) % total + total) % total;
}
