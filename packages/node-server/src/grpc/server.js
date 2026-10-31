// Servidor gRPC entre nós — frente B (Transporte).
// Carrega o contrato de packages/proto/uno.proto e implementa o serviço UnoNode.
// Também cria clientes para os peers (ForwardAction/ReplicateState/Election/...).
//
// O transporte é "burro": ele NÃO conhece as regras do jogo, da eleição ou da
// replicação. Em vez disso, recebe `handlers` (injetados pelo index.js) e os
// invoca quando uma RPC chega. Toda mensagem é carimbada/observada com Lamport.

import grpc from '@grpc/grpc-js';
import { loadProto } from './proto.js';
import { stampOutgoing, observeIncoming } from '../coordination/lamport.js';

const CHANNEL_OPTIONS = {
  'grpc.initial_reconnect_backoff_ms': 300,
  'grpc.min_reconnect_backoff_ms': 300,
  'grpc.max_reconnect_backoff_ms': 1000,
};

/**
 * Sobe o servidor gRPC deste nó e conecta clientes aos peers.
 *
 * @param {object} config  { nodeId, grpcPort, peers: string[] }
 * @param {import('../coordination/lamport.js').LamportClock} clock
 * @param {object} handlers callbacks de aplicação. Todos opcionais:
 *   - onForwardAction(action) -> Promise<Ack-like> | Ack-like
 *   - onReplicateState(state) -> void
 *   - onElection(nodeId)      -> void
 *   - onCoordinator(nodeId)   -> void
 *   - onHeartbeat(msg)        -> void
 * @returns {object} API para falar com os peers.
 */
export function startGrpcServer(config, clock, handlers = {}) {
  const proto = loadProto();
  const server = new grpc.Server();

  // Envolve um handler de aplicação numa RPC gRPC, cuidando de:
  //  - observar Lamport da mensagem recebida;
  //  - responder Ack (carimbado) ou propagar erro.
  const wrap = (fn) => (call, callback) => {
    const req = call.request ?? {};
    observeIncoming(clock, req);
    Promise.resolve()
      .then(() => (fn ? fn(req) : { ok: true, message: '' }))
      .then((result) => {
        const ack = normalizeAck(result);
        callback(null, stampOutgoing(clock, ack));
      })
      .catch((err) => {
        callback(null, stampOutgoing(clock, { ok: false, message: String(err?.message ?? err) }));
      });
  };

  server.addService(proto.UnoNode.service, {
    ForwardAction: wrap((req) => handlers.onForwardAction?.(req)),
    // Handlers podem devolver um Ack (ex.: réplica recusa estado obsoleto;
    // Bully responde OK só se o receptor for maior). Sem retorno => ok.
    ReplicateState: wrap((req) => handlers.onReplicateState?.(req)),
    Election: wrap((req) => {
      const ok = handlers.onElection?.(req.nodeId);
      return { ok: ok !== false };
    }),
    Coordinator: wrap((req) => { handlers.onCoordinator?.(req.nodeId); return { ok: true }; }),
    // O handler pode devolver um Ack (ex.: message = id do líder conhecido).
    Heartbeat: wrap((req) => handlers.onHeartbeat?.(req)),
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
    // Backoff de reconexão curto: um nó que volta após falha precisa ser
    // alcançável em ~1s (o padrão do grpc-js cresce até 120s).
    client: new proto.UnoNode(target, grpc.credentials.createInsecure(), CHANNEL_OPTIONS),
  }));

  // Promisifica uma chamada unária, carimbando Lamport na saída e observando na volta.
  const callPeer = (peer, method, message) =>
    new Promise((resolve, reject) => {
      const payload = stampOutgoing(clock, message ?? {});
      peer.client[method](payload, (err, ack) => {
        if (err) return reject(err);
        observeIncoming(clock, ack ?? {});
        resolve(ack);
      });
    });

  // Dispara `method` para TODOS os peers; erros individuais não derrubam os demais.
  const broadcast = (method, message) =>
    Promise.allSettled(peers.map((p) => callPeer(p, method, message)));

  return {
    server,
    peers,
    /** Encaminha uma ação de jogador a um alvo específico (ex.: o líder). */
    forwardAction: (target, action) => callPeerByTarget(target, 'ForwardAction', action),
    /** Replica o GameState para todas as réplicas. */
    replicateState: (state) => broadcast('ReplicateState', state),
    /** Replica o GameState para uma réplica específica (resposta individual). */
    replicateStateTo: (target, state) => callPeerByTarget(target, 'ReplicateState', state),
    /** Anuncia-se como coordenador a um peer específico. */
    sendCoordinator: (target, msg) => callPeerByTarget(target, 'Coordinator', msg),
    /** Anuncia candidatura (Bully) a um peer de id maior. */
    sendElection: (target, msg) => callPeerByTarget(target, 'Election', msg),
    /** Anuncia-se como coordenador a todos os peers. */
    announceCoordinator: (msg) => broadcast('Coordinator', msg),
    /** Envia heartbeat a um peer (ou a todos, se target omitido). */
    sendHeartbeat: (msg, target) =>
      target ? callPeerByTarget(target, 'Heartbeat', msg) : broadcast('Heartbeat', msg),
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

/** Garante que o retorno de um handler vira um Ack válido. */
function normalizeAck(result) {
  if (result == null) return { ok: true, message: '' };
  if (typeof result === 'object' && 'ok' in result) {
    return { ok: Boolean(result.ok), message: result.message ?? '' };
  }
  return { ok: true, message: '' };
}
