// Servidor WebSocket (browser <-> nó) — frente B (Transporte).
// Mensagens IN:  JoinMatch, PlayCard, DrawCard, SayUno
// Mensagens OUT: StateUpdate, Error
// Ver docs/02-arquitetura.md. A lógica de jogo fica no MatchService.

import { WebSocketServer } from 'ws';
import { observeIncoming } from '../coordination/lamport.js';

/**
 * Sobe o servidor WebSocket deste nó.
 * @param {object} config  { nodeId, wsPort }
 * @param {import('../coordination/lamport.js').LamportClock} clock
 * @param {import('./match-service.js').MatchService} matchService
 * @returns {object} { wss, close }
 */
export function startWsServer(config, clock, matchService) {
  const wss = new WebSocketServer({ port: config.wsPort });
  const log = (m) => console.log(`[ws nó ${config.nodeId}] ${m}`);

  wss.on('listening', () => log(`escutando browsers na porta ${config.wsPort}`));

  wss.on('connection', (ws) => {
    // playerId é definido no JoinMatch; antes disso a conexão é "anônima".
    ws.playerId = null;

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return send(ws, { type: 'Error', message: 'mensagem inválida (JSON esperado)' });
      }

      // Lamport: cada mensagem recebida do browser é um evento observável.
      observeIncoming(clock, msg);

      handleMessage(ws, msg).catch((err) =>
        send(ws, { type: 'Error', message: String(err?.message ?? err) }),
      );
    });

    ws.on('close', () => {
      if (ws.playerId) matchService.leave(ws.playerId);
    });
  });

  async function handleMessage(ws, msg) {
    switch (msg.type) {
      case 'JoinMatch': {
        const playerId = String(msg.playerId ?? '').trim();
        if (!playerId) return send(ws, { type: 'Error', message: 'JoinMatch exige playerId' });
        ws.playerId = playerId;
        matchService.join(playerId, ws);
        return;
      }
      case 'PlayCard':
        return submit(ws, {
          type: 'PLAY_CARD',
          playerId: ws.playerId,
          card: msg.card,
          chosenColor: msg.chosenColor,
        });
      case 'DrawCard':
        return submit(ws, { type: 'DRAW_CARD', playerId: ws.playerId });
      case 'SayUno':
        return submit(ws, { type: 'SAY_UNO', playerId: ws.playerId });
      default:
        return send(ws, { type: 'Error', message: `tipo desconhecido: ${msg.type}` });
    }
  }

  async function submit(ws, action) {
    if (!ws.playerId) return send(ws, { type: 'Error', message: 'faça JoinMatch primeiro' });
    const ack = await matchService.submitAction(action);
    if (ack && ack.ok === false) send(ws, { type: 'Error', message: ack.message || 'ação recusada' });
  }

  return {
    wss,
    close: () => new Promise((resolve) => wss.close(() => resolve())),
  };
}

function send(ws, obj) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    /* conexão fechada */
  }
}
