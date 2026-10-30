// Ponto de entrada do NÓ servidor.
// Junta as frentes: gRPC (P2), WebSocket (P2), coordenação (P3), resiliência (P4).
//
// Config via variáveis de ambiente (ver docker-compose.yml):
//   NODE_ID      -> id numérico do nó (usado na eleição Bully)
//   GRPC_PORT    -> porta do servidor gRPC (entre nós)
//   WS_PORT      -> porta do WebSocket (browser)
//   PEERS        -> lista "host:porta" dos outros nós, separada por vírgula

import { startGrpcServer } from './grpc/server.js';
import { startWsServer } from './ws/server.js';
import { LamportClock } from './coordination/lamport.js';

const config = {
  nodeId: Number(process.env.NODE_ID ?? 1),
  grpcPort: Number(process.env.GRPC_PORT ?? 50051),
  wsPort: Number(process.env.WS_PORT ?? 8080),
  peers: (process.env.PEERS ?? '').split(',').filter(Boolean),
};

const clock = new LamportClock();

console.log(`[nó ${config.nodeId}] iniciando…`, config);

// TODO(P2): implementar servidor gRPC em grpc/server.js
startGrpcServer(config, clock);
// TODO(P2): implementar servidor WebSocket em ws/server.js
startWsServer(config, clock);
// TODO(P3): eleição de líder (Bully) + exclusão mútua
// TODO(P4): heartbeat + detecção de falha + replicação de estado

console.log(`[nó ${config.nodeId}] pronto. gRPC:${config.grpcPort} WS:${config.wsPort}`);
