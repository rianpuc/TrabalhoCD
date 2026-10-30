// Motor de jogo do Uno — Frente A (Rian).
// Partida pura, em memória, sem rede. Estado imutável: cada ação retorna um novo estado.
// Contrato de projeção pública: message GameState em packages/proto/uno.proto.

import { buildDeck, shuffle } from './deck.js';
import { isPlayable, nextPlayerIndex } from './rules.js';

const HAND_SIZE = 7;

/** Erro de regra de jogo (jogada inválida, fora da vez, etc.). */
export class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}

export class Match {
  /**
   * Cria o estado inicial de uma partida.
   * @param {string[]} playerIds  ids dos jogadores (ordem = ordem de assento)
   * @param {() => number} rng    gerador aleatório injetável (p/ testes determinísticos)
   * @returns estado imutável da partida
   */
  static startMatch(playerIds, rng = Math.random) {
    if (!Array.isArray(playerIds) || playerIds.length < 2) {
      throw new GameError('a partida precisa de ao menos 2 jogadores');
    }
    if (new Set(playerIds).size !== playerIds.length) {
      throw new GameError('ids de jogadores devem ser únicos');
    }

    let deck = shuffle(buildDeck(), rng);

    // distribui 7 cartas por jogador
    const hands = {};
    for (const id of playerIds) hands[id] = [];
    for (let n = 0; n < HAND_SIZE; n++) {
      for (const id of playerIds) hands[id].push(deck.pop());
    }

    // abre o descarte com a primeira carta NÃO-coringa (simplifica o início)
    let firstIdx = deck.length - 1;
    while (firstIdx >= 0 && deck[firstIdx].color === 'WILD') firstIdx--;
    if (firstIdx < 0) throw new GameError('baralho sem carta inicial válida');
    const [firstCard] = deck.splice(firstIdx, 1);

    const state = {
      matchId: null,
      players: [...playerIds],
      hands,
      drawPile: deck,
      discardPile: [firstCard],
      activeColor: firstCard.color,
      turnIndex: 0,
      clockwise: true,
      pendingDraw: 0, // acúmulo de compra de +2/+4 a resolver
      saidUno: {},    // playerId -> bool
      winner: null,
    };

    // aplica o efeito da carta inicial, se for de ação
    return Match.#applyStartCardEffect(state, firstCard);
  }

  /**
   * Aplica uma ação de jogador e retorna o novo estado.
   * @param state  estado atual
   * @param action { type, playerId, card?, chosenColor? }
   */
  static applyAction(state, action) {
    if (state.winner) throw new GameError('a partida já terminou');
    const { type, playerId } = action;
    switch (type) {
      case 'PLAY_CARD': return Match.#playCard(state, action);
      case 'DRAW_CARD': return Match.#drawCard(state, playerId);
      case 'SAY_UNO': return Match.#sayUno(state, playerId);
      default: throw new GameError(`ação desconhecida: ${type}`);
    }
  }

  /**
   * Projeção serializável do estado para um jogador.
   * Público = visível a todos; `hand` = mão privada do jogador consultado.
   * Campos casam com message GameState (uno.proto).
   */
  static toGameState(state, forPlayer) {
    return {
      matchId: state.matchId ?? '',
      discardTop: Match.#top(state),
      activeColor: state.activeColor,
      players: state.players.map((id) => ({
        playerId: id,
        cardCount: state.hands[id].length,
      })),
      currentTurn: state.players[state.turnIndex],
      clockwise: state.clockwise,
      drawPileSize: state.drawPile.length,
      winner: state.winner ?? '',
      // extensão privada (o transporte envia só p/ o dono):
      hand: forPlayer ? [...(state.hands[forPlayer] ?? [])] : undefined,
    };
  }

  // ---------------- internos ----------------

  static #top(state) {
    return state.discardPile[state.discardPile.length - 1];
  }

  static #clone(state) {
    return {
      ...state,
      players: [...state.players],
      hands: Object.fromEntries(Object.entries(state.hands).map(([k, v]) => [k, [...v]])),
      drawPile: [...state.drawPile],
      discardPile: [...state.discardPile],
      saidUno: { ...state.saidUno },
    };
  }

  /** Efeito de carta de ação que porventura abra o descarte. */
  static #applyStartCardEffect(state, card) {
    const s = Match.#clone(state);
    if (card.value === 'REVERSE') s.clockwise = !s.clockwise;
    if (card.value === 'SKIP') s.turnIndex = Match.#advance(s, 1);
    if (card.value === 'DRAW_TWO') s.pendingDraw = 2;
    return s;
  }

  static #advance(state, skip = 0) {
    return nextPlayerIndex(state.turnIndex, state.players.length, state.clockwise, skip);
  }

  static #playCard(state, { playerId, card, chosenColor }) {
    const s = Match.#clone(state);
    if (s.players[s.turnIndex] !== playerId) {
      throw new GameError('não é a vez deste jogador');
    }
    const hand = s.hands[playerId];
    const idx = hand.findIndex((c) => c.color === card.color && c.value === card.value);
    if (idx === -1) throw new GameError('carta não está na mão do jogador');

    // se há compra pendente (+2/+4), o jogador precisa comprar antes de jogar normal
    if (s.pendingDraw > 0) {
      throw new GameError(`há ${s.pendingDraw} carta(s) pendente(s) para comprar`);
    }

    const isWild = card.color === 'WILD';
    if (!isPlayable(card, Match.#top(s), s.activeColor)) {
      throw new GameError('jogada inválida: carta não combina com o topo');
    }
    if (isWild && !['RED', 'YELLOW', 'GREEN', 'BLUE'].includes(chosenColor)) {
      throw new GameError('coringa exige escolha de cor válida');
    }

    // remove da mão e empilha no descarte
    hand.splice(idx, 1);
    s.discardPile.push(card);
    s.activeColor = isWild ? chosenColor : card.color;

    // vitória: mão zerada
    if (hand.length === 0) {
      s.winner = playerId;
      return s;
    }

    // efeitos
    let skip = 0;
    switch (card.value) {
      case 'SKIP': skip = 1; break;
      case 'REVERSE':
        s.clockwise = !s.clockwise;
        if (s.players.length === 2) skip = 1; // reverse vira skip no jogo de 2
        break;
      case 'DRAW_TWO': s.pendingDraw = 2; break;
      case 'WILD_DRAW_FOUR': s.pendingDraw = 4; break;
    }

    s.turnIndex = Match.#advance(s, skip);
    return s;
  }

  static #drawCard(state, playerId) {
    const s = Match.#clone(state);
    if (s.players[s.turnIndex] !== playerId) {
      throw new GameError('não é a vez deste jogador');
    }

    // quantas comprar: pendência de +2/+4, senão 1
    const toDraw = s.pendingDraw > 0 ? s.pendingDraw : 1;
    for (let i = 0; i < toDraw; i++) {
      Match.#ensureDrawPile(s);
      s.hands[playerId].push(s.drawPile.pop());
    }

    if (s.pendingDraw > 0) {
      // resolveu a pendência: passa a vez
      s.pendingDraw = 0;
      s.turnIndex = Match.#advance(s, 0);
    } else {
      // comprou 1 por opção: a vez passa (modelo simples: não força jogar a comprada)
      s.turnIndex = Match.#advance(s, 0);
    }
    return s;
  }

  static #sayUno(state, playerId) {
    const s = Match.#clone(state);
    if (!s.players.includes(playerId)) throw new GameError('jogador inexistente');
    s.saidUno[playerId] = true;
    return s;
  }

  /** Garante cartas no monte; se vazio, reembaralha o descarte (menos o topo). */
  static #ensureDrawPile(s) {
    if (s.drawPile.length > 0) return;
    const top = s.discardPile.pop();
    const recycled = shuffle(s.discardPile);
    s.drawPile = recycled;
    s.discardPile = [top];
    if (s.drawPile.length === 0) {
      throw new GameError('sem cartas para comprar (monte e descarte esgotados)');
    }
  }
}
