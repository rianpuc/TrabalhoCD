// Relógio lógico de Lamport — frente C (Coordenação).
// Implementação MANUAL (requisito da matéria: não usar lib).
// Ver docs/03-requisitos-distribuidos.md item 2.

export class LamportClock {
  constructor(initial = 0) {
    this.value = initial;
  }

  /** Valor atual do relógio (sem avançar). */
  get() {
    return this.value;
  }

  /** Antes de enviar uma mensagem / gerar um evento local: L = L + 1. */
  tick() {
    this.value += 1;
    return this.value;
  }

  /** Ao receber uma mensagem com timestamp `received`: L = max(L, Lm) + 1. */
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

// --- Helpers de integração com o transporte (gRPC/WebSocket) ---------------
// Objetivo: a camada de transporte (frente B) pluga estas funções em TODA
// mensagem enviada/recebida, sem precisar conhecer a regra de Lamport.

/**
 * Carimba uma mensagem de saída com o timestamp de Lamport deste nó.
 * Avança o relógio (tick) e devolve uma CÓPIA da mensagem com `lamport` setado.
 *
 * @param {LamportClock} clock
 * @param {object} message  payload a enviar (ex.: ActionRequest).
 * @returns {object} cópia de `message` com o campo `lamport` preenchido.
 */
export function stampOutgoing(clock, message = {}) {
  const lamport = clock.tick();
  return { ...message, lamport };
}

/**
 * Processa uma mensagem recebida: aplica a regra de atualização de Lamport
 * com base no `lamport` que veio na mensagem (se houver).
 * Não muta a mensagem; apenas avança o relógio e retorna o novo valor.
 *
 * @param {LamportClock} clock
 * @param {object} message  payload recebido (pode conter `lamport`).
 * @returns {number} novo valor do relógio local.
 */
export function observeIncoming(clock, message = {}) {
  if (message && message.lamport != null) {
    return clock.update(message.lamport);
  }
  // Mensagem sem timestamp: ainda assim conta como um evento local.
  return clock.tick();
}
