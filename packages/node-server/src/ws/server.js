// Servidor WebSocket (browser <-> nó) — frente P2.
// Mensagens: JoinMatch, PlayCard, DrawCard, SayUno (in) / StateUpdate, Error (out).
// Ver docs/02-arquitetura.md.

export function startWsServer(config, clock) {
  // TODO(P2):
  //  1. criar WebSocketServer (lib `ws`) na porta config.wsPort
  //  2. ao receber ação do browser:
  //       - se este nó for líder: aplicar no motor de jogo + replicar
  //       - senão: encaminhar ao líder via gRPC (ForwardAction)
  //  3. empurrar StateUpdate aos browsers conectados
  console.log(`[ws] (stub) escutaria browsers na porta ${config.wsPort}`);
}
