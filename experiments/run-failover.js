#!/usr/bin/env node
// Experimentos de FALHA da Entrega 2 (processos locais, sem Docker).
//
//   node experiments/run-failover.js [--runs 10] [--scenarios a,b,...] [--out experiments/results]
//
// Cenários (cada execução sobe um cluster novo de 3 nós + bots jogando):
//   leader-kill     kill -9 no líder no meio da partida.
//   replica-kill    kill -9 na réplica onde um jogador está conectado.
//   leader-restart  kill -9 no líder e, depois do failover, ele volta.
//   leader-freeze   o líder TRAVA (proxy congela todos os links dele, a
//                   conexão fica aberta sem resposta) e depois destrava. Um
//                   cliente continua mandando jogadas para o líder isolado.
//                   Roda em REPLICATION_MODE=quorum e =async.
//   lost-write      o líder confirma uma jogada e morre antes de replicá-la.
//                   Roda em async e quorum (perda de escrita confirmada).
//
// Saída: experiments/results/failover-<data>.json (todas as medições) e .md
// (tabelas), mais os logs de cada execução em experiments/results/logs/.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cluster, parseEngine, sleep } from './lib/cluster.js';
import { Bot } from './lib/bot.js';
import { summary, r0, markdownTable } from './lib/stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const RUNS = Number(args.runs ?? 10);
const ALL = ['leader-kill', 'replica-kill', 'leader-restart', 'leader-freeze', 'lost-write'];
const SCENARIOS = (args.scenarios ?? ALL.join(',')).split(',');
const OUT = path.resolve(ROOT, args.out ?? 'experiments/results');
const LOGS = path.join(OUT, 'logs');
fs.mkdirSync(LOGS, { recursive: true });

// ---------------------------------------------------------------------------
// utilitários
// ---------------------------------------------------------------------------
let slot = 0;
function newCluster(name, opts = {}) {
  const base = 8000 + (slot++ % 8) * 300; // portas diferentes a cada execução
  return new Cluster({
    size: 3,
    grpcBase: base + 1,
    wsBase: base + 101,
    proxyBase: base + 150,
    logFile: path.join(LOGS, `${name}.log`),
    ...opts,
  });
}

/** Bot que prefere o nó `id` e cai para os outros na ordem. */
function botOn(c, playerId, id, opts = {}) {
  const urls = [c.wsUrl(id), ...c.ids.filter((x) => x !== id).map((x) => c.wsUrl(x))];
  return new Bot({ playerId, urls, ...opts });
}

const okRecs = (bots) => bots.flatMap((b) => b.records.filter((r) => r.ok));
const anyWinner = (bots) => bots.some((b) => b.state?.winner);

async function waitOk(bots, n, timeout = 20000) {
  const end = Date.now() + timeout;
  while (okRecs(bots).length < n && !anyWinner(bots)) {
    if (Date.now() > end) throw new Error(`timeout esperando ${n} jogadas confirmadas`);
    await sleep(20);
  }
}

/** ms entre `t0` e a primeira jogada CONFIRMADA depois dele (visão do jogador). */
function firstOkAfter(bots, t0) {
  const xs = okRecs(bots).map((r) => r.wallAckAt).filter((t) => t > t0);
  return xs.length ? Math.min(...xs) - t0 : NaN;
}

/** Ações cujo resultado o cliente nunca soube (nó caiu antes de responder). */
const interrupted = (bots) => bots.flatMap((b) => b.records.filter((r) => r.outcome !== 'ack')).length;
/** Ações que o sistema desistiu de concluir (retries esgotados). */
const gaveUp = (bots) =>
  bots.flatMap((b) => b.records.filter((r) => r.outcome === 'ack' && !r.ok && /não foi possível concluir/.test(r.message)))
    .length;

/**
 * Compara a posição (época, versão) da cópia de cada nó vivo. Antes, para os
 * bots e espera as jogadas em voo terminarem: senão a "foto" pega um nó no meio
 * de um commit (uma versão à frente) e acusa uma divergência que não existe.
 */
async function positions(c, bots = []) {
  for (const b of bots) b.autoplay = false;
  await sleep(1500);
  const states = await Promise.all(c.aliveIds().map((id) => c.fetchState(id).catch(() => null)));
  const pos = states.map((s) => (s ? `T${s.term}/v${s.version}` : 'erro'));
  return { consistent: new Set(pos).size === 1 && !pos.includes('erro'), pos };
}

async function appliedAt(c, id) {
  return parseEngine(await c.fetchState(id)).applied ?? [];
}

const evAfter = (c, since, type, pred = () => true) => c.events.slice(since).find((e) => e.type === type && pred(e));

async function withCluster(name, opts, fn) {
  const c = newCluster(name, opts);
  const bots = [];
  try {
    await c.start();
    return await fn(c, bots);
  } finally {
    for (const b of bots) b.close();
    await c.stop();
    await sleep(300);
  }
}

// ---------------------------------------------------------------------------
// cenários
// ---------------------------------------------------------------------------
const scenarios = {
  async 'leader-kill'(run) {
    return withCluster(`leader-kill-${run}`, { mode: 'quorum' }, async (c, bots) => {
      const L = await c.waitForLeader();
      const [f1, f2] = c.ids.filter((id) => id !== L.node);
      bots.push(botOn(c, 'alice', f1), botOn(c, 'bob', f2));
      await Promise.all(bots.map((b) => b.connect()));
      await waitOk(bots, 6);

      const ackedBefore = okRecs(bots).map((r) => r.actionId);
      const since = c.events.length;
      const tKill = await c.kill(L.node);
      const rec = await c.waitForLeader({ since, exclude: [L.node], timeout: 20000 });
      const applied = await appliedAt(c, rec.node);
      const n = okRecs(bots).length;
      await waitOk(bots, n + 6).catch(() => {});
      const cons = await positions(c, bots);
      return {
        detectMs: (evAfter(c, since, 'leader_down')?.t ?? NaN) - tKill,
        electedMs: (evAfter(c, since, 'leader_elected')?.t ?? NaN) - tKill,
        recoveredMs: rec.t - tKill,
        recoveryPhaseMs: rec.ms,
        firstOkMs: firstOkAfter(bots, tKill),
        retries: c.events.slice(since).filter((e) => e.type === 'retry').length,
        ackedBeforeKill: ackedBefore.length,
        lostAcked: ackedBefore.filter((id) => !applied.includes(id)).length,
        interrupted: interrupted(bots),
        gaveUp: gaveUp(bots),
        consistent: cons.consistent,
        positions: cons.pos.join(' '),
        oldLeader: L.node,
        newLeader: rec.node,
        term: `${L.term}->${rec.term}`,
      };
    });
  },

  async 'replica-kill'(run) {
    return withCluster(`replica-kill-${run}`, { mode: 'quorum' }, async (c, bots) => {
      const L = await c.waitForLeader();
      const [f1, f2] = c.ids.filter((id) => id !== L.node);
      const alice = botOn(c, 'alice', f1); // alice está na réplica que vai cair
      const bob = botOn(c, 'bob', f2);
      bots.push(alice, bob);
      await Promise.all(bots.map((b) => b.connect()));
      await waitOk(bots, 6);

      const ackedBefore = okRecs(bots).map((r) => r.actionId);
      const since = c.events.length;
      const tKill = await c.kill(f1);
      // espera alice reconectar em outro nó e ter uma jogada confirmada
      const end = Date.now() + 20000;
      while ((!alice.reconnects.length || !okRecs([alice]).some((r) => r.wallAckAt > tKill)) && !anyWinner(bots)) {
        if (Date.now() > end) break;
        await sleep(20);
      }
      // tempo do líder declarar a réplica morta (timeout + 1 intervalo)
      await c.waitFor((e) => e.type === 'peer_down' && e.node === L.node && e.peer === f1, { since, timeout: 8000 }).catch(() => {});
      const applied = await appliedAt(c, L.node);
      const cons = await positions(c, bots);
      return {
        detectMs: (evAfter(c, since, 'peer_down', (e) => e.node === L.node && e.peer === f1)?.t ?? NaN) - tKill,
        clientReconnectMs: alice.reconnects.length ? alice.reconnects[0].reconnectedAt - tKill : NaN,
        firstOkMs: firstOkAfter([alice], tKill),
        newElections: c.events.slice(since).filter((e) => e.type === 'leader_elected').length,
        lostAcked: ackedBefore.filter((id) => !applied.includes(id)).length,
        interrupted: interrupted(bots),
        gaveUp: gaveUp(bots),
        consistent: cons.consistent,
        positions: cons.pos.join(' '),
      };
    });
  },

  async 'leader-restart'(run) {
    return withCluster(`leader-restart-${run}`, { mode: 'quorum' }, async (c, bots) => {
      const L = await c.waitForLeader();
      const [f1, f2] = c.ids.filter((id) => id !== L.node);
      bots.push(botOn(c, 'alice', f1), botOn(c, 'bob', f2));
      await Promise.all(bots.map((b) => b.connect()));
      await waitOk(bots, 6);

      const since = c.events.length;
      await c.kill(L.node);
      const rec = await c.waitForLeader({ since, exclude: [L.node], timeout: 20000 });
      await waitOk(bots, okRecs(bots).length + 3).catch(() => {});

      // o antigo líder volta
      const leaderVersion = Number((await c.fetchState(rec.node)).version);
      const sinceSpawn = c.events.length;
      const tSpawn = Date.now();
      c.spawnNode(L.node);
      const known = await c.waitFor((e) => e.node === L.node && e.type === 'leader_known', { since: sinceSpawn, timeout: 15000 });
      let resyncMs = NaN;
      for (const end = Date.now() + 10000; Date.now() < end; await sleep(50)) {
        const s = await c.fetchState(L.node).catch(() => null);
        if (s && Number(s.version) >= leaderVersion) {
          resyncMs = Date.now() - tSpawn;
          break;
        }
      }
      await sleep(2500);
      const cons = await positions(c, bots);
      const leaderNow = c.currentLeader();
      return {
        rejoinAsReplicaMs: known.t - tSpawn,
        resyncMs,
        oldLeaderTookOver: c.events.slice(sinceSpawn).some((e) => e.type === 'leader_elected' && e.node === L.node),
        leaderUnchanged: leaderNow?.id === rec.node,
        consistent: cons.consistent,
        positions: cons.pos.join(' '),
        gaveUp: gaveUp(bots),
      };
    });
  },

  async 'leader-freeze'(run, mode) {
    return withCluster(`leader-freeze-${mode}-${run}`, { mode, proxies: true }, async (c, bots) => {
      const L = await c.waitForLeader();
      const [f1, f2] = c.ids.filter((id) => id !== L.node);
      bots.push(botOn(c, 'alice', f1), botOn(c, 'bob', f2));
      // cliente que fica do lado ISOLADO (conectado só ao líder que vai travar)
      const minority = new Bot({ playerId: 'bob', urls: [c.wsUrl(L.node)], autoplay: false, ackTimeoutMs: 15000 });
      bots.push(minority);
      await Promise.all(bots.map((b) => b.connect()));
      await waitOk(bots.slice(0, 2), 6);

      const since = c.events.length;
      const tFreeze = Date.now();
      c.freeze(L.node);
      let spamming = true;
      const spam = (async () => {
        while (spamming) {
          await minority.request({ type: 'SayUno' });
          await sleep(200);
        }
      })();
      const rec = await c.waitForLeader({ since, exclude: [L.node], timeout: 20000 });
      await waitOk(bots.slice(0, 2), okRecs(bots.slice(0, 2)).length + 4).catch(() => {});
      await sleep(1000);

      const sinceHeal = c.events.length;
      const tHeal = Date.now();
      c.unfreeze(L.node);
      spamming = false;
      const down = await c
        .waitFor((e) => e.node === L.node && (e.type === 'stepped_down' || e.type === 'leader_known'), {
          since: sinceHeal,
          timeout: 10000,
        })
        .catch(() => null);
      await spam;
      await sleep(2500);

      const applied = await appliedAt(c, rec.node);
      const minorityAcked = minority.records.filter((r) => r.ok && r.wallSentAt >= tFreeze);
      const cons = await positions(c, bots);
      return {
        detectMs: (evAfter(c, since, 'leader_down')?.t ?? NaN) - tFreeze,
        electedMs: (evAfter(c, since, 'leader_elected', (e) => e.node !== L.node)?.t ?? NaN) - tFreeze,
        recoveredMs: rec.t - tFreeze,
        oldLeaderStepDownMs: down ? down.t - tHeal : NaN,
        minorityRequests: minority.records.filter((r) => r.wallSentAt >= tFreeze).length,
        // confirmadas pelo líder ISOLADO, ainda durante a partição
        minorityAckedDuringPartition: minorityAcked.filter((r) => r.wallAckAt < tHeal).length,
        // confirmadas depois que a rede voltou (o retry achou o novo líder)
        minorityAckedAfterHeal: minorityAcked.filter((r) => r.wallAckAt >= tHeal).length,
        minorityAckedLost: minorityAcked.filter((r) => !applied.includes(r.actionId)).length,
        singleLeader: c.currentLeader()?.id === rec.node,
        consistent: cons.consistent,
        positions: cons.pos.join(' '),
      };
    });
  },

  async 'lost-write'(run, mode) {
    return withCluster(`lost-write-${mode}-${run}`, { mode, proxies: true }, async (c, bots) => {
      const L = await c.waitForLeader();
      const [f1, f2] = c.ids.filter((id) => id !== L.node);
      const a = botOn(c, 'alice', f1, { autoplay: false });
      const b = botOn(c, 'bob', f2, { autoplay: false });
      const writer = new Bot({ playerId: 'alice', urls: [c.wsUrl(L.node)], autoplay: false });
      bots.push(a, b, writer);
      await Promise.all(bots.map((x) => x.connect()));
      await sleep(500);

      // O líder perde a saída para as réplicas (os pacotes de replicação não
      // saem) e, logo depois de responder ao jogador, morre.
      for (const j of [f1, f2]) c.link(L.node, j).freeze();
      const pending = writer.request({ type: 'SayUno' });
      const first = await Promise.race([pending, sleep(1500).then(() => null)]);
      const acked = first?.ok === true;
      const since = c.events.length;
      await c.kill(L.node);
      const final = await pending;
      const rec = await c.waitForLeader({ since, exclude: [L.node], timeout: 20000 });
      const applied = await appliedAt(c, rec.node);
      return {
        ackedToClient: acked,
        clientOutcome: acked ? 'confirmada' : final.outcome === 'ack' ? `erro: ${final.message}` : 'sem resposta (não confirmada)',
        lostAcked: acked && !applied.includes(first.actionId) ? 1 : 0,
      };
    });
  },
};

// ---------------------------------------------------------------------------
// execução
// ---------------------------------------------------------------------------
const plan = [];
for (const s of SCENARIOS) {
  if (s === 'leader-freeze' || s === 'lost-write') for (const m of ['quorum', 'async']) plan.push([s, m]);
  else plan.push([s, null]);
}

const results = {
  meta: {
    date: new Date().toISOString(),
    node: process.version,
    cpu: os.cpus()[0]?.model,
    cores: os.cpus().length,
    platform: `${os.platform()} ${os.release()}`,
    runs: RUNS,
    config: { heartbeatIntervalMs: 1000, heartbeatTimeoutMs: 3000, electionTimeoutMs: 1500, replicationTimeoutMs: 1000, retry: '8x, 250ms..2000ms, equal jitter' },
  },
  scenarios: {},
};

for (const [name, mode] of plan) {
  const key = mode ? `${name} (${mode})` : name;
  const runs = [];
  for (let i = 1; i <= RUNS; i++) {
    process.stdout.write(`[${key}] execução ${i}/${RUNS}... `);
    const t0 = Date.now();
    try {
      const m = await scenarios[name](i, mode);
      runs.push(m);
      console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)}s) ${JSON.stringify(m)}`);
    } catch (err) {
      runs.push({ error: String(err?.message ?? err) });
      console.log(`ERRO: ${err?.message ?? err}`);
    }
  }
  results.scenarios[key] = runs;
}

// ---------------------------------------------------------------------------
// resumo
// ---------------------------------------------------------------------------
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const jsonPath = path.join(OUT, `failover-${stamp}.json`);
fs.writeFileSync(jsonPath, JSON.stringify(results, null, 2));

const md = [`# Experimentos de falha — ${results.meta.date}`, '', `Node ${results.meta.node}, ${results.meta.cpu} (${results.meta.cores} threads), ${results.meta.platform}. ${RUNS} execuções por cenário.`, ''];
const timingRow = (label, xs) => {
  const s = summary(xs);
  return { m: label, mean: r0(s.mean), std: r0(s.std), min: r0(s.min), p50: r0(s.p50), max: r0(s.max), n: s.n };
};
const timingCols = [
  { key: 'm', title: 'métrica (ms)' },
  { key: 'mean', title: 'média' },
  { key: 'std', title: 'desvio' },
  { key: 'min', title: 'mín' },
  { key: 'p50', title: 'mediana' },
  { key: 'max', title: 'máx' },
  { key: 'n', title: 'n' },
];
const sum = (runs, k) => runs.reduce((a, r) => a + (Number(r[k]) || 0), 0);
const count = (runs, k) => runs.filter((r) => r[k] === true).length;

for (const [key, runs] of Object.entries(results.scenarios)) {
  const ok = runs.filter((r) => !r.error);
  md.push(`## ${key}`, '', `Execuções concluídas: ${ok.length}/${runs.length}.`, '');
  const timingKeys = Object.keys(ok[0] ?? {}).filter((k) => k.endsWith('Ms'));
  if (timingKeys.length) md.push(markdownTable(timingKeys.map((k) => timingRow(k, ok.map((r) => r[k]))), timingCols), '');
  const facts = [];
  for (const k of [
    'lostAcked',
    'minorityAckedLost',
    'interrupted',
    'gaveUp',
    'retries',
    'newElections',
    'minorityRequests',
    'minorityAckedDuringPartition',
    'minorityAckedAfterHeal',
    'ackedBeforeKill',
  ]) {
    if (ok.some((r) => k in r)) facts.push(`${k}: total ${sum(ok, k)}`);
  }
  for (const k of ['consistent', 'singleLeader', 'leaderUnchanged', 'oldLeaderTookOver', 'ackedToClient']) {
    if (ok.some((r) => k in r)) facts.push(`${k}: ${count(ok, k)}/${ok.length}`);
  }
  if (facts.length) md.push(facts.map((f) => `- ${f}`).join('\n'), '');
  const errs = runs.filter((r) => r.error);
  if (errs.length) md.push(`Erros: ${errs.map((e) => e.error).join('; ')}`, '');
}
const mdPath = path.join(OUT, `failover-${stamp}.md`);
fs.writeFileSync(mdPath, md.join('\n'));
console.log(`\n${md.join('\n')}\n\nresultados: ${path.relative(ROOT, jsonPath)} e ${path.relative(ROOT, mdPath)}`);
process.exit(0);
