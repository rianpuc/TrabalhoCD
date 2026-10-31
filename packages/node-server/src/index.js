// Ponto de entrada do NÓ servidor.
// Junta as frentes: gRPC (B), WebSocket (B), coordenação (C), resiliência (D).
//
// Config via variáveis de ambiente (ver docker-compose.yml):
//   NODE_ID      -> id numérico do nó (usado na eleição Bully)
//   GRPC_PORT    -> porta do servidor gRPC (entre nós)
//   WS_PORT      -> porta do WebSocket (browser)
//   PEERS        -> lista "host:porta" dos outros nós, separada por vírgula
//   LEADER_ID    -> (provisório, frente B) id do líder fixo até a eleição (C) existir

import { startGrpcServer } from './grpc/server.js';
import { startWsServer } from './ws/server.js';
import { MatchService } from './ws/match-service.js';
import { LamportClock } from './coordination/lamport.js';

const config = {
  nodeId: Number(process.env.NODE_ID ?? 1),
  grpcPort: Number(process.env.GRPC_PORT ?? 50051),
  wsPort: Number(process.env.WS_PORT ?? 8080),
  peers: (process.env.PEERS ?? '').split(',').filter(Boolean),
  // Provisório: até a eleição (Frente C) definir o líder dinamicamente, usamos
  // um líder fixo. Convenção: LEADER_ID, ou o menor id entre {nós} (node1).
  leaderId: Number(process.env.LEADER_ID ?? 1),
};

const clock = new LamportClock();
const log = (m) => console.log(`[nó ${config.nodeId}] ${m}`);

log(`iniciando… ${JSON.stringify(config)}`);

// --- Papel de líder (provisório da Frente B) -------------------------------
// A Frente C (eleição Bully) deve substituir `isLeader`/`leaderTarget` por algo
// dinâmico. Enquanto isso, o líder é fixo via config para o jogo já rodar.
const isLeader = () => config.nodeId === config.leaderId;

// Mapeia o id do líder para o endereço gRPC do peer correspondente.
// peers chegam como "nodeN:50051" na mesma ordem dos outros ids.
function leaderTarget() {
  if (isLeader()) return null;
  // Heurística simples p/ docker-compose: o líder é "node<leaderId>:<grpcPort>".
  return `node${config.leaderId}:${config.grpcPort}`;
}

// --- gRPC: precisa ser criado antes do MatchService p/ encaminhar/replicar ---
let grpcNode; // preenchido abaixo; usado nos callbacks via closure

const matchService = new MatchService({
  isLeader,
  forwardToLeader: async (action) => {
    const target = leaderTarget();
    if (!target) return { ok: false, message: 'este nó é o líder, mas sem partida' };
    try {
      return await grpcNode.forwardAction(target, action);
    } catch (err) {
      return { ok: false, message: `falha ao encaminhar ao líder: ${err.message}` };
    }
  },
  replicate: (gameState) => {
    if (grpcNode) grpcNode.replicateState(gameState);
  },
  log: (m) => console.log(`[match nó ${config.nodeId}] ${m}`),
});

grpcNode = startGrpcServer(config, clock, {
  // Réplica encaminhou uma ação; o líder aplica localmente.
  onForwardAction: (action) => matchService.submitAction(action),
  // Líder replicou novo estado; a réplica atualiza sua cópia.
  onReplicateState: (state) => matchService.onReplicatedState(state),
  // Ganchos p/ Frentes C e D (ainda stubs): só logam por enquanto.
  onElection: (nodeId) => log(`recebeu Election de ${nodeId} (TODO Frente C)`),
  onCoordinator: (nodeId) => log(`novo coordenador anunciado: ${nodeId} (TODO Frente C)`),
  onHeartbeat: (msg) => { /* TODO Frente D: alimentar o detector de falha */ },
});

const wsNode = startWsServer(config, clock, matchService);

log(`pronto. gRPC:${config.grpcPort} WS:${config.wsPort} | líder=${config.leaderId}`);

// Shutdown gracioso (útil no docker stop da demo de falha).
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    log(`recebido ${sig}, encerrando…`);
    await Promise.allSettled([grpcNode.close(), wsNode.close()]);
    process.exit(0);
  });
}
