// Servidor gRPC entre nós. Carrega o contrato de packages/proto/uno.proto,
// implementa o serviço UnoNode e cria os clientes para os peers.
//
// O transporte é burro: não conhece regra de jogo, eleição ou replicação.
// Ele recebe `handlers` do orquestrador e os chama quando uma RPC chega. Toda
// mensagem é carimbada/observada com Lamport.
//
// Entrega 2 — falhas de comunicação:
//  - TODA chamada a um peer tem prazo (deadline). Sem isso, um nó travado
//    (conexão aberta, sem resposta) deixava a chamada pendurada para sempre e
//    congelava o detector de falhas e a eleição. Ao estourar o prazo, o gRPC
//    devolve DEADLINE_EXCEEDED (código 4), que a camada de retry trata como
//    falha transitória.
//  - Toda resposta (Ack) leva a época (term) de quem respondeu, para um líder
//    antigo descobrir que caducou.

import grpc from '@grpc/grpc-js';
import { loadProto } from './proto.js';
import { stampOutgoing, observeIncoming } from '../coordination/lamport.js';

const CHANNEL_OPTIONS = {
  // Backoff de reconexão curto: um nó que volta após falha precisa ser
  // alcançável em ~1s (o padrão do grpc-js cresce até 120s).
  'grpc.initial_reconnect_backoff_ms': 300,
  'grpc.min_reconnect_backoff_ms': 300,
  'grpc.max_reconnect_backoff_ms': 1000,
};

/** Prazo (ms) de cada RPC. Pode ser sobrescrito por config.deadlines. */
export const DEFAULT_DEADLINES = Object.freeze({
  Heartbeat: 500,
  Election: 1000,
  Coordinator: 1000,
  ReplicateState: 1000,
  FetchState: 1000,
  // O líder pode precisar esperar a recuperação e o quórum antes de responder.
  ForwardAction: 3000,
});

/**
 * Sobe o servidor gRPC deste nó e conecta clientes aos peers.
 *
 * @param {object} config  { nodeId, grpcPort, peers: string[], deadlines?: {...} }
 * @param {import('../coordination/lamport.js').LamportClock} clock
 * @param {object} handlers callbacks de aplicação. Todos opcionais:
 *   - onForwardAction(action) -> Promise<Ack-like> | Ack-like
 *   - onReplicateState(state) -> Ack-like
 *   - onElection(nodeId, term) -> boolean (OK do Bully)
 *   - onCoordinator(nodeId, term) -> boolean (aceito?)
 *   - onHeartbeat(msg)        -> Ack-like
 *   - onFetchState(query)     -> GameState
 *   - getTerm()               -> época atual (vai em todo Ack)
 * @returns {object} API para falar com os peers.
 */
export function startGrpcServer(config, clock, handlers = {}) {
  const proto = loadProto();
  const server = new grpc.Server();
  const deadlines = { ...DEFAULT_DEADLINES, ...(config.deadlines ?? {}) };
  const currentTerm = () => Number(handlers.getTerm?.() ?? 0) || 0;

  // Envolve um handler de aplicação numa RPC que responde Ack, cuidando de:
  //  - observar Lamport da mensagem recebida;
  //  - responder Ack (carimbado com Lamport e época) ou propagar erro como Ack.
  const wrap = (fn) => (call, callback) => {
    const req = call.request ?? {};
    observeIncoming(clock, req);
    Promise.resolve()
      .then(() => (fn ? fn(req) : { ok: true, message: '' }))
      .then((result) => {
        const ack = normalizeAck(result, currentTerm());
        callback(null, stampOutgoing(clock, ack));
      })
      .catch((err) => {
        const ack = { ok: false, message: String(err?.message ?? err), term: currentTerm() };
        callback(null, stampOutgoing(clock, ack));
      });
  };

  server.addService(proto.UnoNode.service, {
    ForwardAction: wrap((req) => handlers.onForwardAction?.(req)),
    // Handlers podem devolver um Ack (ex.: réplica recusa estado obsoleto;
    // Bully responde OK só se o receptor for maior). Sem retorno => ok.
    ReplicateState: wrap((req) => handlers.onReplicateState?.(req)),
    Election: wrap((req) => {
      const ok = handlers.onElection?.(req.nodeId, req.term);
      return { ok: ok !== false };
    }),
    Coordinator: wrap((req) => {
      const accepted = handlers.onCoordinator?.(req.nodeId, req.term);
      return { ok: accepted !== false, message: accepted === false ? 'época antiga' : '' };
    }),
    // O handler pode devolver um Ack (ex.: message = id do líder conhecido).
    Heartbeat: wrap((req) => handlers.onHeartbeat?.(req)),
    // Devolve um GameState (não um Ack).
    FetchState: (call, callback) => {
      const req = call.request ?? {};
      observeIncoming(clock, req);
      Promise.resolve()
        .then(() => handlers.onFetchState?.(req) ?? {})
        .then((state) => callback(null, stampOutgoing(clock, state)))
        .catch((err) => callback({ code: grpc.status.INTERNAL, message: String(err?.message ?? err) }));
    },
  });

  const addr = `0.0.0.0:${config.grpcPort}`;
  server.bindAsync(addr, grpc.ServerCredentials.createInsecure(), (err, port) => {
    if (err) {
      console.error(`[grpc nó ${config.nodeId}] falha ao bindar ${addr}:`, err.message);
      return;
    }
    console.log(`[grpc nó ${config.nodeId}] escutando em ${addr} (porta ${port})`);
  });

  // ---- Clientes para os peers -------------------------------------------
  // peers: ["node2:50051", "node3:50051", ...] -> um stub UnoNode por peer.
  const peers = (config.peers ?? []).map((target) => ({
    target,
    client: new proto.UnoNode(target, grpc.credentials.createInsecure(), CHANNEL_OPTIONS),
  }));

  // Promisifica uma chamada unária COM PRAZO, carimbando Lamport na saída e
  // observando na volta. Erros saem com .code (status gRPC), .peer e .method.
  const callPeer = (peer, method, message) =>
    new Promise((resolve, reject) => {
      const payload = stampOutgoing(clock, message ?? {});
      const deadline = Date.now() + (deadlines[method] ?? 1000);
      peer.client[method](payload, { deadline }, (err, reply) => {
        if (err) {
          err.peer = peer.target;
          err.method = method;
          return reject(err);
        }
        observeIncoming(clock, reply ?? {});
        resolve(reply);
      });
    });

  // Dispara `method` para TODOS os peers; erros individuais não derrubam os demais.
  const broadcast = (method, message) => Promise.allSettled(peers.map((p) => callPeer(p, method, message)));

  return {
    server,
    peers,
    deadlines,
    /** Encaminha uma ação de jogador a um alvo específico (ex.: o líder). */
    forwardAction: (target, action) => callPeerByTarget(target, 'ForwardAction', action),
    /** Replica o GameState para todas as réplicas. */
    replicateState: (state) => broadcast('ReplicateState', state),
    /** Replica o GameState para uma réplica específica (resposta individual). */
    replicateStateTo: (target, state) => callPeerByTarget(target, 'ReplicateState', state),
    /** Pede a cópia do estado de um peer (recuperação do novo líder). */
    fetchState: (target, query) => callPeerByTarget(target, 'FetchState', query),
    /** Anuncia-se como coordenador a um peer específico. */
    sendCoordinator: (target, msg) => callPeerByTarget(target, 'Coordinator', msg),
    /** Anuncia candidatura (Bully) a um peer de id maior. */
    sendElection: (target, msg) => callPeerByTarget(target, 'Election', msg),
    /** Anuncia-se como coordenador a todos os peers. */
    announceCoordinator: (msg) => broadcast('Coordinator', msg),
    /** Envia heartbeat a um peer (ou a todos, se target omitido). */
    sendHeartbeat: (msg, target) => (target ? callPeerByTarget(target, 'Heartbeat', msg) : broadcast('Heartbeat', msg)),
    /** Fecha o servidor e os clientes (shutdown gracioso). */
    close: () =>
      new Promise((resolve) => {
        for (const p of peers) p.client.close?.();
        server.tryShutdown(() => resolve());
      }),
  };

  function callPeerByTarget(target, method, message) {
    const peer = peers.find((p) => p.target === target);
    if (!peer) return Promise.reject(new Error(`peer desconhecido: ${target}`));
    return callPeer(peer, method, message);
  }
}

/** Garante que o retorno de um handler vira um Ack válido (com a época). */
function normalizeAck(result, term) {
  if (result == null) return { ok: true, message: '', term };
  if (typeof result === 'object' && 'ok' in result) {
    return { ok: Boolean(result.ok), message: result.message ?? '', term: Number(result.term ?? term) || 0 };
  }
  return { ok: true, message: '', term };
}
