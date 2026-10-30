import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, GameError } from '../src/match.js';

// rng determinístico (sequência fixa) para setup reproduzível
function seededRng() {
  let x = 123456789;
  return () => {
    x = (1103515245 * x + 12345) & 0x7fffffff;
    return x / 0x7fffffff;
  };
}

const P = ['alice', 'bob', 'carol'];

test('startMatch distribui 7 cartas a cada jogador', () => {
  const s = Match.startMatch(P, seededRng());
  for (const id of P) assert.equal(s.hands[id].length, 7);
});

test('startMatch abre o descarte com uma carta não-coringa', () => {
  const s = Match.startMatch(P, seededRng());
  assert.equal(s.discardPile.length, 1);
  assert.notEqual(s.discardPile[0].color, 'WILD');
});

test('startMatch exige >= 2 jogadores', () => {
  assert.throws(() => Match.startMatch(['solo']), GameError);
});

test('startMatch rejeita ids duplicados', () => {
  assert.throws(() => Match.startMatch(['a', 'a']), GameError);
});

test('toGameState projeta campos públicos + mão privada', () => {
  const s = Match.startMatch(P, seededRng());
  const view = Match.toGameState(s, 'alice');
  assert.equal(view.players.length, 3);
  assert.equal(view.currentTurn, 'alice');
  assert.equal(view.players[0].cardCount, 7);
  assert.equal(view.hand.length, 7);              // mão privada presente
  assert.ok(view.discardTop);
  // sem forPlayer, não expõe mão
  assert.equal(Match.toGameState(s, undefined).hand, undefined);
});

// ---- estado controlado para testar jogadas/efeitos ----
function controlledState(overrides = {}) {
  return {
    matchId: 'm1',
    players: ['alice', 'bob', 'carol'],
    hands: {
      alice: [{ color: 'RED', value: '5' }, { color: 'BLUE', value: '2' }],
      bob: [{ color: 'GREEN', value: '9' }],
      carol: [{ color: 'YELLOW', value: '1' }],
    },
    drawPile: [{ color: 'GREEN', value: '0' }, { color: 'RED', value: '8' }],
    discardPile: [{ color: 'RED', value: '3' }],
    activeColor: 'RED',
    turnIndex: 0,
    clockwise: true,
    pendingDraw: 0,
    saidUno: {},
    winner: null,
    ...overrides,
  };
}

test('PLAY_CARD válido por cor move a carta ao descarte e passa a vez', () => {
  const s0 = controlledState();
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'RED', value: '5' } });
  assert.equal(s1.discardPile.at(-1).value, '5');
  assert.equal(s1.hands.alice.length, 1);
  assert.equal(s1.players[s1.turnIndex], 'bob'); // vez avançou
  assert.equal(s0.hands.alice.length, 2);        // imutabilidade: estado antigo intacto
});

test('PLAY_CARD inválido (cor/valor não casam) lança GameError', () => {
  const s0 = controlledState();
  assert.throws(
    () => Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'BLUE', value: '2' } }),
    GameError,
  );
});

test('PLAY_CARD fora da vez lança GameError', () => {
  const s0 = controlledState();
  assert.throws(
    () => Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'bob', card: { color: 'GREEN', value: '9' } }),
    GameError,
  );
});

test('efeito SKIP pula o próximo jogador', () => {
  const s0 = controlledState({
    hands: { alice: [{ color: 'RED', value: 'SKIP' }, { color: 'RED', value: '1' }], bob: [{ color: 'B', value: '1' }], carol: [{ color: 'C', value: '1' }] },
  });
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'RED', value: 'SKIP' } });
  assert.equal(s1.players[s1.turnIndex], 'carol'); // pulou bob
});

test('efeito REVERSE inverte o sentido', () => {
  const s0 = controlledState({
    hands: { alice: [{ color: 'RED', value: 'REVERSE' }, { color: 'RED', value: '1' }], bob: [{ color: 'B', value: '1' }], carol: [{ color: 'C', value: '1' }] },
  });
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'RED', value: 'REVERSE' } });
  assert.equal(s1.clockwise, false);
  assert.equal(s1.players[s1.turnIndex], 'carol'); // anti-horário: alice -> carol
});

test('efeito DRAW_TWO cria pendência e próximo compra 2', () => {
  const s0 = controlledState({
    hands: { alice: [{ color: 'RED', value: 'DRAW_TWO' }, { color: 'RED', value: '1' }], bob: [{ color: 'B', value: '1' }], carol: [{ color: 'C', value: '1' }] },
    drawPile: [{ color: 'G', value: '0' }, { color: 'G', value: '1' }, { color: 'G', value: '2' }],
  });
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'RED', value: 'DRAW_TWO' } });
  assert.equal(s1.pendingDraw, 2);
  assert.equal(s1.players[s1.turnIndex], 'bob');
  const s2 = Match.applyAction(s1, { type: 'DRAW_CARD', playerId: 'bob' });
  assert.equal(s2.hands.bob.length, 3);     // tinha 1, comprou 2
  assert.equal(s2.pendingDraw, 0);
  assert.equal(s2.players[s2.turnIndex], 'carol');
});

test('coringa WILD exige escolha de cor e define a cor ativa', () => {
  const s0 = controlledState({
    hands: { alice: [{ color: 'WILD', value: 'WILD' }, { color: 'RED', value: '1' }], bob: [{ color: 'B', value: '1' }], carol: [{ color: 'C', value: '1' }] },
  });
  assert.throws(
    () => Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'WILD', value: 'WILD' } }),
    GameError, // sem chosenColor
  );
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'WILD', value: 'WILD' }, chosenColor: 'GREEN' });
  assert.equal(s1.activeColor, 'GREEN');
});

test('WILD_DRAW_FOUR gera pendência de 4', () => {
  const s0 = controlledState({
    hands: { alice: [{ color: 'WILD', value: 'WILD_DRAW_FOUR' }, { color: 'RED', value: '1' }], bob: [{ color: 'B', value: '1' }], carol: [{ color: 'C', value: '1' }] },
    drawPile: Array.from({ length: 5 }, (_, i) => ({ color: 'G', value: String(i) })),
  });
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'WILD', value: 'WILD_DRAW_FOUR' }, chosenColor: 'BLUE' });
  assert.equal(s1.pendingDraw, 4);
  assert.equal(s1.activeColor, 'BLUE');
});

test('DRAW_CARD por opção compra 1 e passa a vez', () => {
  const s0 = controlledState();
  const s1 = Match.applyAction(s0, { type: 'DRAW_CARD', playerId: 'alice' });
  assert.equal(s1.hands.alice.length, 3);
  assert.equal(s1.players[s1.turnIndex], 'bob');
});

test('SAY_UNO registra que o jogador avisou', () => {
  const s0 = controlledState();
  const s1 = Match.applyAction(s0, { type: 'SAY_UNO', playerId: 'alice' });
  assert.equal(s1.saidUno.alice, true);
});

test('vitória: jogar a última carta define winner', () => {
  const s0 = controlledState({
    hands: { alice: [{ color: 'RED', value: '5' }], bob: [{ color: 'B', value: '1' }], carol: [{ color: 'C', value: '1' }] },
  });
  const s1 = Match.applyAction(s0, { type: 'PLAY_CARD', playerId: 'alice', card: { color: 'RED', value: '5' } });
  assert.equal(s1.winner, 'alice');
});

test('ação após o fim da partida lança GameError', () => {
  const s0 = controlledState({ winner: 'alice' });
  assert.throws(() => Match.applyAction(s0, { type: 'DRAW_CARD', playerId: 'bob' }), GameError);
});

test('reembaralha o descarte quando o monte acaba', () => {
  const s0 = controlledState({
    drawPile: [],
    discardPile: [{ color: 'RED', value: '3' }, { color: 'BLUE', value: '4' }, { color: 'GREEN', value: '5' }],
  });
  const s1 = Match.applyAction(s0, { type: 'DRAW_CARD', playerId: 'alice' });
  assert.equal(s1.hands.alice.length, 3);        // comprou 1
  assert.equal(s1.discardPile.length, 1);        // só o topo restou
  assert.ok(s1.drawPile.length >= 0);
});
