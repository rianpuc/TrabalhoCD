// Relógio lógico de Lamport, implementado à mão (requisito da matéria).
// Ver docs/03-requisitos-distribuidos.md item 2.

export class LamportClock {
  constructor(initial = 0) {
    this.value = initial;
  }

  /** Valor atual, sem avançar. */
  get() {
    return this.value;
  }

  /** Antes de enviar/gerar um evento: L = L + 1. */
  tick() {
    this.value += 1;
    return this.value;
  }

  /** Ao receber um timestamp: L = max(L, recebido) + 1. */
  update(received) {
    const incoming = Number(received) || 0;
    this.value = Math.max(this.value, incoming) + 1;
    return this.value;
  }
}

/**
 * Ordenação total de eventos: desempate de timestamps iguais pelo id do nó.
 * Retorna < 0 se `a` vem antes de `b`, > 0 se depois, 0 se o mesmo evento.
 */
export function compareEvents(a, b) {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  return a.nodeId - b.nodeId;
}

// Helpers para o transporte carimbar/observar o relógio em cada mensagem sem
// precisar conhecer a regra de Lamport.

/** Carimba `lamport` numa mensagem de saída (avança o relógio) e devolve uma cópia. */
export function stampOutgoing(clock, message = {}) {
  const lamport = clock.tick();
  return { ...message, lamport };
}

/** Observa o `lamport` de uma mensagem recebida; sem timestamp, conta como evento local. */
export function observeIncoming(clock, message = {}) {
  if (message && message.lamport != null) {
    return clock.update(message.lamport);
  }
  return clock.tick();
}
