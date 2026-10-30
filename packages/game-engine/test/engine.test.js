import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeck, shuffle } from '../src/deck.js';
import { isPlayable, nextPlayerIndex } from '../src/rules.js';

test('baralho tem 108 cartas', () => {
  assert.equal(buildDeck().length, 108);
});

test('baralho tem 8 coringas (4 wild + 4 wild+4)', () => {
  const wilds = buildDeck().filter((c) => c.color === 'WILD');
  assert.equal(wilds.length, 8);
});

test('shuffle preserva a quantidade de cartas e é determinístico com rng fixo', () => {
  const deck = buildDeck();
  const rng = () => 0.42; // determinístico
  const a = shuffle(deck, rng);
  const b = shuffle(deck, rng);
  assert.equal(a.length, deck.length);
  assert.deepEqual(a, b);
});

test('isPlayable: coringa sempre pode', () => {
  assert.ok(isPlayable({ color: 'WILD', value: 'WILD' }, { color: 'RED', value: '5' }, 'RED'));
});

test('isPlayable: casa por cor ativa', () => {
  assert.ok(isPlayable({ color: 'RED', value: '2' }, { color: 'RED', value: '9' }, 'RED'));
});

test('isPlayable: casa por valor', () => {
  assert.ok(isPlayable({ color: 'BLUE', value: '7' }, { color: 'RED', value: '7' }, 'RED'));
});

test('isPlayable: não casa por cor nem valor', () => {
  assert.ok(!isPlayable({ color: 'BLUE', value: '3' }, { color: 'RED', value: '7' }, 'RED'));
});

test('nextPlayerIndex: horário avança 1', () => {
  assert.equal(nextPlayerIndex(0, 4, true), 1);
});

test('nextPlayerIndex: anti-horário recua com wrap', () => {
  assert.equal(nextPlayerIndex(0, 4, false), 3);
});

test('nextPlayerIndex: skip pula um', () => {
  assert.equal(nextPlayerIndex(0, 4, true, 1), 2);
});
