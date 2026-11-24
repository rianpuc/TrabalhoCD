#!/usr/bin/env node
// Demonstração local SEM Docker: 3 nós + front, com comandos de falha.
//
//   npm run demo            (ou: node experiments/demo.js [--mode quorum])
//
// Portas iguais às do docker-compose: front em http://localhost:3000 e nós
// em ws://localhost:8080, 8081, 8082. Os links entre nós passam pelo proxy de
// caos, então dá para TRAVAR um nó (não só matá-lo).
//
// Comandos (digite no terminal e Enter):
//   status          líder atual e posição (época, versão) da cópia de cada nó
//   kill N          kill -9 no nó N
//   start N         sobe o nó N de novo (ele entra como réplica)
//   freeze N        trava o nó N: conexões abertas, nada passa (ex.: docker pause)
//   unfreeze N      destrava o nó N
//   delay MS        atraso em todos os links entre nós (0 desliga)
//   quiet / verbose esconde / mostra os logs de cada jogada ([JOGO])
//   quit            encerra tudo

import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Cluster } from './lib/cluster.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modeArg = process.argv.indexOf('--mode');
const mode = modeArg > 0 ? process.argv[modeArg + 1] : 'quorum';

// gRPC em 7051-7053 (e não 50051): no Windows com Hyper-V a faixa 50000-50059
// costuma estar reservada pelo sistema e o bind falha.
const cluster = new Cluster({ size: 3, mode, proxies: true, grpcBase: 7051, wsBase: 8080, proxyBase: 7100 });
let showGame = true;
// Mostra os logs dos nós (o Cluster recebe a saída; aqui só filtramos).
cluster.echo = false;
const origSpawn = cluster.spawnNode.bind(cluster);
cluster.spawnNode = (id) => {
  const node = origSpawn(id);
  const rl = readline.createInterface({ input: node.proc.stdout });
  rl.on('line', (line) => {
    if (line.startsWith('@@EVENT')) return;
    if (!showGame && line.includes('[JOGO]')) return;
    console.log(line);
  });
  return node;
};

await cluster.start();
const web = spawn(process.execPath, [path.join(ROOT, 'packages/web-client/server.js')], {
  env: { ...process.env, PORT: '3000' },
  stdio: 'inherit',
});

console.log(`
=== Uno Distribuído — demo local (${mode}) ===
Front: http://localhost:3000   Nós: ws://localhost:8080, 8081, 8082
Comandos: status | kill N | start N | freeze N | unfreeze N | delay MS | quiet | verbose | quit
`);

async function status() {
  const leader = cluster.currentLeader();
  console.log(`\n--- status: líder = ${leader ? `nó ${leader.id} (época ${leader.term})` : 'nenhum'} ---`);
  for (const id of cluster.ids) {
    if (!cluster.isAlive(id)) {
      console.log(`  nó ${id}: MORTO`);
      continue;
    }
    const frozen = cluster.linksOf(id).some((l) => l.frozen) ? ' (TRAVADO)' : '';
    const s = await cluster.fetchState(id).catch(() => null);
    console.log(`  nó ${id}: ${s ? `cópia em (T=${s.term}, v=${s.version})` : 'sem resposta'}${frozen}`);
  }
  console.log('');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const [cmd, arg] = line.trim().split(/\s+/);
  const id = Number(arg);
  try {
    switch (cmd) {
      case 'status':
        return await status();
      case 'kill':
        await cluster.kill(id);
        return console.log(`>>> nó ${id} morto (kill -9)`);
      case 'start':
        if (cluster.isAlive(id)) return console.log(`nó ${id} já está vivo`);
        cluster.spawnNode(id);
        return console.log(`>>> nó ${id} subindo de novo`);
      case 'freeze':
        cluster.freeze(id);
        return console.log(`>>> nó ${id} TRAVADO (links congelados)`);
      case 'unfreeze':
        cluster.unfreeze(id);
        return console.log(`>>> nó ${id} destravado`);
      case 'delay':
        for (const l of cluster.links.values()) l.setDelay(Number(arg) || 0);
        return console.log(`>>> atraso de ${Number(arg) || 0} ms em cada link`);
      case 'quiet':
        showGame = false;
        return console.log('>>> escondendo logs [JOGO]');
      case 'verbose':
        showGame = true;
        return console.log('>>> mostrando logs [JOGO]');
      case 'quit':
      case 'exit':
        return shutdown();
      case '':
      case undefined:
        return;
      default:
        return console.log('comandos: status | kill N | start N | freeze N | unfreeze N | delay MS | quiet | verbose | quit');
    }
  } catch (err) {
    console.log(`erro: ${err.message}`);
  }
});

async function shutdown() {
  web.kill();
  await cluster.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
