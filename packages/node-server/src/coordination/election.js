// Eleição de líder — algoritmo do Valentão (Bully) — frente P3.
// Implementação MANUAL (requisito da matéria).
// Ver docs/03-requisitos-distribuidos.md item 3.

export class BullyElection {
  constructor(nodeId, peers) {
    this.nodeId = nodeId;
    this.peers = peers;     // ids/endpoints dos outros nós
    this.leaderId = null;
  }

  // TODO(P3):
  //  - startElection(): envia Election a todos com id MAIOR
  //  - onElection(fromId): responde (sou maior) e inicia a própria eleição
  //  - onCoordinator(id): registra novo líder
  //  - se ninguém maior responde -> declara-se líder (envia Coordinator)
}
