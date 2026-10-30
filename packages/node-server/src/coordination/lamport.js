// Relógio lógico de Lamport — frente P3.
// Implementação MANUAL (requisito da matéria: não usar lib).

export class LamportClock {
  constructor(initial = 0) {
    this.value = initial;
  }

  /** Antes de enviar uma mensagem / gerar um evento local. */
  tick() {
    this.value += 1;
    return this.value;
  }

  /** Ao receber uma mensagem com timestamp `received`. */
  update(received) {
    this.value = Math.max(this.value, received) + 1;
    return this.value;
  }
}

/**
 * Ordenação total de eventos: desempate de timestamps iguais pelo id do nó.
 * Retorna < 0 se `a` vem antes de `b`.
 */
export function compareEvents(a, b) {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  return a.nodeId - b.nodeId;
}
