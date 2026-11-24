// Motor de jogo do Uno: partida pura, em memória, sem rede.
// Estado imutável — cada ação devolve um estado novo, o que ajuda a replicar
// e a testar. Projeção pública: message GameState em packages/proto/uno.proto.

import { buildDeck, shuffle } from './deck.js';
import { isPlayable, nextPlayerIndex } from './rules.js';

const HAND_SIZE = 7;

/** Erro de regra: jogada inválida, fora da vez, etc. */
export class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}

export class Match {
  /**
   * Cria o estado inicial da partida.
   * @param {string[]} playerIds  ids dos jogadores (ordem = ordem de assento)
   * @param {() => number} rng    gerador aleatório injetável (testes determinísticos)
   */
  static startMatch(playerIds, rng = Math.random) {
    if (!Array.isArray(playerIds) || playerIds.length < 2) {
      throw new GameError('a partida precisa de ao menos 2 jogadores');
    }
    if (new Set(playerIds).size !== playerIds.length) {
      throw new GameError('ids de jogadores devem ser únicos');
    }

    let deck = shuffle(buildDeck(), rng);

    const hands = {};
    for (const id of playerIds) hands[id] = [];
    for (let n = 0; n < HAND_SIZE; n++) {
      for (const id of playerIds) hands[id].push(deck.pop());
    }

    // abre o descarte com a primeira carta não-coringa (simplifica o começo)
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
      pendingDraw: 0, // compras de +2/+4 ainda a resolver
      saidUno: {},
      winner: null,
    };

    // se a carta inicial for de ação, aplica o efeito dela
    return Match.#applyStartCardEffect(state, firstCard);
  }

  /**
   * Aplica uma ação e devolve o novo estado.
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
   * Projeção serializável para um jogador: tudo que é público + a mão de quem
   * está consultando. Os campos batem com o GameState do uno.proto.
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
      pendingDraw: state.pendingDraw ?? 0, // compras de +2/+4 que o jogador da vez deve fazer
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

    // compra a pendência de +2/+4 se houver; senão, 1 carta
    const toDraw = s.pendingDraw > 0 ? s.pendingDraw : 1;
    for (let i = 0; i < toDraw; i++) {
      Match.#ensureDrawPile(s);
      s.hands[playerId].push(s.drawPile.pop());
    }

    // em ambos os casos a vez passa — comprar por opção não força jogar a carta
    s.pendingDraw = 0;
    s.turnIndex = Match.#advance(s, 0);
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
