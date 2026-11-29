// Sobe um cluster de N nós como PROCESSOS locais (sem Docker), com um proxy de
// caos opcional em cada link entre nós. É a base dos experimentos e da demo.
//
// Portas (padrão): gRPC = grpcBase + i - 1, WebSocket = wsBase + i - 1 e, com
// proxies, o link i -> j escuta em proxyBase + 10*i + j.
//
// Os nós rodam com EVENTS=1: cada linha "@@EVENT {...}" vira um evento aqui
// (leader_elected, leader_down, recovery_done, ...), com o horário do nó. Como
// tudo roda na mesma máquina, esses horários são comparáveis com Date.now().

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import grpc from '@grpc/grpc-js';
import { loadProto } from '../../packages/node-server/src/grpc/proto.js';
import { LinkProxy } from './chaos-proxy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NODE_ENTRY = path.join(ROOT, 'packages/node-server/src/index.js');

export class Cluster extends EventEmitter {
  /**
   * @param {object} opts
   * @param {number} [opts.size=3]
   * @param {'quorum'|'async'|'all'} [opts.mode='quorum']
   * @param {boolean} [opts.proxies=false]  passa os links por LinkProxy.
   * @param {number} [opts.grpcBase=7001]
   * @param {number} [opts.wsBase=7101]
   * @param {number} [opts.proxyBase=7200]
   * @param {object} [opts.env]             variáveis extras para os nós.
   * @param {string} [opts.logFile]         grava a saída de todos os nós.
   * @param {boolean} [opts.echo=false]     repete os logs no terminal.
   */
  constructor({
    size = 3,
    mode = 'quorum',
    proxies = false,
    grpcBase = 7001,
    wsBase = 7101,
    proxyBase = 7200,
    env = {},
    logFile = null,
    echo = false,
  } = {}) {
    super();
    this.size = size;
    this.mode = mode;
    this.useProxies = proxies;
    this.grpcBase = grpcBase;
    this.wsBase = wsBase;
    this.proxyBase = proxyBase;
    this.env = env;
    this.echo = echo;
    this.ids = Array.from({ length: size }, (_, k) => k + 1);
    this.events = [];
    this.nodes = new Map(); // id -> { proc, alive }
    this.links = new Map(); // "i->j" -> LinkProxy
    this._grpcClients = new Map();
    this._log = logFile ? fs.createWriteStream(logFile, { flags: 'a' }) : null;
    this.setMaxListeners(100);
  }

  grpcPort(id) {
    return this.grpcBase + id - 1;
  }

  wsPort(id) {
    return this.wsBase + id - 1;
  }

  wsUrl(id) {
    return `ws://127.0.0.1:${this.wsPort(id)}`;
  }

  linkPort(from, to) {
    return this.proxyBase + 10 * from + to;
  }

  link(from, to) {
    return this.links.get(`${from}->${to}`);
  }

  /** Todos os links que entram ou saem do nó `id`. */
  linksOf(id) {
    return [...this.links.entries()].filter(([k]) => k.startsWith(`${id}->`) || k.endsWith(`->${id}`)).map(([, l]) => l);
  }

  async start() {
    if (this.useProxies) {
      for (const i of this.ids) {
        for (const j of this.ids) {
          if (i === j) continue;
          const proxy = new LinkProxy({ listenPort: this.linkPort(i, j), targetPort: this.grpcPort(j), name: `${i}->${j}` });
          await proxy.listen();
          this.links.set(`${i}->${j}`, proxy);
        }
      }
    }
    for (const id of this.ids) this.spawnNode(id);
    return this;
  }

  peersFor(id) {
    return this.ids
      .filter((j) => j !== id)
      .map((j) => `${j}@127.0.0.1:${this.useProxies ? this.linkPort(id, j) : this.grpcPort(j)}`)
      .join(',');
  }

  spawnNode(id) {
    const proc = spawn(process.execPath, [NODE_ENTRY], {
      cwd: ROOT,
      env: {
        ...process.env,
        REPLICATION_MODE: this.mode,
        ...this.env,
        NODE_ID: String(id),
        GRPC_PORT: String(this.grpcPort(id)),
        WS_PORT: String(this.wsPort(id)),
        PEERS: this.peersFor(id),
        EVENTS: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const node = { id, proc, alive: true, startedAt: Date.now() };
    this.nodes.set(id, node);
    const onLine = (line) => {
      if (line.startsWith('@@EVENT ')) {
        try {
          const ev = JSON.parse(line.slice(8));
          this.events.push(ev);
          this.emit('event', ev);
        } catch {
          /* linha quebrada: ignora */
        }
        return;
      }
      this._log?.write(`${line}\n`);
      if (this.echo) console.log(line);
    };
    readline.createInterface({ input: proc.stdout }).on('line', onLine);
    readline.createInterface({ input: proc.stderr }).on('line', (l) => onLine(`[stderr nó ${id}] ${l}`));
    proc.on('exit', () => {
      node.alive = false;
      this.emit('exit', id);
    });
    return node;
  }

  /** Mata o nó (padrão SIGKILL = kill -9: sem chance de se despedir). */
  async kill(id, signal = 'SIGKILL') {
    const node = this.nodes.get(id);
    if (!node?.alive) return null;
    const t = Date.now();
    const exited = new Promise((r) => node.proc.once('exit', r));
    node.proc.kill(signal);
    await exited;
    this._dropGrpcClient(id);
    return t;
  }

  async restart(id) {
    await this.kill(id);
    return this.spawnNode(id);
  }

  /** Congela todos os links do nó `id` (simula nó travado / isolado). */
  freeze(id) {
    for (const l of this.linksOf(id)) l.freeze();
  }

  unfreeze(id) {
    for (const l of this.linksOf(id)) l.unfreeze();
  }

  isAlive(id) {
    return Boolean(this.nodes.get(id)?.alive);
  }

  aliveIds() {
    return this.ids.filter((id) => this.isAlive(id));
  }

  /**
   * Espera um evento que satisfaça `pred`. Considera também os já recebidos
   * a partir do índice `since` (padrão: todos).
   */
  waitFor(pred, { timeout = 15000, since = 0, label = 'evento' } = {}) {
    const old = this.events.slice(since).find(pred);
    if (old) return Promise.resolve(old);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('event', onEvent);
        reject(new Error(`timeout (${timeout}ms) esperando ${label}`));
      }, timeout);
      const onEvent = (ev) => {
        if (!pred(ev)) return;
        clearTimeout(timer);
        this.off('event', onEvent);
        resolve(ev);
      };
      this.on('event', onEvent);
    });
  }

  /** Espera um líder terminar a recuperação (pronto para aceitar jogadas). */
  waitForLeader({ timeout = 15000, since = 0, exclude = [] } = {}) {
    return this.waitFor((e) => e.type === 'recovery_done' && !exclude.includes(e.node) && this.isAlive(e.node), {
      timeout,
      since,
      label: 'líder pronto (recovery_done)',
    });
  }

  /** Líder atual segundo os eventos: o de maior época entre os vivos. */
  currentLeader() {
    let best = null;
    for (const e of this.events) {
      if (e.type !== 'recovery_done' || !this.isAlive(e.node)) continue;
      if (!best || e.term > best.term) best = e;
    }
    return best ? { id: best.node, term: best.term } : null;
  }

  /** Pede a cópia do estado direto ao nó (FetchState, sem passar pelo proxy). */
  fetchState(id, timeout = 1500) {
    let client = this._grpcClients.get(id);
    if (!client) {
      const proto = loadProto();
      client = new proto.UnoNode(`127.0.0.1:${this.grpcPort(id)}`, grpc.credentials.createInsecure());
      this._grpcClients.set(id, client);
    }
    return new Promise((resolve, reject) => {
      client.FetchState({ nodeId: 0, term: 0 }, { deadline: Date.now() + timeout }, (err, state) =>
        err ? reject(err) : resolve(state),
      );
    });
  }

  _dropGrpcClient(id) {
    this._grpcClients.get(id)?.close();
    this._grpcClients.delete(id);
  }

  async stop() {
    await Promise.all(this.ids.map((id) => this.kill(id)));
    for (const c of this._grpcClients.values()) c.close();
    this._grpcClients.clear();
    await Promise.all([...this.links.values()].map((l) => l.close()));
    this._log?.end();
  }
}

/** Interpreta o engineState de um GameState (estado do motor + applied). */
export function parseEngine(gameState) {
  try {
    return JSON.parse(gameState?.engineState || '{}');
  } catch {
    return {};
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
