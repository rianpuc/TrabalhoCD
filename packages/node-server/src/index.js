// Ponto de entrada do NÓ servidor.
// Junta as frentes: gRPC (B), WebSocket (B), coordenação (C), resiliência (D).
//
// Config via variáveis de ambiente (ver docker-compose.yml):
//   NODE_ID      -> id numérico do nó (usado na eleição Bully)
//   GRPC_PORT    -> porta do servidor gRPC (entre nós)
//   WS_PORT      -> porta do WebSocket (browser)
//   PEERS        -> lista dos outros nós, separada por vírgula. Cada item é
//                   "nodeN:porta" (id = N, convenção do docker-compose) ou
//                   "id@host:porta" (ex.: "2@127.0.0.1:50052", p/ rodar local)
//   HEARTBEAT_INTERVAL_MS / HEARTBEAT_TIMEOUT_MS -> opcionais (detector de falha)
//
// Ciclo de vida:
//  1. Sobe gRPC + WS e começa a trocar heartbeats.
//  2. Se nesse intervalo ouvir um líder já ativo (nó voltando após falha),
//     entra como RÉPLICA dele. Senão, dispara a eleição Bully.
//  3. Líder: aplica jogadas (serializadas em ordem de Lamport) e replica o
//     estado completo. Réplicas: encaminham ações ao líder e guardam a cópia.
//  4. Líder some dos heartbeats -> nova eleição -> o vencedor continua a
//     partida a partir do estado replicado.

import { startGrpcServer } from './grpc/server.js';
import { startWsServer } from './ws/server.js';
import { MatchService } from './ws/match-service.js';
import { LamportClock } from './coordination/lamport.js';
import { BullyElection } from './coordination/election.js';
import { LeaderSerializer } from './coordination/mutex.js';
import { FailureDetector, StateReplicator } from './resilience/replication.js';

/** "node2:50051" -> {id:2, target:"node2:50051"}; "2@host:p" -> {id:2, target:"host:p"} */
function parsePeer(entry) {
  const [maybeId, rest] = entry.includes('@') ? entry.split('@') : [null, entry];
  const id = maybeId != null ? Number(maybeId) : Number(/(\d+)/.exec(rest.split(':')[0])?.[1]);
  if (!Number.isInteger(id)) throw new Error(`não consegui extrair o id do peer "${entry}"`);
  return { id, target: rest };
}

const peerList = (process.env.PEERS ?? '').split(',').map((s) => s.trim()).filter(Boolean).map(parsePeer);
const targetOf = new Map(peerList.map((p) => [p.id, p.target]));

const config = {
  nodeId: Number(process.env.NODE_ID ?? 1),
  grpcPort: Number(process.env.GRPC_PORT ?? 50051),
  wsPort: Number(process.env.WS_PORT ?? 8080),
  peers: peerList.map((p) => p.target),
  peerIds: peerList.map((p) => p.id),
  heartbeat: {
    interval: Number(process.env.HEARTBEAT_INTERVAL_MS ?? 1000),
    timeout: Number(process.env.HEARTBEAT_TIMEOUT_MS ?? 3000),
  },
};

const clock = new LamportClock();
const log = (m) => console.log(`[nó ${config.nodeId} L=${clock.get()}] ${m}`);

log(`iniciando… ${JSON.stringify(config)}`);

let grpcNode; // preenchido abaixo; usado nos callbacks via closure
const target = (id) => {
  const t = targetOf.get(id);
  if (!t) throw new Error(`peer desconhecido: ${id}`);
  return t;
};

// --- Coordenação (Frente C) -------------------------------------------------
const election = new BullyElection({
  nodeId: config.nodeId,
  peerIds: config.peerIds,
  transport: {
    sendElection: async (id) => (await grpcNode.sendElection(target(id), { nodeId: config.nodeId })).ok,
    sendCoordinator: (id) => grpcNode.sendCoordinator(target(id), { nodeId: config.nodeId }),
  },
  onLeaderChange: (leaderId) => {
    if (leaderId === config.nodeId) {
      const lamport = replicator.latest()?.lamport ?? 0;
      log(`👑 sou o novo LÍDER (retomando partida do estado replicado, lamport=${lamport})`);
      // Alinha todas as réplicas com o estado que este nó tem.
      replicateNow();
    } else {
      log(`líder agora é o nó ${leaderId}`);
    }
  },
});
const isLeader = () => election.isLeader();

const serializer = new LeaderSerializer(clock);

// --- Resiliência (Frente D) -------------------------------------------------
const detector = new FailureDetector({
  nodeId: config.nodeId,
  peerIds: config.peerIds,
  clock,
  timeouts: config.heartbeat,
  transport: {
    sendHeartbeat: async (id, msg) => {
      const ack = await grpcNode.sendHeartbeat(msg, target(id));
      const ok = ack.ok;
      // O Ack informa o líder que o peer conhece: nó recém-(re)iniciado entra
      // como réplica dele em vez de disputar eleição com estado vazio.
      const known = Number(ack.message);
      if (ok && election.leaderId == null && ack.message && known !== config.nodeId) {
        log(`peer ${id} informa líder ${known} -> entrando como réplica`);
        election.onCoordinator(known);
      }
      // Réplica alcançável mas desatualizada (voltou de falha) -> ressincroniza.
      if (ok && isLeader() && replicator.isBehind(id)) {
        replicator.syncPeer(id).then((synced) => synced && log(`nó ${id} ressincronizado`));
      }
      return ok;
    },
  },
  getLeaderId: () => election.leaderId,
  onLeaderDown: (id) => {
    log(`💀 líder ${id} sem heartbeat há >${config.heartbeat.timeout}ms -> iniciando eleição`);
    election.startElection();
  },
  onPeerDown: (id) => log(`nó ${id} caiu (sem heartbeat)`),
  onPeerUp: (id) => {
    log(`nó ${id} está vivo`);
    // Reintegração: nó que volta recebe o estado atual imediatamente.
    if (isLeader()) replicateNow();
  },
});

const replicator = new StateReplicator({
  nodeId: config.nodeId,
  peerIds: config.peerIds,
  clock,
  isAlive: (id) => detector.isAlive(id),
  transport: {
    sendReplicate: async (id, state) => (await grpcNode.replicateStateTo(target(id), state)).ok,
  },
});

function replicateNow(snapshot = matchService.snapshot()) {
  replicator.replicate(snapshot).then(({ acked, failed }) => {
    if (failed.length) log(`replicação: ok=[${acked}] falhou=[${failed}]`);
  });
}

// --- Partida (Frentes A + B) -------------------------------------------------
const matchService = new MatchService({
  isLeader,
  forwardToLeader: async (action) => {
    const leaderId = election.leaderId;
    if (leaderId == null || leaderId === config.nodeId) {
      return { ok: false, message: 'sem líder no momento (eleição em andamento), tente de novo' };
    }
    try {
      return await grpcNode.forwardAction(target(leaderId), action);
    } catch (err) {
      return { ok: false, message: `falha ao encaminhar ao líder ${leaderId}: ${err.message}` };
    }
  },
  replicate: (snapshot) => { if (isLeader()) replicateNow(snapshot); },
  // Exclusão mútua: mutações entram numa fila única ordenada por Lamport.
  serialize: (action, task) =>
    serializer.enqueue(
      { lamport: Number(action.lamport) || clock.tick(), nodeId: config.nodeId, playerId: action.playerId },
      task,
    ),
  log: (m) => log(`[match] ${m}`),
});

grpcNode = startGrpcServer(config, clock, {
  // Réplica encaminhou uma ação; o líder aplica localmente.
  onForwardAction: (action) => matchService.submitAction(action),
  // Líder replicou novo estado; a réplica valida (Lamport) e restaura.
  onReplicateState: (state) => {
    const ack = replicator.onReplicateState(state);
    if (ack.ok) matchService.onReplicatedState(state);
    return ack;
  },
  onElection: (fromId) => {
    log(`recebeu Election de ${fromId}`);
    return election.onElection(fromId);
  },
  onCoordinator: (leaderId) => election.onCoordinator(leaderId),
  onHeartbeat: (msg) => {
    detector.onHeartbeat(msg);
    // Nó recém-(re)iniciado que ouve um líder ativo entra como réplica dele.
    if (msg.isLeader && election.leaderId == null) election.onCoordinator(Number(msg.nodeId));
    return { ok: true, message: election.leaderId == null ? '' : String(election.leaderId) };
  },
});

const wsNode = startWsServer(config, clock, matchService);
detector.start();

// Bootstrap: dá um ciclo de heartbeat para descobrir um líder existente;
// se não houver, elege.
const bootWait = config.heartbeat.interval * 2;
setTimeout(() => {
  if (election.leaderId == null) {
    log('nenhum líder conhecido -> iniciando eleição Bully');
    election.startElection();
  }
}, bootWait);

log(`pronto. gRPC:${config.grpcPort} WS:${config.wsPort} peers=${JSON.stringify(Object.fromEntries(targetOf))}`);

// Shutdown gracioso (útil no docker stop da demo de falha).
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    log(`recebido ${sig}, encerrando…`);
    detector.stop();
    await Promise.allSettled([grpcNode.close(), wsNode.close()]);
    process.exit(0);
  });
}
