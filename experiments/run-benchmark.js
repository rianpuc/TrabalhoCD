#!/usr/bin/env node
// Análise de DESEMPENHO: 1 nó (centralizado) vs. 3 nós replicados.
//
//   node experiments/run-benchmark.js [--runs 3] [--clients 8] [--duration 5000] [--delays 0,5]
//
// Carga: C clientes WebSocket em laço fechado (manda, espera o Ack, manda de
// novo) enviando SayUno — uma mutação real do estado da partida que não
// depende de turno, então todos os clientes geram escrita concorrente. Os
// clientes se distribuem entre os nós (round-robin): parte fala direto com o
// líder e parte passa por uma réplica (ForwardAction).
//
// Configurações:
//   1 nó          — sem rede entre nós, sem replicação (linha de base);
//   3 nós direto  — quorum, sem proxy (mede o custo do proxy de caos);
//   3 nós async / quorum / all, com o proxy em cada link e atraso extra de
//   0 e 5 ms por sentido (RTT entre nós +10 ms), simulando uma LAN/WAN.
//
// O que se mede: vazão (commits/s), latência por ação (p50/p95/p99) e a
// diferença entre clientes no líder e clientes numa réplica. Num sistema
// primário-backup não há "speedup": a distribuição compra disponibilidade, e
// este experimento mede quanto ela custa.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cluster, sleep } from './lib/cluster.js';
import { Bot } from './lib/bot.js';
import { mean, std, percentile, r0, r1, r2, markdownTable } from './lib/stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const RUNS = Number(args.runs ?? 3);
const CLIENTS = Number(args.clients ?? 8);
const DURATION = Number(args.duration ?? 5000);
const WARMUP = Number(args.warmup ?? 1000);
const DELAYS = (args.delays ?? '0,5').split(',').map(Number);
const OUT = path.resolve(ROOT, args.out ?? 'experiments/results');
const LOGS = path.join(OUT, 'logs');
fs.mkdirSync(LOGS, { recursive: true });

const configs = [{ key: 'single', label: '1 nó (centralizado)', size: 1, mode: 'quorum', proxies: false, delay: 0 }];
configs.push({ key: 'quorum-direct', label: '3 nós quorum (sem proxy)', size: 3, mode: 'quorum', proxies: false, delay: 0 });
for (const delay of DELAYS) {
  for (const mode of ['async', 'quorum', 'all']) {
    configs.push({ key: `${mode}-d${delay}`, label: `3 nós ${mode}, +${delay} ms/link`, size: 3, mode, proxies: true, delay });
  }
}

let slot = 0;
async function runOnce(cfg, run) {
  const base = 9000 + (slot++ % 6) * 200;
  const c = new Cluster({
    size: cfg.size,
    mode: cfg.mode,
    proxies: cfg.proxies,
    grpcBase: base + 1,
    wsBase: base + 51,
    proxyBase: base + 100,
    env: { LOG_QUIET: 'JOGO' },
    logFile: path.join(LOGS, `bench-${cfg.key}-${run}.log`),
  });
  const bots = [];
  try {
    await c.start();
    if (cfg.delay) for (const l of c.links.values()) l.setDelay(cfg.delay);
    const L = await c.waitForLeader({ timeout: 20000 });

    // Os dois jogadores entram (em nós diferentes, se houver) e a partida começa.
    const p1 = new Bot({ playerId: 'alice', urls: [c.wsUrl(c.ids[0])], autoplay: false });
    const p2 = new Bot({ playerId: 'bob', urls: [c.wsUrl(c.ids[1 % c.size])], autoplay: false });
    bots.push(p1, p2);
    await Promise.all([p1.connect(), p2.connect()]);
    await sleep(300);

    for (let k = 0; k < CLIENTS; k++) {
      const id = c.ids[k % c.size];
      bots.push(new Bot({ playerId: k % 2 ? 'bob' : 'alice', urls: [c.wsUrl(id)], autoplay: false }));
    }
    const clients = bots.slice(2);
    await Promise.all(clients.map((b) => b.connect()));

    for (const l of c.links.values()) l.resetStats();
    const t0 = performance.now();
    await Promise.all(clients.map((b) => b.sayUnoLoop(WARMUP + DURATION)));
    const usedLinks = [...c.links.values()].filter((l) => l._delayN);
    const linkDelay = usedLinks.length ? mean(usedLinks.map((l) => l.measuredDelay())) : 0;
    const from = t0 + WARMUP;
    const to = t0 + WARMUP + DURATION;
    const recs = clients.flatMap((b) => b.records).filter((r) => r.sentAt >= from && r.sentAt < to);
    const ok = recs.filter((r) => r.ok);
    const lat = ok.map((r) => r.latencyMs);
    const leaderUrl = c.wsUrl(L.node);
    return {
      throughput: ok.length / (DURATION / 1000),
      p50: percentile(lat, 50),
      p95: percentile(lat, 95),
      p99: percentile(lat, 99),
      p50Leader: percentile(ok.filter((r) => r.url === leaderUrl).map((r) => r.latencyMs), 50),
      p50Replica: percentile(ok.filter((r) => r.url !== leaderUrl).map((r) => r.latencyMs), 50),
      ops: ok.length,
      errors: recs.length - ok.length,
      linkDelay, // atraso médio efetivo por sentido no proxy (ms)
    };
  } finally {
    for (const b of bots) b.close();
    await c.stop();
    await sleep(300);
  }
}

const results = {
  meta: {
    date: new Date().toISOString(),
    node: process.version,
    cpu: os.cpus()[0]?.model,
    cores: os.cpus().length,
    platform: `${os.platform()} ${os.release()}`,
    runs: RUNS,
    clients: CLIENTS,
    durationMs: DURATION,
    warmupMs: WARMUP,
  },
  configs: {},
};

for (const cfg of configs) {
  const runs = [];
  for (let i = 1; i <= RUNS; i++) {
    process.stdout.write(`[${cfg.label}] execução ${i}/${RUNS}... `);
    try {
      const m = await runOnce(cfg, i);
      runs.push(m);
      console.log(`${r0(m.throughput)} ops/s, p50 ${r2(m.p50)} ms, p95 ${r2(m.p95)} ms, erros ${m.errors}`);
    } catch (err) {
      runs.push({ error: String(err?.message ?? err) });
      console.log(`ERRO: ${err?.message ?? err}`);
    }
  }
  results.configs[cfg.key] = { ...cfg, runs };
}

// ---- resumo ----------------------------------------------------------------
const base = results.configs.single.runs.filter((r) => !r.error);
const baseTp = mean(base.map((r) => r.throughput));
const baseP50 = mean(base.map((r) => r.p50));
const rows = Object.values(results.configs).map((cfg) => {
  const ok = cfg.runs.filter((r) => !r.error);
  const tp = ok.map((r) => r.throughput);
  const m = (k) => mean(ok.map((r) => r[k]));
  return {
    label: cfg.label,
    tp: `${r0(mean(tp))} ± ${r0(std(tp))}`,
    rel: `${r2(mean(tp) / baseTp)}x`,
    p50: r2(m('p50')),
    p95: r2(m('p95')),
    p99: r2(m('p99')),
    leader: r2(m('p50Leader')),
    replica: r2(m('p50Replica')),
    over: `${r1(m('p50') / baseP50)}x`,
    delay: cfg.proxies ? r2(m('linkDelay')) : '-',
    errors: ok.reduce((a, r) => a + r.errors, 0),
    n: `${ok.length}/${cfg.runs.length}`,
  };
});
const table = markdownTable(rows, [
  { key: 'label', title: 'configuração' },
  { key: 'delay', title: 'atraso efetivo/sentido (ms)' },
  { key: 'tp', title: 'vazão (ops/s)' },
  { key: 'rel', title: 'vazão rel. 1 nó' },
  { key: 'p50', title: 'p50 (ms)' },
  { key: 'p95', title: 'p95 (ms)' },
  { key: 'p99', title: 'p99 (ms)' },
  { key: 'leader', title: 'p50 no líder' },
  { key: 'replica', title: 'p50 via réplica' },
  { key: 'over', title: 'latência rel. 1 nó' },
  { key: 'errors', title: 'erros' },
  { key: 'n', title: 'execuções' },
]);

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const jsonPath = path.join(OUT, `benchmark-${stamp}.json`);
const mdPath = path.join(OUT, `benchmark-${stamp}.md`);
fs.writeFileSync(jsonPath, JSON.stringify(results, null, 2));
const md = [
  `# Benchmark de desempenho — ${results.meta.date}`,
  '',
  `Node ${results.meta.node}, ${results.meta.cpu} (${results.meta.cores} threads), ${results.meta.platform}.`,
  `${CLIENTS} clientes em laço fechado, ${DURATION} ms medidos após ${WARMUP} ms de aquecimento, ${RUNS} execuções por configuração.`,
  '',
  table,
  '',
].join('\n');
fs.writeFileSync(mdPath, md);
console.log(`\n${md}\nresultados: ${path.relative(ROOT, jsonPath)} e ${path.relative(ROOT, mdPath)}`);
process.exit(0);
