// MatchService (Entrega 2): commit antes de aplicar + idempotência por actionId.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MatchService } from '../src/ws/match-service.js';

/** Líder isolado com um commit controlável. */
function leaderService({ commitOk = () => true } = {}) {
  const commits = [];
  const svc = new MatchService({
    nodeId: 1,
    isLeader: () => true,
    commit: async (snapshot) => {
      commits.push(snapshot);
      const ok = commitOk(snapshot);
      return ok ? { ok, version: commits.length } : { ok, message: 'NO_QUORUM: 1/2 confirmações' };
    },
  });
  return { svc, commits };
}

async function startedMatch(opts) {
  const ctx = leaderService(opts);
  await ctx.svc.applyAsLeader({ type: 'JOIN', playerId: 'alice', actionId: 'j1' });
  await ctx.svc.applyAsLeader({ type: 'JOIN', playerId: 'bob', actionId: 'j2' });
  return ctx;
}

test('match: ação repetida (mesmo actionId) é aplicada uma única vez', async () => {
  const { svc, commits } = await startedMatch();
  const who = svc.state.players[svc.state.turnIndex];
  const before = svc.state.hands[who].length;

  const a1 = await svc.applyAsLeader({ type: 'DRAW_CARD', playerId: who, actionId: 'x.1' });
  const a2 = await svc.applyAsLeader({ type: 'DRAW_CARD', playerId: who, actionId: 'x.1' }); // retry

  assert.equal(a1.ok, true);
  assert.equal(a2.ok, true);
  assert.equal(a2.duplicate, true);
  assert.equal(svc.state.hands[who].length, before + 1, 'comprou 1 carta, não 2');
  assert.equal(commits.length, 3, '2 JOINs + 1 compra; o reenvio não gerou commit');
});

test('match: a lista de ações aplicadas viaja no estado replicado (o novo líder também deduplica)', async () => {
  const { svc } = await startedMatch();
  const who = svc.state.players[svc.state.turnIndex];
  await svc.applyAsLeader({ type: 'DRAW_CARD', playerId: who, actionId: 'x.9' });

  const replica = new MatchService({ nodeId: 2, isLeader: () => true, commit: async () => ({ ok: true, version: 99 }) });
  replica.onReplicatedState({ ...svc.snapshot(), version: 4 });
  const again = await replica.applyAsLeader({ type: 'DRAW_CARD', playerId: who, actionId: 'x.9' });
  assert.equal(again.duplicate, true);
});

test('match: sem quórum, o estado não muda e o erro é transitório', async () => {
  let allow = true;
  const { svc } = await startedMatch({ commitOk: () => allow });
  const before = JSON.stringify(svc.state);
  allow = false;
  const who = svc.state.players[svc.state.turnIndex];
  const ack = await svc.applyAsLeader({ type: 'DRAW_CARD', playerId: who, actionId: 'x.2' });
  assert.equal(ack.ok, false);
  assert.match(ack.message, /^NO_QUORUM/);
  assert.equal(JSON.stringify(svc.state), before);
  assert.ok(!svc.applied.includes('x.2'), 'não conta como aplicada; o retry pode tentar de novo');
});

test('match: nó que não é líder recusa aplicar (NOT_LEADER)', async () => {
  const svc = new MatchService({ nodeId: 2, isLeader: () => false });
  const ack = await svc.applyAsLeader({ type: 'JOIN', playerId: 'alice', actionId: 'j' });
  assert.equal(ack.ok, false);
  assert.match(ack.message, /^NOT_LEADER/);
});

test('match: erro de regra não gera commit', async () => {
  const { svc, commits } = await startedMatch();
  const notTurn = svc.state.players[(svc.state.turnIndex + 1) % 2];
  const n = commits.length;
  const ack = await svc.applyAsLeader({ type: 'DRAW_CARD', playerId: notTurn, actionId: 'x.3' });
  assert.equal(ack.ok, false);
  assert.match(ack.message, /vez/);
  assert.equal(commits.length, n);
});

test('match: submitAction dá um actionId único a cada ação', async () => {
  const ids = [];
  const svc = new MatchService({
    nodeId: 7,
    route: async (a) => {
      ids.push(a.actionId);
      return { ok: true };
    },
  });
  const r = await svc.submitAction({ type: 'SAY_UNO', playerId: 'a' });
  await svc.submitAction({ type: 'SAY_UNO', playerId: 'a' });
  assert.equal(new Set(ids).size, 2);
  assert.match(ids[0], /^7\./);
  assert.equal(r.actionId, ids[0]);
});
