// Baralho do Uno — frente P1 (motor de jogo).
// Escopo das cartas em docs/04-regras-do-uno.md.

export const COLORS = ['RED', 'YELLOW', 'GREEN', 'BLUE'];
export const ACTIONS = ['SKIP', 'REVERSE', 'DRAW_TWO'];

/** Cria o baralho padrão de 108 cartas. */
export function buildDeck() {
  const deck = [];
  for (const color of COLORS) {
    deck.push({ color, value: '0' });            // um 0 por cor
    for (let n = 1; n <= 9; n++) {
      deck.push({ color, value: String(n) });    // dois de 1..9 por cor
      deck.push({ color, value: String(n) });
    }
    for (const a of ACTIONS) {                    // dois de cada ação por cor
      deck.push({ color, value: a });
      deck.push({ color, value: a });
    }
  }
  for (let i = 0; i < 4; i++) {                    // 4 coringas + 4 coringas+4
    deck.push({ color: 'WILD', value: 'WILD' });
    deck.push({ color: 'WILD', value: 'WILD_DRAW_FOUR' });
  }
  return deck;
}

/** Embaralha (Fisher–Yates). `rng` injetável para testes determinísticos. */
export function shuffle(deck, rng = Math.random) {
  const d = [...deck];
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}
