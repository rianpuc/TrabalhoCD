import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FailureDetector, PeerStatus } from '../src/resilience/failure-detector.js';
import { StateReplicator, majority, comparePositions } from '../src/resilience/replication.js';
import { LamportClock } from '../src/coordination/lamport.js';
import { BullyElection } from '../src/coordination/election.js';

// Relógio físico controlável para os testes.
function fakeNow(start = 0) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => {
    t += ms;
  };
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
  now.advance(40);
  await fd.beat();
  assert.deepEqual(downs, []); // ainda dentro do timeout

  now.advance(100);
  await fd.beat();
  await fd.beat(); // não repete o alarme
  assert.deepEqual(downs, [3]);
  assert.ok(!fd.isAlive(3));
  assert.ok(fd.isAlive(2));
});

test('detector: passa por SUSPEITO antes de MORTO', async () => {
  const now = fakeNow();
  const events = [];
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2],
    transport: { sendHeartbeat: async () => false },
    onPeerSuspect: (id) => events.push(['suspeito', id]),
    onPeerDown: (id) => events.push(['morto', id]),
    timeouts: { timeout: 100, suspect: 50 },
    now,
  });
  now.advance(60);
  await fd.beat();
  assert.equal(fd.status(2), PeerStatus.SUSPECT);
  assert.ok(fd.isAlive(2), 'suspeito ainda conta como vivo');
  now.advance(60);
  await fd.beat();
  assert.equal(fd.status(2), PeerStatus.DEAD);
  assert.deepEqual(events, [['suspeito', 2], ['morto', 2]]);
});

test('detector: peer travado (nunca responde) não congela a rodada de heartbeat', async () => {
  const now = fakeNow();
  const downs = [];
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2, 3],
    // 3 aceita a chamada mas nunca responde (ex.: docker pause / partição).
    transport: { sendHeartbeat: (id) => (id === 3 ? new Promise(() => {}) : Promise.resolve(true)) },
    getLeaderId: () => 3,
    onLeaderDown: (id) => downs.push(id),
    timeouts: { timeout: 100, rpc: 20 },
    now,
  });
  now.advance(200);
  await fd.beat(); // na Entrega 1 este await nunca terminava
  assert.deepEqual(downs, [3]);
  assert.ok(fd.isAlive(2));
});

test('detector: transporte que lança erro conta como falha', async () => {
  const now = fakeNow();
  const downs = [];
  const fd = new FailureDetector({
    nodeId: 1,
    peerIds: [2],
    transport: {
      sendHeartbeat: async () => {
        throw new Error('UNAVAILABLE');
      },
    },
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
    onLeaderDown: () => {
      called = true;
    },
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
    onPeerUp: (id, prev) => ups.push([id, prev]),
    clock,
    timeouts: { timeout: 100 },
    now,
  });
  now.advance(200);
  fd.check();
  assert.ok(!fd.isAlive(2));

  assert.equal(fd.onHeartbeat({ nodeId: 2, isLeader: true, lamport: 10 }), true);
  assert.ok(fd.isAlive(2));
  assert.deepEqual(ups, [[2, PeerStatus.DEAD]]);
  assert.equal(clock.get(), 11);
});

test('detector: heartbeats levam nodeId, isLeader, lamport e os campos extras (época, versão)', async () => {
  const sent = [];
  const clock = new LamportClock();
  const fd = new FailureDetector({
    nodeId: 3,
    peerIds: [1],
    transport: {
      sendHeartbeat: async (id, msg) => {
        sent.push(msg);
        return true;
      },
    },
    getLeaderId: () => 3,
    buildHeartbeat: () => ({ term: 4, version: 17 }),
    clock,
  });
  await fd.beat();
  assert.deepEqual(sent, [{ nodeId: 3, isLeader: true, lamport: 1, term: 4, version: 17 }]);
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
  election.onCoordinator(3, 1);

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
  assert.equal(election.term, 2, 'o novo líder inaugura uma época nova');
});

// =========================================================================
// StateReplicator — quórum, época/versão e recuperação
// =========================================================================

/** Réplica de teste: guarda o que recebe e responde como um nó de verdade. */
function makeCluster(ids, { term = 1 } = {}) {
  const nodes = new Map(ids.map((id) => [id, new StateReplicator({ nodeId: id, getTerm: () => term })]));
  return nodes;
}

test('quórum: maioria de um cluster', () => {
  assert.equal(majority(1), 1);
  assert.equal(majority(3), 2);
  assert.equal(majority(5), 3);
  assert.ok(comparePositions({ term: 2, version: 1 }, { term: 1, version: 99 }) > 0, 'época pesa mais que versão');
});

test('replicação (quorum): commit confirmado pela maioria, carimbado com época e versão', async () => {
  const received = {};
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    getTerm: () => 5,
    transport: {
      sendReplicate: async (id, s) => {
        received[id] = s;
        return { ok: true, term: 5 };
      },
    },
  });
  const res = await rep.replicate({ matchId: 'm1', currentTurn: 'p1' });
  assert.equal(res.ok, true);
  assert.equal(res.state.term, 5);
  assert.equal(res.state.version, 1);
  assert.equal(res.state.leaderId, '3');
  await res.done;
  assert.deepEqual(received[1], res.state);
  assert.deepEqual(rep.latest(), res.state);
});

test('replicação (quorum): basta a maioria; não espera a réplica lenta', async () => {
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    timeout: 1000,
    transport: { sendReplicate: (id) => (id === 1 ? new Promise(() => {}) : Promise.resolve(true)) },
  });
  const t0 = Date.now();
  const res = await rep.replicate({ matchId: 'm1' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.acked, [2]);
  assert.ok(Date.now() - t0 < 500, 'respondeu sem esperar o timeout da réplica 1');
});

test('replicação (quorum): sem maioria -> NO_QUORUM e o líder NÃO adota o estado', async () => {
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    timeout: 20,
    transport: { sendReplicate: async () => false },
  });
  const res = await rep.replicate({ matchId: 'm1' });
  assert.equal(res.ok, false);
  assert.match(res.message, /^NO_QUORUM/);
  assert.equal(rep.latest(), null, 'commit não confirmado não vale');
  // A versão nunca é reaproveitada, mesmo após falhar.
  const again = await rep.replicate({ matchId: 'm1' });
  assert.equal(again.state.version, 2);
});

test('replicação (quorum): falha rápida quando nem há nós vivos suficientes', async () => {
  const sent = [];
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    isAlive: () => false,
    transport: {
      sendReplicate: async (id) => {
        sent.push(id);
        return true;
      },
    },
  });
  const res = await rep.replicate({ matchId: 'm1' });
  assert.equal(res.ok, false);
  assert.match(res.message, /NO_QUORUM/);
  assert.deepEqual(sent, [], 'nada é enviado se o commit não pode valer');
  assert.ok(rep.isBehind(1) && rep.isBehind(2));
});

test('replicação (async): responde na hora, sem esperar nenhuma réplica', async () => {
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    mode: 'async',
    transport: { sendReplicate: () => new Promise(() => {}) },
    timeout: 50,
  });
  const res = await rep.replicate({ matchId: 'm1' });
  assert.equal(res.ok, true);
  assert.equal(res.needed, 0);
});

test('replicação (all): uma réplica fora já impede o commit', async () => {
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    mode: 'all',
    isAlive: (id) => id !== 1,
    transport: { sendReplicate: async () => true },
  });
  const res = await rep.replicate({ matchId: 'm1' });
  assert.equal(res.ok, false);
});

test('replicação: réplica aceita posição maior, ignora repetida e recusa a antiga', () => {
  const applied = [];
  const rep = new StateReplicator({ nodeId: 1, getTerm: () => 1, onApply: (s) => applied.push(s.version) });
  assert.equal(rep.onReplicateState({ term: 1, version: 5 }).ok, true);
  assert.equal(rep.onReplicateState({ term: 1, version: 5 }).ok, true, 'reenvio é idempotente');
  assert.equal(rep.onReplicateState({ term: 1, version: 3 }).ok, false);
  assert.equal(rep.onReplicateState({ term: 2, version: 1 }).ok, true, 'época nova vence versão maior');
  assert.deepEqual(applied, [5, 1]);
  assert.deepEqual(rep.position(), { term: 2, version: 1 });
});

test('replicação: réplica recusa estado de um líder de época antiga (fencing)', () => {
  let term = 3;
  const rep = new StateReplicator({ nodeId: 1, getTerm: () => term });
  const ack = rep.onReplicateState({ term: 2, version: 50, leaderId: '3' });
  assert.equal(ack.ok, false);
  assert.match(ack.message, /^STALE_TERM/);
  assert.equal(ack.term, 3, 'a resposta conta ao líder antigo qual é a época atual');
  assert.equal(rep.latest(), null);
});

test('replicação: líder que recebe resposta com época maior é avisado (onHigherTerm)', async () => {
  const seen = [];
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    getTerm: () => 1,
    onHigherTerm: (t, from) => seen.push([t, from]),
    transport: { sendReplicate: async (id) => ({ ok: false, message: 'STALE_TERM', term: id === 1 ? 4 : 1 }) },
  });
  const res = await rep.replicate({ matchId: 'm1' });
  assert.equal(res.ok, false);
  assert.deepEqual(seen, [[4, 1]]);
});

test('recuperação: novo líder adota a cópia mais nova entre as réplicas', async () => {
  const applied = [];
  const copies = {
    1: { term: 1, version: 41, engineState: '{"x":41}' },
    3: { term: 1, version: 40, engineState: '{"x":40}' },
  };
  let term = 1;
  const rep = new StateReplicator({
    nodeId: 2,
    peerIds: [1, 3],
    getTerm: () => term,
    onApply: (s, origin) => applied.push([s.version, origin]),
    transport: { fetchState: async (id) => copies[id] },
  });
  rep.onReplicateState({ term: 1, version: 40, engineState: '{"x":40}' }); // a cópia dele (época 1)
  applied.length = 0;
  term = 2; // venceu a eleição: época 2

  const r = await rep.recover();
  assert.equal(r.ok, true);
  assert.equal(r.adopted, true);
  assert.equal(r.from, 1);
  assert.deepEqual(r.position, { term: 1, version: 41 });
  assert.deepEqual(applied, [[41, 'recover']]);
  assert.deepEqual(r.behind, [3]);
  // O próximo commit continua da versão adotada, com a época nova.
  const res = await rep.replicate({ matchId: 'm1' }, { term: 2 });
  assert.equal(res.state.version, 42);
  assert.equal(res.state.term, 2);
});

test('recuperação: sem resposta da maioria não pode garantir a última jogada', async () => {
  const rep = new StateReplicator({
    nodeId: 2,
    peerIds: [1, 3],
    getTerm: () => 2,
    timeout: 20,
    transport: { fetchState: () => new Promise(() => {}) },
  });
  const r = await rep.recover();
  assert.equal(r.ok, false);
  assert.equal(r.responders, 1);
  assert.equal(r.needed, 2);
});

test('recuperação: se alguém já está numa época maior, este líder desiste', async () => {
  const seen = [];
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    getTerm: () => 2,
    onHigherTerm: (t) => seen.push(t),
    transport: { fetchState: async (id) => ({ term: id === 1 ? 5 : 2, version: 1, engineState: '{}' }) },
  });
  const r = await rep.recover();
  assert.equal(r.stale, true);
  assert.deepEqual(seen, [5]);
});

test('replicação: réplica que falhou fica para trás e é ressincronizada', async () => {
  let up = false;
  const got = [];
  const rep = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    transport: {
      sendReplicate: async (id, s) => {
        if (id === 1 && !up) return false;
        if (id === 1) got.push(s.version);
        return true;
      },
    },
  });
  const res = await rep.replicate({ matchId: 'm1' });
  await res.done;
  assert.ok(rep.isBehind(1));

  up = true; // nó 1 voltou
  assert.equal(await rep.syncPeer(1), true);
  assert.ok(!rep.isBehind(1));
  assert.deepEqual(got, [1]);
});

test('replicação: heartbeat com versão atrasada marca a réplica como para trás', async () => {
  const rep = new StateReplicator({ nodeId: 3, peerIds: [1, 2], transport: { sendReplicate: async () => true } });
  await rep.replicate({ matchId: 'm1' });
  await rep.replicate({ matchId: 'm1' });
  rep.noteReplicaVersion(1, 1);
  rep.noteReplicaVersion(2, 2);
  assert.ok(rep.isBehind(1));
  assert.ok(!rep.isBehind(2));
});

test('replicação: três réplicas reais convergem para a mesma posição', async () => {
  const cluster = makeCluster([1, 2], { term: 1 });
  const leader = new StateReplicator({
    nodeId: 3,
    peerIds: [1, 2],
    getTerm: () => 1,
    transport: { sendReplicate: async (id, s) => cluster.get(id).onReplicateState(s) },
  });
  for (let i = 0; i < 5; i++) {
    const res = await leader.replicate({ matchId: 'm1', n: i });
    await res.done;
  }
  for (const r of cluster.values()) assert.deepEqual(r.position(), { term: 1, version: 5 });
});
