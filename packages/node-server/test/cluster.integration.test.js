// Teste de integração da Entrega 2 com PROCESSOS reais (3 nós + 2 bots).
// Mata o líder com SIGKILL no meio da partida e confere que:
//  - outro nó é eleito numa época maior e retoma a partida;
//  - nenhuma jogada confirmada ao jogador se perdeu e nenhuma falhou;
//  - o antigo líder volta como réplica, sem apagar a partida, e converge.
// Leva ~15 s. Usa a mesma infraestrutura dos experimentos (experiments/lib).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cluster, parseEngine, sleep } from '../../../experiments/lib/cluster.js';
import { Bot } from '../../../experiments/lib/bot.js';

test('cluster: kill -9 no líder, failover sem perda e reintegração do nó', { timeout: 60000 }, async () => {
  const c = new Cluster({ size: 3, grpcBase: 7401, wsBase: 7451, mode: 'quorum' });
  const bots = [];
  try {
    await c.start();
    const first = await c.waitForLeader();
    const urls = (id) => [c.wsUrl(id), ...c.ids.filter((x) => x !== id).map((x) => c.wsUrl(x))];
    const followers = c.ids.filter((id) => id !== first.node);
    bots.push(new Bot({ playerId: 'alice', urls: urls(followers[0]) }));
    bots.push(new Bot({ playerId: 'bob', urls: urls(followers[1]) }));
    await Promise.all(bots.map((b) => b.connect()));

    const okCount = () => bots.reduce((n, b) => n + b.records.filter((r) => r.ok).length, 0);
    while (okCount() < 4) await sleep(20);

    // ---- falha: kill -9 no líder --------------------------------------------
    const since = c.events.length;
    const ackedBefore = bots.flatMap((b) => b.records.filter((r) => r.ok).map((r) => r.actionId));
    await c.kill(first.node);
    const next = await c.waitForLeader({ since, exclude: [first.node], timeout: 20000 });
    assert.ok(next.term > first.term, 'novo líder em época maior');

    // Toda jogada confirmada antes da queda está no estado do novo líder.
    const st = await c.fetchState(next.node);
    const applied = parseEngine(st).applied ?? [];
    for (const id of ackedBefore) assert.ok(applied.includes(id), `jogada confirmada ${id} se perdeu`);

    // A partida continua: mais jogadas confirmadas depois do failover.
    const okAfterFailover = okCount();
    while (okCount() < okAfterFailover + 4 && !bots[0].state?.winner) await sleep(20);

    // ---- reintegração: o antigo líder volta e NÃO reassume -------------------
    const sinceRestart = c.events.length;
    c.spawnNode(first.node);
    await c.waitFor((e) => e.node === first.node && e.type === 'leader_known', { since: sinceRestart, timeout: 15000 });
    await sleep(2500); // tempo de heartbeat + ressincronização
    assert.equal(c.currentLeader().id, next.node, 'o nó que voltou entrou como réplica');

    const states = await Promise.all(c.aliveIds().map((id) => c.fetchState(id)));
    const versions = new Set(states.map((s) => `${s.term}:${s.version}`));
    assert.equal(versions.size, 1, `réplicas divergentes: ${[...versions]}`);

    const failed = bots.flatMap((b) => b.records.filter((r) => !r.ok && r.outcome !== 'ack'));
    assert.deepEqual(failed, [], 'nenhuma ação ficou sem resposta');
  } finally {
    for (const b of bots) b.close();
    await c.stop();
  }
});
