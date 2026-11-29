// Jogador automático (bot) por WebSocket, para gerar carga e verificar o
// sistema nos experimentos. Fala exatamente o protocolo do navegador, mais o
// `reqId` opcional: o nó responde { type: 'Ack', reqId, ok, message, actionId }
// quando a ação termina, o que permite medir a latência de cada jogada.
//
// Como o front, o bot troca de nó sozinho quando a conexão cai (backoff
// exponencial) e refaz o JoinMatch.

import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { isPlayable } from '../../packages/game-engine/src/rules.js';

const COLORS = ['RED', 'YELLOW', 'GREEN', 'BLUE'];
const versionOf = (msg) => Number(/v=(\d+)/.exec(msg ?? '')?.[1] ?? 0);

export class Bot extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string}   opts.playerId
   * @param {string[]} opts.urls          nós, em ordem de preferência.
   * @param {boolean}  [opts.autoplay]    joga sozinho quando é a vez dele.
   * @param {number}   [opts.ackTimeoutMs]
   */
  constructor({ playerId, urls, autoplay = true, ackTimeoutMs = 20000 }) {
    super();
    this.playerId = playerId;
    this.urls = urls;
    this.autoplay = autoplay;
    this.ackTimeoutMs = ackTimeoutMs;

    this.ws = null;
    this.urlIdx = 0;
    this.connected = false;
    this.stopped = false;
    this.state = null; //       último StateUpdate
    this.records = []; //      uma linha por ação: latência, resultado, actionId
    this.reconnects = []; //   { lostAt, reconnectedAt, url }
    this._pending = new Map(); // reqId -> { resolve, timer, rec }
    this._nextReqId = 1;
    this._busy = false;
    this._minVersion = 0; //   não age com um estado mais velho que a última jogada confirmada
    this._blockedAt = -1; //   versão em que uma jogada foi recusada (espera mudar)
    this._lostAt = null;
    this._attempt = 0;
  }

  /** Conecta e entra na partida. Resolve no primeiro JoinMatch confirmado. */
  connect() {
    return new Promise((resolve) => {
      this.once('joined', resolve);
      this._open();
    });
  }

  close() {
    this.stopped = true;
    for (const p of this._pending.values()) clearTimeout(p.timer);
    this._pending.clear();
    this.ws?.terminate();
  }

  /** Envia uma mensagem com reqId e espera o Ack. Nunca rejeita. */
  request(msg) {
    const reqId = this._nextReqId++;
    const rec = { reqId, type: msg.type, sentAt: performance.now(), wallSentAt: Date.now(), url: this.urls[this.urlIdx] };
    return new Promise((resolve) => {
      if (!this.connected) {
        Object.assign(rec, { outcome: 'not_connected', ok: false });
        this.records.push(rec);
        return resolve(rec);
      }
      const timer = setTimeout(() => this._settle(reqId, { outcome: 'timeout', ok: false }), this.ackTimeoutMs);
      this._pending.set(reqId, { resolve, timer, rec });
      this.ws.send(JSON.stringify({ ...msg, reqId }));
    });
  }

  /** Laço fechado de SayUno por `durationMs` (carga do benchmark). */
  async sayUnoLoop(durationMs) {
    const end = performance.now() + durationMs;
    while (!this.stopped && performance.now() < end) {
      const rec = await this.request({ type: 'SayUno' });
      if (rec.outcome !== 'ack') await new Promise((r) => setTimeout(r, 50));
    }
  }

  // ---- internos ------------------------------------------------------------

  _open() {
    if (this.stopped) return;
    const url = this.urls[this.urlIdx];
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.on('open', async () => {
      this.connected = true;
      this._attempt = 0;
      const rec = await this.request({ type: 'JoinMatch', playerId: this.playerId });
      if (this._lostAt != null) {
        this.reconnects.push({ lostAt: this._lostAt, reconnectedAt: Date.now(), url });
        this._lostAt = null;
      }
      if (rec.ok) this.emit('joined', rec);
    });
    ws.on('message', (raw) => this._onMessage(JSON.parse(raw.toString())));
    ws.on('error', () => {});
    ws.on('close', () => {
      const wasConnected = this.connected;
      this.connected = false;
      // Ações em voo: o nó caiu antes de responder; o resultado é desconhecido.
      for (const reqId of [...this._pending.keys()]) this._settle(reqId, { outcome: 'connection_lost', ok: false });
      if (this.stopped) return;
      if (wasConnected && this._lostAt == null) this._lostAt = Date.now();
      // Failover: tenta o próximo nó com backoff exponencial.
      this.urlIdx = (this.urlIdx + 1) % this.urls.length;
      const delay = Math.min(2000, 100 * 2 ** this._attempt++);
      setTimeout(() => this._open(), delay);
    });
  }

  _settle(reqId, fields) {
    const p = this._pending.get(reqId);
    if (!p) return;
    clearTimeout(p.timer);
    this._pending.delete(reqId);
    const rec = Object.assign(p.rec, fields, { latencyMs: performance.now() - p.rec.sentAt, wallAckAt: Date.now() });
    if (rec.type !== 'JoinMatch') this.records.push(rec);
    p.resolve(rec);
  }

  _onMessage(msg) {
    if (msg.type === 'Ack') {
      this._settle(msg.reqId, {
        outcome: 'ack',
        ok: msg.ok,
        message: msg.message,
        actionId: msg.actionId,
        version: versionOf(msg.message),
      });
      return;
    }
    if (msg.type === 'StateUpdate') {
      this.state = msg.state;
      this.emit('state', msg.state);
      if (this.state.winner) this.emit('winner', this.state.winner);
      this._maybePlay();
    }
  }

  async _maybePlay() {
    const s = this.state;
    if (!this.autoplay || this._busy || !this.connected || !s || s.winner) return;
    if (s.currentTurn !== this.playerId) return;
    const v = Number(s.version) || 0;
    if (v < this._minVersion || v === this._blockedAt) return;

    this._busy = true;
    const rec = await this.request(this._chooseMove(s));
    this._busy = false;
    if (rec.ok) this._minVersion = Math.max(this._minVersion, rec.version);
    // Recusada pelas regras com este estado: espera o próximo. Se a conexão
    // caiu (resultado desconhecido), pode tentar de novo após reconectar.
    else if (rec.outcome === 'ack') this._blockedAt = v;
    this.emit('move', rec);
    this._maybePlay();
  }

  _chooseMove(s) {
    if (s.pendingDraw > 0) return { type: 'DrawCard' };
    const hand = s.hand ?? [];
    const card = hand.find((c) => c.color !== 'WILD' && isPlayable(c, s.discardTop, s.activeColor)) ?? hand.find((c) => c.color === 'WILD');
    if (!card) return { type: 'DrawCard' };
    if (card.color !== 'WILD') return { type: 'PlayCard', card };
    // Coringa: escolhe a cor que mais aparece na mão.
    const counts = COLORS.map((c) => hand.filter((h) => h.color === c).length);
    return { type: 'PlayCard', card, chosenColor: COLORS[counts.indexOf(Math.max(...counts))] };
  }
}
