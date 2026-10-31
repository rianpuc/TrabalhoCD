// Carregamento do contrato gRPC (packages/proto/uno.proto) — frente B (Transporte).
// Isolado aqui para ser reusado pelo servidor e pelos clientes de peers.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';

const PROTO_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../proto/uno.proto',
);

// Opções padrão: mantém nomes dos campos como no .proto (camelCase no JS),
// enums como strings (ex.: "PLAY_CARD") para casar com o motor de jogo.
const LOADER_OPTIONS = {
  keepCase: false,
  longs: Number,
  enums: String,
  defaults: true,
  oneofs: true,
};

let cached = null;

/** Carrega (uma vez) o pacote gRPC `uno` a partir do .proto. */
export function loadProto() {
  if (cached) return cached;
  const packageDef = protoLoader.loadSync(PROTO_PATH, LOADER_OPTIONS);
  const loaded = grpc.loadPackageDefinition(packageDef);
  cached = loaded.uno;
  return cached;
}

export { PROTO_PATH };
