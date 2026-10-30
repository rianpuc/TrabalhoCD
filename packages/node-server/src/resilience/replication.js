// Detecção de falha (heartbeat) + replicação de estado — frente P4.
// Ver docs/03-requisitos-distribuidos.md itens 5 e 6.

export class FailureDetector {
  constructor(config, onLeaderDown) {
    this.config = config;
    this.onLeaderDown = onLeaderDown; // callback que dispara nova eleição
  }
  // TODO(P4):
  //  - enviar Heartbeat periódico (gRPC) aos peers
  //  - marcar líder como morto se não houver heartbeat em T ms -> onLeaderDown()
}

export class StateReplicator {
  constructor(config) {
    this.config = config;
  }
  // TODO(P4):
  //  - no líder: a cada mutação, chamar ReplicateState em todas as réplicas
  //  - esticar (Entrega 2): 2PC (prepare/commit) antes de confirmar ao jogador
}
