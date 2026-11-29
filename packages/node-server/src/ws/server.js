// Servidor WebSocket (browser <-> nó).
// Entra: JoinMatch, PlayCard, DrawCard, SayUno. Sai: StateUpdate, Error, Info.
// A lógica de jogo fica no MatchService; aqui é só a ponte com o browser.
//
// Entrega 2: se a mensagem trouxer `reqId`, o nó responde também um
// { type: 'Ack', reqId, ok, message, actionId } quando a ação termina (depois
// de retries e do commit). O front não usa; os bots dos experimentos usam para
// medir latência e conferir que nenhuma ação confirmada se perdeu.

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

      handleMessage(ws, msg).catch((err) => send(ws, { type: 'Error', message: String(err?.message ?? err) }));
    });

    ws.on('close', () => {
      if (ws.playerId) matchService.leave(ws.playerId, ws);
    });
  });

  async function handleMessage(ws, msg) {
    switch (msg.type) {
      case 'JoinMatch': {
        const playerId = String(msg.playerId ?? '').trim();
        if (!playerId) return send(ws, { type: 'Error', message: 'JoinMatch exige playerId' });
        ws.playerId = playerId;
        const ack = await matchService.join(playerId, ws);
        return replyAck(ws, msg, ack);
      }
      case 'PlayCard':
        return submit(ws, msg, {
          type: 'PLAY_CARD',
          playerId: ws.playerId,
          card: msg.card,
          chosenColor: msg.chosenColor,
        });
      case 'DrawCard':
        return submit(ws, msg, { type: 'DRAW_CARD', playerId: ws.playerId });
      case 'SayUno':
        return submit(ws, msg, { type: 'SAY_UNO', playerId: ws.playerId });
      default:
        return send(ws, { type: 'Error', message: `tipo desconhecido: ${msg.type}` });
    }
  }

  async function submit(ws, msg, action) {
    if (!ws.playerId) return send(ws, { type: 'Error', message: 'faça JoinMatch primeiro' });
    const ack = await matchService.submitAction(action);
    if (ack && ack.ok === false) send(ws, { type: 'Error', message: ack.message || 'ação recusada' });
    replyAck(ws, msg, ack);
  }

  return {
    wss,
    close: () =>
      new Promise((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close(() => resolve());
      }),
  };
}

function replyAck(ws, msg, ack) {
  if (msg.reqId == null) return;
  send(ws, {
    type: 'Ack',
    reqId: msg.reqId,
    ok: ack?.ok !== false,
    message: ack?.message ?? '',
    actionId: ack?.actionId ?? '',
  });
}

function send(ws, obj) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    /* conexão fechada */
  }
}
