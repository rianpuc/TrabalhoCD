import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backoffDelay,
  retryWithBackoff,
  withTimeout,
  isRetryable,
  isTransientAck,
  transientAck,
  errorCodeOf,
  TransientError,
  ErrorCode,
} from '../src/resilience/retry.js';

const noSleep = async () => {};

test('backoff: cresce exponencialmente e respeita o teto', () => {
  const opts = { baseMs: 100, maxMs: 1000, jitter: 'none' };
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((a) => backoffDelay(a, opts)),
    [100, 200, 400, 800, 1000, 1000],
  );
});

test('backoff: jitter "equal" fica entre metade e o valor cheio', () => {
  const lo = backoffDelay(3, { baseMs: 100, maxMs: 10000, random: () => 0 });
  const hi = backoffDelay(3, { baseMs: 100, maxMs: 10000, random: () => 1 });
  assert.equal(lo, 400);
  assert.equal(hi, 800);
});

test('retry: repete falhas transitórias até dar certo', async () => {
  let calls = 0;
  const waits = [];
  const result = await retryWithBackoff(
    async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('UNAVAILABLE'), { code: 14 });
      return 'ok';
    },
    { sleep: async (ms) => waits.push(ms), jitter: 'none', baseMs: 10 },
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);
});

test('retry: erro de regra (não transitório) não é repetido', async () => {
  let calls = 0;
  await assert.rejects(
    retryWithBackoff(
      async () => {
        calls += 1;
        throw new Error('não é a vez deste jogador');
      },
      { sleep: noSleep },
    ),
    /não é a vez/,
  );
  assert.equal(calls, 1);
});

test('retry: desiste depois de `retries` repetições e devolve o último erro', async () => {
  let calls = 0;
  const retries = [];
  await assert.rejects(
    retryWithBackoff(
      async () => {
        calls += 1;
        throw new TransientError(ErrorCode.NO_LEADER, `tentativa ${calls}`);
      },
      { retries: 3, sleep: noSleep, onRetry: ({ attempt }) => retries.push(attempt) },
    ),
    /NO_LEADER: tentativa 4/,
  );
  assert.equal(calls, 4);
  assert.deepEqual(retries, [1, 2, 3]);
});

test('erros transitórios: gRPC DEADLINE_EXCEEDED/UNAVAILABLE e códigos do sistema', () => {
  assert.ok(isRetryable({ code: 4 }));
  assert.ok(isRetryable({ code: 14 }));
  assert.ok(!isRetryable({ code: 3 })); // INVALID_ARGUMENT
  assert.ok(isRetryable(new TransientError(ErrorCode.RECOVERING)));
  assert.ok(isRetryable(new Error('NO_QUORUM: 1/2 confirmações')));
  assert.ok(!isRetryable(new Error('jogada inválida')));
  assert.equal(errorCodeOf('NOT_LEADER: o líder é 2'), 'NOT_LEADER');
  assert.ok(isTransientAck(transientAck(ErrorCode.NO_QUORUM, 'x')));
  assert.ok(!isTransientAck({ ok: false, message: 'carta não está na mão do jogador' }));
  assert.ok(!isTransientAck({ ok: true, message: 'NO_QUORUM' }));
});

test('withTimeout: rejeita com TIMEOUT ou devolve o fallback', async () => {
  const never = new Promise(() => {});
  await assert.rejects(withTimeout(never, 10), /^TransientError: TIMEOUT|TIMEOUT/);
  assert.equal(await withTimeout(never, 10, { fallback: false }), false);
  assert.equal(await withTimeout(Promise.resolve(7), 50), 7);
  assert.equal(await withTimeout(Promise.reject(new Error('x')), 50, { fallback: 'fb' }), 'fb');
});
