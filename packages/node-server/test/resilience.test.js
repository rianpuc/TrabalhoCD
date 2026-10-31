import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FailureDetector, StateReplicator } from '../src/resilience/replication.js';
import { LamportClock } from '../src/coordination/lamport.js';
import { BullyElection } from '../src/coordination/election.js';

// Relógio físico controlável para os testes.
function fakeNow(start = 0) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

// =========================================================================
// FailureDetector
// =========================================================================

test('detector: peers que respondem ao heartbeat continuam vivos', async () => {
  const now = fakeNow();
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2, 3],
    transport: { sendHeartbeat: async () => true },
    getLeaderId: () => 3,
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(500);
  await fd.beat();
  assert.ok(fd.isAlive(2));
  assert.ok(fd.isAlive(3));
});

test('detector: líder em silêncio além do timeout dispara onLeaderDown uma vez', async () => {
  const now = fakeNow();
  const downs = [];
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2, 3],
    transport: { sendHeartbeat: async (id) => id !== 3 }, // líder 3 caiu
    getLeaderId: () => 3,
    onLeaderDown: (id) => downs.push(id),
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(50);
  await fd.beat();
  assert.deepEqual(downs, []); // ainda dentro do timeout

  now.advance(100);
  await fd.beat();
  await fd.beat(); // não repete o alarme
  assert.deepEqual(downs, [3]);
  assert.ok(!fd.isAlive(3));
  assert.ok(fd.isAlive(2));
});

test('detector: transporte que lança erro conta como falha', async () => {
  const now = fakeNow();
  const downs = [];
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2],
    transport: { sendHeartbeat: async () => { throw new Error('UNAVAILABLE'); } },
    getLeaderId: () => 2,
    onLeaderDown: (id) => downs.push(id),
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(200);
  await fd.beat();
  assert.deepEqual(downs, [2]);
});

test('detector: o próprio líder não se dá como morto', async () => {
  const now = fakeNow();
  let called = false;
  const fd = new FailureDetector({
    nodeId: 3,
    peerIds: [1, 2],
    transport: { sendHeartbeat: async () => false },
    getLeaderId: () => 3,
    onLeaderDown: () => { called = true; },
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(500);
  await fd.beat();
  assert.equal(called, false);
});

test('detector: heartbeat recebido reanima peer e atualiza Lamport', () => {
  const now = fakeNow();
  const ups = [];
  const clock = new LamportClock();
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2],
    getLeaderId: () => 2,
    onPeerUp: (id) => ups.push(id),
    clock,
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(200);
  fd.check();
  assert.ok(!fd.isAlive(2));

  assert.equal(fd.onHeartbeat({ nodeId: 2, isLeader: true, lamport: 10 }), true);
  assert.ok(fd.isAlive(2));
  assert.deepEqual(ups, [2]);
  assert.equal(clock.get(), 11);
});

test('detector: heartbeats enviados levam nodeId, isLeader e lamport', async () => {
  const sent = [];
  const clock = new LamportClock();
  const fd = new FailureDetector({
    nodeId: 3,
    peerIds: [1],
    transport: { sendHeartbeat: async (id, msg) => { sent.push(msg); return true; } },
    getLeaderId: () => 3,
    clock,
  });
  await fd.beat();
  assert.deepEqual(sent, [{ nodeId: 3, isLeader: true, lamport: 1 }]);
});

test('detector + Bully: queda do líder elege o próximo maior id', async () => {
  const now = fakeNow();
  const election = new BullyElection({
    nodeId: 2,
    peerIds: [1, 3],
    transport: {
      sendElection: async () => false, // 3 morto não responde
      sendCoordinator: async () => {},
    },
    timeouts: { election: 10 },
  });
  election.onCoordinator(3);

  const fd = new FailureDetector({
    nodeId: 2,
    peerIds: [1, 3],
    transport: { sendHeartbeat: async (id) => id !== 3 },
    getLeaderId: () => election.leaderId,
    onLeaderDown: () => election.startElection(),
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(200);
  await fd.beat();
  await election._inflight;
  assert.equal(election.leaderId, 2);
});

// =========================================================================
// StateReplicator
// =========================================================================

test('replicação: líder envia estado carimbado a todas as réplicas vivas', async () => {
  const received = {};
  const clock = new LamportClock(4);
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    clock,
    transport: { sendReplicate: async (id, s) => { received[id] = s; return true; } },
  });
  const { acked, failed, state } = await rep.replicate({ match_id: 'm1', current_turn: 'p1' });
  assert.deepEqual(acked.sort(), [1, 2]);
  assert.deepEqual(failed, []);
  assert.equal(state.lamport, 5);
  assert.equal(state.leaderId, '3');
  assert.deepEqual(received[1], state);
  assert.deepEqual(rep.latest(), state);
});

test('replicação: réplica caída ou lenta entra em failed sem travar', async () => {
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    timeout: 20,
    transport: {
      sendReplicate: (id) => (id === 1 ? new Promise(() => {}) : Promise.resolve(true)),
    },
  });
  const { acked, failed } = await rep.replicate({ match_id: 'm1' });
  assert.deepEqual(acked, [2]);
  assert.deepEqual(failed, [1]);
});

test('replicação: peers mortos segundo o detector são pulados', async () => {
  const sentTo = [];
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    isAlive: (id) => id !== 1,
    transport: { sendReplicate: async (id) => { sentTo.push(id); return true; } },
  });
  await rep.replicate({ match_id: 'm1' });
  assert.deepEqual(sentTo, [2]);
});

test('replicação: réplica aplica estado novo e descarta obsoleto', () => {
  const applied = [];
  const clock = new LamportClock();
  const rep = new StateReplicator({ nodeId: 1, clock, onApply: (s) => applied.push(s.lamport) });

  assert.equal(rep.onReplicateState({ match_id: 'm1', lamport: 5 }).ok, true);
  assert.equal(rep.onReplicateState({ match_id: 'm1', lamport: 3 }).ok, false);
  assert.equal(rep.onReplicateState({ match_id: 'm1', lamport: 8 }).ok, true);
  assert.deepEqual(applied, [5, 8]);
  assert.equal(rep.latest().lamport, 8);
  assert.equal(clock.get(), 9);
});

test('replicação: réplica promovida continua do ponto exato e não regride', async () => {
  // nó 2 é réplica; recebe estado do líder 3 e depois vira líder.
  const clock = new LamportClock();
  const sent = [];
  const rep = new StateReplicator({
    nodeId: 2,
    peerIds: [1, 3],
    clock,
    isAlive: (id) => id !== 3,
    transport: { sendReplicate: async (id, s) => { sent.push([id, s]); return true; } },
  });
  rep.onReplicateState({ match_id: 'm1', current_turn: 'p2', lamport: 20, leaderId: '3' });

  const resumed = rep.latest();
  assert.equal(resumed.current_turn, 'p2');

  const { state } = await rep.replicate({ ...resumed, current_turn: 'p3' });
  assert.ok(state.lamport > 20); // novos estados sempre vencem os antigos
  assert.equal(state.leaderId, '2');
  assert.deepEqual(sent.map(([id]) => id), [1]);
});

test('replicação: réplica que falhou fica para trás e é ressincronizada', async () => {
  let up = false;
  const got = [];
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1],
    transport: { sendReplicate: async (id, s) => { if (!up) return false; got.push(s.matchId); return true; } },
  });
  await rep.replicate({ matchId: 'm1' });
  assert.ok(rep.isBehind(1));

  up = true; // nó 1 voltou
  assert.equal(await rep.syncPeer(1), true);
  assert.ok(!rep.isBehind(1));
  assert.deepEqual(got, ['m1']);
});

test('replicação: peer morto (isAlive=false) é marcado como para trás', async () => {
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1],
    isAlive: () => false,
    transport: { sendReplicate: async () => true },
  });
  await rep.replicate({ matchId: 'm1' });
  assert.ok(rep.isBehind(1));
});
