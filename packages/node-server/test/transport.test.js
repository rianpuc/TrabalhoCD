// Testes de integração do transporte: WebSocket (browser) e gRPC entre nós.
// Sobem um nó real (gRPC + WebSocket) como líder e exercitam o fluxo browser->nó:
// JoinMatch de 2 jogadores -> partida inicia -> StateUpdate -> jogada/erro.
//
// gRPC aqui serve só para o MatchService existir com seus ganchos; não há peers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';

import { LamportClock } from '../src/coordination/lamport.js';
import { startGrpcServer } from '../src/grpc/server.js';
import { startWsServer } from '../src/ws/server.js';
import { MatchService } from '../src/ws/match-service.js';

// Portas altas para evitar colisão com o ambiente.
let PORT = 59100;
const nextPorts = () => ({ grpcPort: PORT++, wsPort: PORT++ });

/** Sobe um nó líder isolado (sem peers) e devolve helpers de teardown. */
function startLeaderNode() {
  const { grpcPort, wsPort } = nextPorts();
  const config = { nodeId: 1, grpcPort, wsPort, peers: [] };
  const clock = new LamportClock();

  const matchService = new MatchService({
    isLeader: () => true,
    forwardToLeader: async () => ({ ok: false, message: 'líder não encaminha' }),
    replicate: () => {},
    log: () => {},
  });

  const grpcNode = startGrpcServer(config, clock, {
    onForwardAction: (a) => matchService.submitAction(a),
    onReplicateState: (s) => matchService.onReplicatedState(s),
  });
  const wsNode = startWsServer(config, clock, matchService);

  return {
    wsPort,
    close: async () => { await Promise.allSettled([grpcNode.close(), wsNode.close()]); },
  };
}

/** Conecta um cliente WS e devolve util para enviar/esperar mensagens. */
async function connectClient(wsPort) {
  const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`);
  await once(ws, 'open');
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    inbox.push(msg);
    const w = waiters.shift();
    if (w) w(msg);
  });
  return {
    ws,
    send: (obj) => ws.send(JSON.stringify(obj)),
    // Espera a próxima mensagem que satisfaça `pred` (ou a próxima, se omitido).
    next: (pred) =>
      new Promise((resolve) => {
        const idx = inbox.findIndex((m) => (pred ? pred(m) : true));
        if (idx !== -1) return resolve(inbox.splice(idx, 1)[0]);
        waiters.push(function check(m) {
          if (pred && !pred(m)) { waiters.push(check); return; }
          resolve(m);
        });
      }),
    close: () => ws.close(),
  };
}

test('WS: 2 jogadores entram, a partida inicia e cada um recebe sua mão', async () => {
  const node = startLeaderNode();
  const a = await connectClient(node.wsPort);
  const b = await connectClient(node.wsPort);
  try {
    a.send({ type: 'JoinMatch', playerId: 'alice' });
    b.send({ type: 'JoinMatch', playerId: 'bob' });

    const stateA = await a.next((m) => m.type === 'StateUpdate' && m.state?.hand);
    const stateB = await b.next((m) => m.type === 'StateUpdate' && m.state?.hand);

    assert.equal(stateA.state.players.length, 2);
    assert.equal(stateA.state.hand.length, 7, 'alice começa com 7 cartas');
    assert.equal(stateB.state.hand.length, 7, 'bob começa com 7 cartas');
    assert.ok(['alice', 'bob'].includes(stateA.state.currentTurn));
    // A mão privada é só do dono: o StateUpdate de alice traz a mão de alice.
    assert.equal(stateA.you, 'alice');
    assert.equal(stateB.you, 'bob');
  } finally {
    a.close(); b.close();
    await node.close();
  }
});

test('WS: jogar fora da vez retorna Error', async () => {
  const node = startLeaderNode();
  const a = await connectClient(node.wsPort);
  const b = await connectClient(node.wsPort);
  try {
    a.send({ type: 'JoinMatch', playerId: 'alice' });
    b.send({ type: 'JoinMatch', playerId: 'bob' });

    const sA = await a.next((m) => m.type === 'StateUpdate' && m.state?.hand);
    const sB = await b.next((m) => m.type === 'StateUpdate' && m.state?.hand);
    // Descobre quem NÃO é a vez e tenta jogar uma carta da própria mão.
    const aIsTurn = sA.state.currentTurn === 'alice';
    const outOfTurn = aIsTurn ? b : a;
    const someCard = (aIsTurn ? sB.state.hand : sA.state.hand)[0];

    outOfTurn.send({ type: 'PlayCard', card: someCard });
    const err = await outOfTurn.next((m) => m.type === 'Error');
    assert.match(err.message, /vez/i);
  } finally {
    a.close(); b.close();
    await node.close();
  }
});

test('WS: mensagem malformada retorna Error e não derruba o nó', async () => {
  const node = startLeaderNode();
  const a = await connectClient(node.wsPort);
  try {
    a.ws.send('isto não é json');
    const err = await a.next((m) => m.type === 'Error');
    assert.match(err.message, /inválida|JSON/i);
  } finally {
    a.close();
    await node.close();
  }
});

test('gRPC: réplica encaminha ForwardAction ao líder e recebe Ack', async () => {
  // Líder (id maior) e réplica (id menor) reais, conversando por gRPC.
  const leaderPorts = nextPorts();
  const replicaPorts = nextPorts();

  const clockL = new LamportClock();
  const clockR = new LamportClock();

  // Handler do líder captura a ação encaminhada.
  let received = null;
  const grpcLeader = startGrpcServer(
    { nodeId: 2, grpcPort: leaderPorts.grpcPort, peers: [] },
    clockL,
    {
      onForwardAction: (action) => {
        received = action;
        return { ok: true, message: 'aplicado no líder' };
      },
    },
  );

  // Réplica conhece o líder como peer.
  const leaderTarget = `127.0.0.1:${leaderPorts.grpcPort}`;
  const grpcReplica = startGrpcServer(
    { nodeId: 1, grpcPort: replicaPorts.grpcPort, peers: [leaderTarget] },
    clockR,
    {},
  );

  try {
    const action = { matchId: 'm1', playerId: 'alice', type: 'DRAW_CARD' };
    const ack = await grpcReplica.forwardAction(leaderTarget, action);

    assert.equal(ack.ok, true);
    assert.equal(ack.message, 'aplicado no líder');
    assert.ok(received, 'o líder recebeu a ação encaminhada');
    assert.equal(received.playerId, 'alice');
    assert.equal(received.type, 'DRAW_CARD');
    // Lamport deve ter avançado em ambos (carimbo de saída + observação na volta).
    assert.ok(clockR.get() > 0 && clockL.get() > 0);
  } finally {
    await Promise.allSettled([grpcLeader.close(), grpcReplica.close()]);
  }
});

// ---- Entrega 2 -------------------------------------------------------------

/** Par de nós gRPC reais: `server` com os handlers dados e `client` que o conhece. */
function grpcPair(handlers, clientConfig = {}) {
  const s = nextPorts();
  const c = nextPorts();
  const server = startGrpcServer({ nodeId: 2, grpcPort: s.grpcPort, peers: [] }, new LamportClock(), handlers);
  const target = `127.0.0.1:${s.grpcPort}`;
  const client = startGrpcServer({ nodeId: 1, grpcPort: c.grpcPort, peers: [target], ...clientConfig }, new LamportClock(), {});
  return { server, client, target, close: () => Promise.allSettled([server.close(), client.close()]) };
}

test('gRPC: actionId e época atravessam o transporte; o Ack traz a época de quem respondeu', async () => {
  let received = null;
  const p = grpcPair({
    getTerm: () => 7,
    onForwardAction: (a) => {
      received = a;
      return { ok: true, message: 'v=3' };
    },
  });
  try {
    const ack = await p.client.forwardAction(p.target, { playerId: 'bob', type: 'SAY_UNO', actionId: '1.abc.9', originNode: 1 });
    assert.equal(received.actionId, '1.abc.9');
    assert.equal(received.originNode, 1);
    assert.equal(ack.term, 7);
    assert.equal(ack.message, 'v=3');
  } finally {
    await p.close();
  }
});

test('gRPC: FetchState devolve a cópia do nó (com época e versão)', async () => {
  const p = grpcPair({
    onFetchState: () => ({ matchId: 'match-1', term: 3, version: 42, engineState: '{"applied":["a"]}' }),
  });
  try {
    const st = await p.client.fetchState(p.target, { nodeId: 1, term: 3 });
    assert.equal(st.term, 3);
    assert.equal(st.version, 42);
    assert.equal(JSON.parse(st.engineState).applied[0], 'a');
  } finally {
    await p.close();
  }
});

test('gRPC: peer travado estoura o prazo (DEADLINE_EXCEEDED) em vez de pendurar', async () => {
  const p = grpcPair(
    { onHeartbeat: () => new Promise(() => {}) }, // aceita a chamada e nunca responde
    { deadlines: { Heartbeat: 150 } },
  );
  try {
    const t0 = Date.now();
    await assert.rejects(p.client.sendHeartbeat({ nodeId: 1 }, p.target), (err) => err.code === 4);
    assert.ok(Date.now() - t0 < 1000);
  } finally {
    await p.close();
  }
});
