// Recuperação de falhas de comunicação: timeout + retry com backoff exponencial.
// Implementado à mão (Entrega 2). Ver docs/03-requisitos-distribuidos.md item 5.
//
// Ideia: uma falha de rede ou uma troca de líder é, em geral, TRANSITÓRIA. Em
// vez de devolver erro ao jogador, a operação é repetida depois de um tempo que
// cresce exponencialmente (base, 2*base, 4*base, ... até `maxMs`). Um pedaço
// aleatório ("jitter") evita que vários nós repitam todos no mesmo instante.
//
// Repetir só é seguro porque toda ação tem um id único (actionId): se a 1ª
// tentativa foi aplicada e só a resposta se perdeu, o líder reconhece o id e
// não aplica de novo (ver match-service.js).

// Códigos de erro transitório. Vão no começo de Ack.message ("CODIGO: detalhe")
// para atravessar o gRPC sem campo novo no Ack.
export const ErrorCode = Object.freeze({
  NOT_LEADER: 'NOT_LEADER', //     quem recebeu não é (mais) o líder
  NO_LEADER: 'NO_LEADER', //       eleição em andamento
  NO_QUORUM: 'NO_QUORUM', //       líder não conseguiu a maioria de confirmações
  RECOVERING: 'RECOVERING', //     novo líder ainda sincronizando réplicas
  STALE_TERM: 'STALE_TERM', //     mensagem de um líder de época antiga
  TIMEOUT: 'TIMEOUT', //           operação passou do prazo
});

const TRANSIENT_CODES = new Set(Object.values(ErrorCode));

// Status gRPC que indicam falha de comunicação (e não erro de regra):
// 1 CANCELLED, 4 DEADLINE_EXCEEDED, 14 UNAVAILABLE.
const TRANSIENT_GRPC_STATUS = new Set([1, 4, 14]);

/** Erro que vale a pena repetir. A mensagem começa com o código. */
export class TransientError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'TransientError';
    this.code = code;
    this.transient = true;
  }
}

/** Monta um Ack de erro transitório (atravessa o gRPC em Ack.message). */
export function transientAck(code, detail = '') {
  return { ok: false, message: detail ? `${code}: ${detail}` : code };
}

/** Lê o código de um Ack/erro ("NO_QUORUM: ..." -> "NO_QUORUM"), ou null. */
export function errorCodeOf(messageOrAck) {
  const msg = typeof messageOrAck === 'string' ? messageOrAck : messageOrAck?.message ?? '';
  const code = String(msg).split(':', 1)[0].trim();
  return TRANSIENT_CODES.has(code) ? code : null;
}

/** Ack com ok=false cujo motivo é transitório? */
export function isTransientAck(ack) {
  return Boolean(ack) && ack.ok === false && errorCodeOf(ack) !== null;
}

/** Erro de rede/gRPC ou TransientError? Erro de regra do jogo não é. */
export function isRetryable(err) {
  if (!err) return false;
  if (err.transient) return true;
  if (typeof err.code === 'number' && TRANSIENT_GRPC_STATUS.has(err.code)) return true;
  return errorCodeOf(err.message) !== null;
}

/**
 * Espera antes da tentativa `attempt` (0 = primeira repetição).
 * Exponencial com teto: d = min(maxMs, baseMs * 2^attempt).
 * Jitter:
 *   - 'equal' (padrão): d/2 + aleatório(0, d/2) — nunca espera menos que d/2;
 *   - 'full': aleatório(0, d);
 *   - 'none': d.
 */
export function backoffDelay(attempt, { baseMs = 200, maxMs = 2000, jitter = 'equal', random = Math.random } = {}) {
  const d = Math.min(maxMs, baseMs * 2 ** attempt);
  if (jitter === 'none') return d;
  if (jitter === 'full') return Math.round(random() * d);
  return Math.round(d / 2 + random() * (d / 2));
}

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Executa `fn(attempt)` e repete em caso de erro transitório.
 *
 * @param {(attempt:number)=>Promise<any>} fn
 * @param {object} [opts]
 * @param {number} [opts.retries=6]   repetições além da 1ª tentativa.
 * @param {number} [opts.baseMs=200]
 * @param {number} [opts.maxMs=2000]
 * @param {'equal'|'full'|'none'} [opts.jitter='equal']
 * @param {(err:any)=>boolean} [opts.shouldRetry=isRetryable]
 * @param {(info:{attempt:number, delay:number, err:any})=>void} [opts.onRetry]
 * @param {(ms:number)=>Promise<void>} [opts.sleep]  injetável nos testes.
 * @param {()=>number} [opts.random]                 injetável nos testes.
 * @returns {Promise<any>} o resultado da 1ª tentativa bem-sucedida.
 * @throws o último erro, se as tentativas acabarem ou o erro não for transitório.
 */
export async function retryWithBackoff(fn, opts = {}) {
  const {
    retries = 6,
    baseMs = 200,
    maxMs = 2000,
    jitter = 'equal',
    shouldRetry = isRetryable,
    onRetry = () => {},
    sleep = realSleep,
    random = Math.random,
  } = opts;

  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= retries || !shouldRetry(err)) throw err;
      const delay = backoffDelay(attempt, { baseMs, maxMs, jitter, random });
      onRetry({ attempt: attempt + 1, delay, err });
      await sleep(delay);
    }
  }
}

/**
 * Limita o tempo de espera de uma promessa.
 * Sem `fallback`: rejeita com TransientError(TIMEOUT) ao estourar.
 * Com `fallback`: resolve com ele (útil para "não respondeu = false").
 */
export function withTimeout(promise, ms, { fallback, label = 'operação' } = {}) {
  const hasFallback = arguments.length >= 3 && arguments[2] && 'fallback' in arguments[2];
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      if (hasFallback) resolve(fallback);
      else reject(new TransientError(ErrorCode.TIMEOUT, `${label} passou de ${ms}ms`));
    }, ms);
    Promise.resolve(promise).then(
      (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (hasFallback) resolve(fallback);
        else reject(err);
      },
    );
  });
}
