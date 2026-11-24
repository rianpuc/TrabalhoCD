// Ponto de entrada do nó servidor. Junta as quatro partes: gRPC, WebSocket,
// coordenação e resiliência. É só o orquestrador: os algoritmos moram em
// coordination/ e resilience/ e recebem o transporte por callbacks.
//
// Config por variável de ambiente (ver docker-compose.yml e README):
//   NODE_ID    -> id numérico do nó (usado na eleição Bully)
//   GRPC_PORT  -> porta gRPC (entre nós)
//   WS_PORT    -> porta WebSocket (browser)
//   PEERS      -> os outros nós, separados por vírgula: "nodeN:porta" ou
//                 "id@host:porta" (ex.: "2@127.0.0.1:50052", pra rodar local)
//   HEARTBEAT_INTERVAL_MS (1000) / HEARTBEAT_TIMEOUT_MS (3000)
//   ELECTION_TIMEOUT_MS (1500) / COORDINATOR_TIMEOUT_MS (3000)
//   REPLICATION_MODE (quorum | async | all) / REPLICATION_TIMEOUT_MS (1000)
//   RETRY_MAX (8) / RETRY_BASE_MS (250) / RETRY_MAX_DELAY_MS (2000)
//   DEDUP_WINDOW (256)   -> quantos actionIds o líder lembra
//   EVENTS=1             -> imprime eventos JSON para os experimentos
//   LOG_QUIET=JOGO       -> silencia etiquetas de log (benchmarks)
//
// Ciclo de vida:
//  1. sobe gRPC + WS e começa os heartbeats;
//  2. se ouvir um líder ativo, entra como réplica dele; se ficar sem líder por
//     2 intervalos, abre a eleição Bully;
//  3. quem vence: nova época -> RECUPERAÇÃO (consulta as réplicas e adota a
//     cópia mais nova) -> regrava com a época nova -> passa a aceitar jogadas;
//  4. líder: cada jogada entra na fila serial (Lamport), vira um estado novo e
//     só é confirmada depois do commit com quórum;
//  5. réplica: encaminha jogadas ao líder com retry/backoff e guarda a cópia;
//  6. líder some dos heartbeats -> nova eleição (volta ao passo 3).

import { startGrpcServer } from './grpc/server.js';
import { startWsServer } from './ws/server.js';
import { MatchService } from './ws/match-service.js';
import { LamportClock } from './coordination/lamport.js';
import { BullyElection } from './coordination/election.js';
import { LeaderSerializer } from './coordination/mutex.js';
import { FailureDetector, PeerStatus } from './resilience/failure-detector.js';
import { StateReplicator } from './resilience/replication.js';
import {
  retryWithBackoff,
  withTimeout,
  backoffDelay,
  isTransientAck,
  transientAck,
  TransientError,
  ErrorCode,
} from './resilience/retry.js';
import { createNodeLogger, Tag } from './resilience/logger.js';

/** "node2:50051" -> {id:2, target:"node2:50051"}; "2@host:p" -> {id:2, target:"host:p"} */
function parsePeer(entry) {
  const [maybeId, rest] = entry.includes('@') ? entry.split('@') : [null, entry];
  const id = maybeId != null ? Number(maybeId) : Number(/(\d+)/.exec(rest.split(':')[0])?.[1]);
  if (!Number.isInteger(id)) throw new Error(`não consegui extrair o id do peer "${entry}"`);
  return { id, target: rest };
}

const env = process.env;
const num = (v, d) => (v == null || v === '' ? d : Number(v));

const peerList = (env.PEERS ?? '').split(',').map((s) => s.trim()).filter(Boolean).map(parsePeer);
const targetOf = new Map(peerList.map((p) => [p.id, p.target]));

const config = {
  nodeId: num(env.NODE_ID, 1),
  grpcPort: num(env.GRPC_PORT, 50051),
  wsPort: num(env.WS_PORT, 8080),
  peers: peerList.map((p) => p.target),
  peerIds: peerList.map((p) => p.id),
  heartbeat: {
    interval: num(env.HEARTBEAT_INTERVAL_MS, 1000),
    timeout: num(env.HEARTBEAT_TIMEOUT_MS, 3000),
  },
  election: {
    election: num(env.ELECTION_TIMEOUT_MS, 1500),
    coordinator: num(env.COORDINATOR_TIMEOUT_MS, 3000),
  },
  replication: {
    mode: env.REPLICATION_MODE ?? 'quorum',
    timeout: num(env.REPLICATION_TIMEOUT_MS, 1000),
  },
  retry: {
    retries: num(env.RETRY_MAX, 8),
    baseMs: num(env.RETRY_BASE_MS, 250),
    maxMs: num(env.RETRY_MAX_DELAY_MS, 2000),
  },
  dedupWindow: num(env.DEDUP_WINDOW, 256),
};
const { nodeId } = config;
const clusterSize = config.peerIds.length + 1;

const clock = new LamportClock();
let election; // criado abaixo; o logger só lê a época depois
const { log, event } = createNodeLogger({ nodeId, clock, getTerm: () => election?.term ?? 0 });
const fmt = (p) => `(T=${p.term}, v=${p.version})`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GRPC_STATUS = { 1: 'CANCELLED', 4: 'DEADLINE_EXCEEDED', 14: 'UNAVAILABLE' };
const describe = (err) =>
  typeof err?.code === 'number' ? `gRPC ${GRPC_STATUS[err.code] ?? err.code}` : String(err?.message ?? err);

log(`iniciando… ${JSON.stringify(config)}`);

let grpcNode; // preenchido abaixo; usado nos callbacks via closure
const target = (id) => {
  const t = targetOf.get(id);
  if (!t) throw new Error(`peer desconhecido: ${id}`);
  return t;
};

// =============================================================================
// Coordenação: eleição Bully com época
// =============================================================================
election = new BullyElection({
  nodeId,
  peerIds: config.peerIds,
  timeouts: config.election,
  transport: {
    sendElection: async (id, term) => {
      const ack = await grpcNode.sendElection(target(id), { nodeId, term });
      election.observeTerm(ack.term);
      return ack.ok;
    },
    sendCoordinator: async (id, term) => {
      const ack = await grpcNode.sendCoordinator(target(id), { nodeId, term });
      if (!ack.ok) election.observeTerm(ack.term); // recusado: alguém já está numa época maior
      return ack;
    },
  },
  onLeaderChange: (leaderId, term) => onLeaderChange(leaderId, term),
});

// Portão do líder: jogadas esperam a recuperação terminar antes de mexer no estado.
let leaderReady = Promise.resolve();

function onLeaderChange(leaderId, term) {
  if (leaderId === nodeId) {
    log(Tag.ELECTION, `venci a eleição: sou o líder da época ${term}`);
    event('leader_elected', { term });
    leaderReady = takeOver(term).catch((err) => log(Tag.RECOVERY, `recuperação falhou: ${describe(err)}`));
  } else if (leaderId == null) {
    log(Tag.FAILURE, `existe uma época maior (${term}): deixo de ser líder`);
    event('stepped_down', { term });
  } else {
    log(Tag.ELECTION, `líder agora é o nó ${leaderId} (época ${term})`);
    event('leader_known', { leader: leaderId, term });
  }
}

function startElection(reason) {
  event('election_start', { reason });
  election.startElection().catch((err) => log(Tag.ELECTION, `eleição falhou: ${describe(err)}`));
}

/**
 * Recuperação do novo líder (controle de réplicas): consulta as réplicas,
 * adota a cópia mais nova e regrava com a época nova. Só depois disso as
 * jogadas são aceitas (ver serializeMutation).
 */
async function takeOver(term) {
  const t0 = Date.now();
  log(Tag.RECOVERY, `consultando as réplicas antes de aceitar jogadas (minha cópia: ${fmt(replicator.position())})`);
  let rec = null;
  for (let attempt = 0; election.isLeader() && election.term === term; attempt++) {
    rec = await replicator.recover();
    if (rec.stale) return; // alguém tem época maior; observeTerm já nos rebaixou
    if (rec.ok) break;
    const delay = backoffDelay(attempt, { baseMs: 250, maxMs: 2000 });
    log(
      Tag.QUORUM,
      `só ${rec.responders}/${clusterSize} nós responderam (preciso de ${rec.needed}); sem maioria não dá ` +
        `para garantir a última jogada confirmada. Nova tentativa em ${delay}ms`,
    );
    await sleep(delay);
  }
  if (!election.isLeader() || election.term !== term) return;

  log(
    Tag.RECOVERY,
    rec.adopted
      ? `adotei a cópia do nó ${rec.from} ${fmt(rec.position)}, mais nova que a minha (${rec.responders}/${clusterSize} responderam)`
      : `minha cópia ${fmt(rec.position)} já era a mais nova (${rec.responders}/${clusterSize} responderam)`,
  );
  const res = await matchService.recommit(); // grava a partida com a época nova
  if (!res?.ok) log(Tag.QUORUM, `não consegui gravar a época ${term} no cluster: ${res?.message}`);
  const ms = Date.now() - t0;
  log(Tag.RECOVERY, `partida retomada em ${fmt(replicator.position())} após ${ms}ms; aceitando jogadas`);
  event('recovery_done', { term, version: replicator.position().version, adopted: rec.adopted, from: rec.from, ms });
}

// Exclusão mútua: mutações entram numa fila única ordenada por (Lamport, nó).
const serializer = new LeaderSerializer(clock);
const READY_TIMEOUT_MS = 2000;

function serializeMutation(action, task) {
  const ev = {
    lamport: Number(action.lamport) || clock.tick(),
    nodeId: Number(action.originNode) || nodeId,
    playerId: action.playerId,
  };
  return serializer.enqueue(ev, async () => {
    try {
      await withTimeout(leaderReady, READY_TIMEOUT_MS, { label: 'recuperação do líder' });
    } catch {
      throw new TransientError(ErrorCode.RECOVERING, 'líder ainda recuperando o estado');
    }
    return task();
  });
}

// =============================================================================
// Resiliência: detecção de falhas e replicação
// =============================================================================
const syncing = new Set();
function syncPeer(id) {
  if (syncing.has(id) || !replicator.latest()) return;
  syncing.add(id);
  replicator
    .syncPeer(id)
    .then((ok) => ok && log(Tag.REPLICA, `nó ${id} ressincronizado em ${fmt(replicator.position())}`))
    .finally(() => syncing.delete(id));
}

const detector = new FailureDetector({
  nodeId,
  peerIds: config.peerIds,
  clock,
  timeouts: config.heartbeat,
  buildHeartbeat: () => ({ term: election.term, version: replicator.position().version }),
  transport: {
    sendHeartbeat: async (id, msg) => {
      const ack = await grpcNode.sendHeartbeat(msg, target(id));
      election.observeTerm(ack.term); // um líder antigo descobre aqui que caducou
      // O Ack informa o líder que o peer conhece: nó recém-(re)iniciado entra
      // como réplica dele em vez de disputar eleição com estado vazio.
      const known = Number(ack.message);
      if (ack.ok && election.leaderId == null && ack.message && known !== nodeId) {
        log(Tag.ELECTION, `nó ${id} informa que o líder é o nó ${known} -> entrando como réplica`);
        election.onCoordinator(known, ack.term);
      }
      // Réplica alcançável mas desatualizada (voltou de falha) -> ressincroniza.
      if (ack.ok && election.isLeader() && replicator.isBehind(id)) syncPeer(id);
      return ack.ok;
    },
  },
  getLeaderId: () => election.leaderId,
  onPeerSuspect: (id, silent) => {
    log(Tag.SUSPECT, `nó ${id} sem responder há ${silent}ms (suspeito; ainda não declarado morto)`);
    event('peer_suspect', { peer: id, silentMs: silent });
  },
  onPeerDown: (id, silent) => {
    log(Tag.FAILURE, `nó ${id} declarado MORTO: ${silent}ms sem heartbeat (timeout ${config.heartbeat.timeout}ms)`);
    event('peer_down', { peer: id, silentMs: silent });
  },
  onLeaderDown: (id, silent) => {
    log(Tag.FAILURE, `o LÍDER (nó ${id}) caiu: ${silent}ms sem heartbeat -> iniciando eleição Bully`);
    event('leader_down', { leader: id, silentMs: silent });
    startElection(`líder ${id} caiu`);
  },
  onPeerUp: (id, prev) => {
    if (prev === PeerStatus.DEAD) {
      log(Tag.RECOVERY, `nó ${id} voltou a responder`);
      event('peer_up', { peer: id });
      if (election.isLeader()) syncPeer(id); // reintegração: recebe o estado atual
    } else {
      log(Tag.SUSPECT, `nó ${id} respondeu de novo (suspeita desfeita)`);
    }
  },
});

const replicator = new StateReplicator({
  nodeId,
  peerIds: config.peerIds,
  clock,
  mode: config.replication.mode,
  timeout: config.replication.timeout,
  isAlive: (id) => detector.isAlive(id),
  getTerm: () => election.term,
  transport: {
    sendReplicate: (id, state) => grpcNode.replicateStateTo(target(id), state),
    fetchState: (id) => grpcNode.fetchState(target(id), { nodeId, term: election.term }),
  },
  onApply: (state) => matchService.onReplicatedState(state),
  onHigherTerm: (term, fromId) => {
    log(Tag.FAILURE, `nó ${fromId} já está na época ${term}`);
    election.observeTerm(term);
  },
});

/** Commit de um novo estado no cluster (chamado pelo MatchService no líder). */
async function commitSnapshot(snapshot) {
  const res = await replicator.replicate(snapshot, { term: election.term });
  if (!res.ok) {
    log(Tag.QUORUM, `commit v=${res.version} NÃO confirmado: ${res.message}`);
  } else if (res.failed.length) {
    log(Tag.REPLICA, `commit v=${res.version} confirmado por [${res.acked}], falhou em [${res.failed}]`);
  }
  if (replicator.mode === 'async') {
    res.done.then(({ failed }) => failed.length && log(Tag.REPLICA, `v=${res.version}: réplicas [${failed}] não confirmaram`));
  }
  return res;
}

// =============================================================================
// Partida: rota das ações até o líder, com retry + backoff
// =============================================================================

/** Erro transitório a partir de um Ack (mantém a mensagem com o código). */
const transientFrom = (ack) => Object.assign(new Error(ack.message), { transient: true });

/** Uma tentativa: aplica aqui (se líder) ou encaminha ao líder conhecido. */
async function routeOnce(action, attempt) {
  if (election.isLeader()) {
    const ack = await matchService.applyAsLeader(action);
    if (isTransientAck(ack)) throw transientFrom(ack);
    return ack;
  }
  const leaderId = election.leaderId;
  if (leaderId == null) throw new TransientError(ErrorCode.NO_LEADER, 'eleição em andamento');
  if (attempt === 0) log(Tag.GAME, `encaminhando ${action.type} de ${action.playerId} ao líder ${leaderId}`);
  const ack = await grpcNode.forwardAction(target(leaderId), action);
  if (isTransientAck(ack)) {
    election.observeTerm(ack.term);
    throw transientFrom(ack);
  }
  return ack;
}

/**
 * Leva a ação até o líder. Falha de comunicação ou troca de líder não viram
 * erro para o jogador: a ação é repetida com backoff exponencial (o mesmo
 * actionId garante que não é aplicada duas vezes).
 */
async function routeAction(action) {
  try {
    return await retryWithBackoff((attempt) => routeOnce(action, attempt), {
      ...config.retry,
      onRetry: ({ attempt, delay, err }) => {
        log(
          Tag.RETRY,
          `${action.type} de ${action.playerId} [${action.actionId}] falhou (${describe(err)}); ` +
            `tentativa ${attempt}/${config.retry.retries} em ${delay}ms`,
        );
        event('retry', { actionId: action.actionId, attempt, delay, reason: describe(err) });
      },
    });
  } catch (err) {
    log(Tag.FAILURE, `${action.type} de ${action.playerId} [${action.actionId}] não concluída: ${describe(err)}`);
    event('action_failed', { actionId: action.actionId, reason: describe(err) });
    return { ok: false, message: `não foi possível concluir a ação: ${describe(err)}` };
  }
}

const matchService = new MatchService({
  nodeId,
  isLeader: () => election.isLeader(),
  route: routeAction,
  commit: commitSnapshot,
  serialize: serializeMutation,
  dedupWindow: config.dedupWindow,
  log: (m) => log(Tag.GAME, m),
});

// =============================================================================
// Transporte
// =============================================================================
grpcNode = startGrpcServer(config, clock, {
  getTerm: () => election.term,
  // Réplica encaminhou uma ação; só o líder aplica.
  onForwardAction: (action) => {
    if (!election.isLeader()) {
      return transientAck(ErrorCode.NOT_LEADER, `o líder é ${election.leaderId ?? 'desconhecido'}`);
    }
    return matchService.applyAsLeader(action);
  },
  // Líder replicou um estado; a réplica valida (época, versão) e restaura.
  onReplicateState: (state) => {
    const term = Number(state.term) || 0;
    const from = Number(state.leaderId);
    if (term >= election.term && from !== election.leaderId) {
      election.onCoordinator(from, term); // estado de época nova = líder novo
      if (election.leaderId !== from) {
        // Mesma época, mas o líder que conheço tem id maior (desempate).
        return { ok: false, message: `recusado: o líder da época ${election.term} é o nó ${election.leaderId}` };
      }
    }
    detector.markSeen(from);
    const ack = replicator.onReplicateState(state);
    if (!ack.ok) log(Tag.REPLICA, `recusei estado do nó ${from}: ${ack.message}`);
    return ack;
  },
  onFetchState: () => replicator.serveFetchState(),
  onElection: (fromId, term) => {
    log(Tag.ELECTION, `recebi Election do nó ${fromId}`);
    return election.onElection(fromId, term);
  },
  onCoordinator: (leaderId, term) => {
    const ok = election.onCoordinator(leaderId, term);
    if (!ok) log(Tag.ELECTION, `recusei Coordinator do nó ${leaderId} (época ${term}; a minha é ${election.term})`);
    return ok;
  },
  onHeartbeat: (msg) => {
    detector.onHeartbeat(msg);
    const from = Number(msg.nodeId);
    const term = Number(msg.term) || 0;
    election.observeTerm(term);
    // Quem se diz líder com época >= a minha: aceito (descoberta no boot e
    // convergência depois de uma partição). Época menor é recusada.
    if (msg.isLeader && from !== election.leaderId) election.onCoordinator(from, term);
    if (election.isLeader()) replicator.noteReplicaVersion(from, msg.version);
    return { ok: true, message: election.leaderId == null ? '' : String(election.leaderId) };
  },
});

const wsNode = startWsServer(config, clock, matchService);
detector.start();

// Sem líder conhecido por 2 intervalos de heartbeat (boot, ou depois de deixar
// de ser líder) -> abre a eleição. No boot isso dá tempo de descobrir um líder
// existente pelos heartbeats em vez de disputar com o estado vazio.
const leaderlessWait = config.heartbeat.interval * 2;
let leaderlessSince = Date.now();
const watchdog = setInterval(() => {
  if (election.leaderId != null) {
    leaderlessSince = null;
    return;
  }
  leaderlessSince ??= Date.now();
  if (!election.isElecting() && Date.now() - leaderlessSince >= leaderlessWait) {
    log(Tag.ELECTION, 'nenhum líder conhecido -> iniciando eleição Bully');
    startElection('sem líder');
    leaderlessSince = Date.now();
  }
}, Math.max(50, Math.floor(config.heartbeat.interval / 2)));

log(`pronto. gRPC:${config.grpcPort} WS:${config.wsPort} replicação=${config.replication.mode} peers=${JSON.stringify(Object.fromEntries(targetOf))}`);
event('node_ready', { grpcPort: config.grpcPort, wsPort: config.wsPort });

// Shutdown gracioso (útil no docker stop da demo de falha).
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    log(`recebido ${sig}, encerrando…`);
    detector.stop();
    clearInterval(watchdog);
    await Promise.allSettled([grpcNode.close(), wsNode.close()]);
    process.exit(0);
  });
}
