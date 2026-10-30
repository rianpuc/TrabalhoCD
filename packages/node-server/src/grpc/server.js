// Servidor gRPC entre nós — frente P2.
// Carrega o contrato de packages/proto/uno.proto e implementa o serviço UnoNode.

import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PROTO_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../proto/uno.proto',
);

export function startGrpcServer(config, clock) {
  // TODO(P2):
  //  1. carregar o proto com @grpc/proto-loader
  //  2. criar grpc.Server e registrar handlers de UnoNode:
  //     ForwardAction, ReplicateState, Election, Coordinator, Heartbeat
  //  3. bindAsync em 0.0.0.0:config.grpcPort
  console.log(`[grpc] (stub) usaria o proto em ${PROTO_PATH} na porta ${config.grpcPort}`);
}
