import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LamportClock,
  compareEvents,
  stampOutgoing,
  observeIncoming,
} from '../src/coordination/lamport.js';
import { BullyElection } from '../src/coordination/election.js';
import {
  LeaderSerializer,
  RicartAgrawala,
  MutexState,
} from '../src/coordination/mutex.js';

// =========================================================================
// Lamport
// =========================================================================

test('lamport: tick avança de 1 em 1', () => {
  const c = new LamportClock();
  assert.equal(c.tick(), 1);
  assert.equal(c.tick(), 2);
  assert.equal(c.get(), 2);
});

test('lamport: update aplica max(local, recebido) + 1', () => {
  const c = new LamportClock(5);
  assert.equal(c.update(3), 6); // max(5,3)+1
  assert.equal(c.update(10), 11); // max(6,10)+1
});

test('lamport: compareEvents ordena por timestamp e desempata por nodeId', () => {
  assert.ok(compareEvents({ lamport: 1, nodeId: 2 }, { lamport: 2, nodeId: 1 }) < 0);
  assert.ok(compareEvents({ lamport: 3, nodeId: 1 }, { lamport: 3, nodeId: 2 }) < 0);
  assert.equal(compareEvents({ lamport: 3, nodeId: 1 }, { lamport: 3, nodeId: 1 }), 0);
});

test('lamport: stampOutgoing carimba e avança sem mutar o original', () => {
  const c = new LamportClock();
  const msg = { type: 'PLAY_CARD' };
  const out = stampOutgoing(c, msg);
  assert.equal(out.lamport, 1);
  assert.equal(out.type, 'PLAY_CARD');
  assert.equal(msg.lamport, undefined); // original intacto
});

test('lamport: observeIncoming aplica regra de recepção', () => {
  const c = new LamportClock(4);
  assert.equal(observeIncoming(c, { lamport: 9 }), 10); // max(4,9)+1
});

test('lamport: observeIncoming sem timestamp conta como evento local', () => {
  const c = new LamportClock(4);
  assert.equal(observeIncoming(c, {}), 5);
});

// =========================================================================
// Bully — eleição de líder
// =========================================================================

test('bully: nó com maior id vence sozinho e anuncia', async () => {
  const anuncios = [];
  const el = new BullyElection({
    nodeId: 3,
    peerIds: [1, 2],
    transport: {
      sendElection: async () => false,
      sendCoordinator: async (id) => anuncios.push(id),
    },
  });
  const leader = await el.startElection();
  assert.equal(leader, 3);
  assert.ok(el.isLeader());
  assert.deepEqual(anuncios.sort(), [1, 2]); // anunciou a todos
});

test('bully: nó menor desiste quando um maior responde OK', async () => {
  const el = new BullyElection({
    nodeId: 1,
    peerIds: [2, 3],
    transport: {
      // 2 e 3 estão vivos e respondem OK.
      sendElection: async () => true,
      sendCoordinator: async () => {},
    },
    timeouts: { election: 50, coordinator: 200 },
  });

  const p = el.startElection();
  // Simula o maior (3) anunciando-se líder.
  setTimeout(() => el.onCoordinator(3), 20);
  const leader = await p;
  assert.equal(leader, 3);
  assert.equal(el.leaderId, 3);
  assert.ok(!el.isLeader());
});

test('bully: se o maior some após responder, re-elege', async () => {
  let rodada = 0;
  const el = new BullyElection({
    nodeId: 1,
    peerIds: [2],
    transport: {
      // 1ª rodada: 2 responde OK; depois some (nunca anuncia Coordinator).
      // 2ª rodada: 2 não responde mais -> 1 vence.
      sendElection: async () => {
        rodada += 1;
        return rodada === 1;
      },
      sendCoordinator: async () => {},
    },
    timeouts: { election: 30, coordinator: 40 },
  });
  const leader = await el.startElection();
  assert.equal(leader, 1); // acabou assumindo
  assert.ok(el.isLeader());
});

test('bully: onElection de id menor responde OK (assumo o controle)', () => {
  const el = new BullyElection({
    nodeId: 5,
    peerIds: [1, 9],
    transport: { sendElection: async () => false, sendCoordinator: async () => {} },
  });
  assert.equal(el.onElection(1), true); // menor -> OK
  assert.equal(el.onElection(9), false); // maior -> não bloqueia
});

test('bully: onCoordinator registra líder e dispara callback', () => {
  const mudancas = [];
  const el = new BullyElection({
    nodeId: 2,
    peerIds: [1, 3],
    onLeaderChange: (id) => mudancas.push(id),
  });
  el.onCoordinator(3);
  assert.equal(el.leaderId, 3);
  assert.deepEqual(mudancas, [3]);
});

// ---- Entrega 2: época (term) -------------------------------------------

test('bully/época: cada eleição vencida inaugura uma época nova e a anuncia', async () => {
  const anuncios = [];
  const el = new BullyElection({
    nodeId: 3,
    peerIds: [1, 2],
    transport: { sendCoordinator: async (id, term) => anuncios.push([id, term]) },
  });
  el.observeTerm(4); // já tinha visto a época 4
  await el.startElection();
  assert.equal(el.term, 5);
  assert.deepEqual(anuncios.sort(), [
    [1, 5],
    [2, 5],
  ]);
  // Re-eleição pedida por um nó menor, já sendo líder: não troca de época.
  await el.startElection();
  assert.equal(el.term, 5);
});

test('bully/época: Coordinator de época antiga é recusado', () => {
  const el = new BullyElection({ nodeId: 1, peerIds: [2, 3] });
  assert.equal(el.onCoordinator(2, 7), true);
  assert.equal(el.onCoordinator(3, 6), false, 'líder antigo que voltou não reassume');
  assert.equal(el.leaderId, 2);
  assert.equal(el.term, 7);
});

test('bully/época: mesma época com dois líderes -> vale o maior id', () => {
  const el = new BullyElection({ nodeId: 1, peerIds: [2, 3] });
  el.onCoordinator(2, 3);
  assert.equal(el.onCoordinator(3, 3), true);
  assert.equal(el.onCoordinator(2, 3), false);
  assert.equal(el.leaderId, 3);
});

test('bully/época: líder que vê época maior deixa de ser líder (fencing)', async () => {
  const mudancas = [];
  const el = new BullyElection({
    nodeId: 3,
    peerIds: [1, 2],
    transport: { sendCoordinator: async () => {} },
    onLeaderChange: (id, term) => mudancas.push([id, term]),
  });
  await el.startElection();
  assert.ok(el.isLeader());
  assert.equal(el.observeTerm(9), true);
  assert.ok(!el.isLeader());
  assert.equal(el.leaderId, null);
  assert.deepEqual(mudancas, [
    [3, 1],
    [null, 9],
  ]);
});

test('bully: anúncio que chega ANTES da resposta OK não se perde (corrida da Entrega 1)', async () => {
  let el;
  el = new BullyElection({
    nodeId: 1,
    peerIds: [2, 3],
    transport: {
      // O 3 vence e anuncia antes de a resposta OK dele chegar aqui.
      sendElection: async (id) => {
        if (id === 3) el.onCoordinator(3, 1);
        return true;
      },
      sendCoordinator: async () => {},
    },
    timeouts: { election: 50, coordinator: 5000 },
  });
  const t0 = Date.now();
  const leader = await el.startElection();
  assert.equal(leader, 3);
  assert.ok(Date.now() - t0 < 1000, 'não esperou o timeout do Coordinator');
});

test('bully: peer travado no anúncio não deixa a eleição pendurada', async () => {
  const el = new BullyElection({
    nodeId: 3,
    peerIds: [1, 2],
    transport: { sendCoordinator: (id) => (id === 1 ? new Promise(() => {}) : Promise.resolve()) },
    timeouts: { announce: 30 },
  });
  const leader = await el.startElection();
  assert.equal(leader, 3);
  assert.equal(el.isElecting(), false);
});

// =========================================================================
// Exclusão mútua (1) — serialização no líder
// =========================================================================

test('serializer: executa tarefas uma de cada vez, em ordem de Lamport', async () => {
  const clock = new LamportClock();
  const serializer = new LeaderSerializer(clock);
  const ordem = [];

  // Enfileira fora de ordem; deve executar na ordem de Lamport (2 antes de 5).
  const pB = serializer.enqueue({ lamport: 5, nodeId: 1 }, async () => {
    ordem.push('B');
  });
  const pA = serializer.enqueue({ lamport: 2, nodeId: 1 }, async () => {
    ordem.push('A');
  });
  await Promise.all([pA, pB]);
  assert.deepEqual(ordem, ['A', 'B']);
});

test('serializer: nunca roda duas tarefas concorrentemente', async () => {
  const serializer = new LeaderSerializer(new LamportClock());
  let ativos = 0;
  let maxAtivos = 0;
  const mk = (ts) =>
    serializer.enqueue({ lamport: ts, nodeId: 1 }, async () => {
      ativos += 1;
      maxAtivos = Math.max(maxAtivos, ativos);
      await new Promise((r) => setTimeout(r, 5));
      ativos -= 1;
    });
  await Promise.all([mk(1), mk(2), mk(3)]);
  assert.equal(maxAtivos, 1);
});

// =========================================================================
// Exclusão mútua (2) — Ricart–Agrawala
// =========================================================================

test('ricart-agrawala: entra sozinho quando não há peers', async () => {
  const ra = new RicartAgrawala({
    nodeId: 1,
    peerIds: [],
    clock: new LamportClock(),
  });
  await ra.enter();
  assert.equal(ra.state, MutexState.HELD);
  ra.release();
  assert.equal(ra.state, MutexState.RELEASED);
});

test('ricart-agrawala: só entra após REPLY de todos os peers', async () => {
  const enviados = [];
  const ra = new RicartAgrawala({
    nodeId: 1,
    peerIds: [2, 3],
    clock: new LamportClock(),
    sendRequest: (to, req) => enviados.push({ to, req }),
    sendReply: () => {},
  });
  const p = ra.enter();
  assert.equal(ra.state, MutexState.WANTED);
  assert.equal(enviados.length, 2); // mandou REQUEST a 2 e 3

  ra.onReply(2);
  assert.equal(ra.state, MutexState.WANTED); // falta o 3
  ra.onReply(3);
  await p;
  assert.equal(ra.state, MutexState.HELD);
});

test('ricart-agrawala: adia REPLY enquanto HELD e libera no release', () => {
  const replies = [];
  const ra = new RicartAgrawala({
    nodeId: 2,
    peerIds: [1],
    clock: new LamportClock(),
    sendRequest: () => {},
    sendReply: (to) => replies.push(to),
  });
  // Força estado HELD manualmente.
  ra.state = MutexState.HELD;
  ra.onRequest(1, { lamport: 7 });
  assert.deepEqual(replies, []); // adiado
  ra.release();
  assert.deepEqual(replies, [1]); // liberado no release
});

test('ricart-agrawala: concede na hora quando RELEASED', () => {
  const replies = [];
  const ra = new RicartAgrawala({
    nodeId: 2,
    peerIds: [1],
    clock: new LamportClock(),
    sendReply: (to) => replies.push(to),
  });
  ra.onRequest(1, { lamport: 3 });
  assert.deepEqual(replies, [1]);
});

test('ricart-agrawala: dois pedidos concorrentes — vence o menor (lamport,nodeId)', () => {
  // Nó 2 quer entrar (WANTED). Chega REQUEST do nó 1 com timestamp MENOR.
  // Pela ordem total, o pedido do 1 tem prioridade -> 2 concede (REPLY).
  const replies = [];
  const ra = new RicartAgrawala({
    nodeId: 2,
    peerIds: [1],
    clock: new LamportClock(),
    sendRequest: () => {},
    sendReply: (to) => replies.push(to),
  });
  ra.enter(); // vira WANTED, myRequest com lamport=1, nodeId=2
  // Pedido do 1 com lamport=1 -> desempate por nodeId: 1 < 2 -> 1 ganha.
  ra.onRequest(1, { lamport: 1 });
  assert.deepEqual(replies, [1]);
});
