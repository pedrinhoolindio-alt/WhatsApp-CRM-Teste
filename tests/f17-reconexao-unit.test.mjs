// F1.7 — regra de reconexão automática (sem servidor).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideAfterClose, readReconnectDelays, DEFAULT_RECONNECT_DELAYS_MS, MAX_RECONNECT_ATTEMPTS } from '../src/whatsapp/reconnect.ts';

const base = { statusCode: 408, paired: true, manualStop: false, attemptsSoFar: 0 };

describe('F1.7 — decisão após fechar a conexão', () => {
  test('queda recuperável de sessão pareada: espera crescente, a última se repete', () => {
    const delays = [];
    for (let attemptsSoFar = 0; attemptsSoFar < 7; attemptsSoFar++) {
      const decision = decideAfterClose({ ...base, attemptsSoFar });
      assert.equal(decision.action, 'reconnect');
      assert.equal(decision.attempt, attemptsSoFar + 1);
      delays.push(decision.delayMs);
    }
    assert.deepEqual(delays, [2000, 5000, 15000, 30000, 60000, 60000, 60000]);
    assert.equal(decideAfterClose({ ...base, statusCode: undefined }).action, 'reconnect');
    for (const statusCode of [408, 428, 500, 503]) assert.equal(decideAfterClose({ ...base, statusCode }).action, 'reconnect', String(statusCode));
  });

  test('para: limite, logout, substituída, proibida, multidispositivo, sem pareamento, manual', () => {
    assert.deepEqual(decideAfterClose({ ...base, attemptsSoFar: MAX_RECONNECT_ATTEMPTS }), { action: 'stop', reason: 'exhausted' });
    assert.deepEqual(decideAfterClose({ ...base, statusCode: 401 }), { action: 'stop', reason: 'logged_out' });
    assert.deepEqual(decideAfterClose({ ...base, statusCode: 440 }), { action: 'stop', reason: 'replaced' });
    assert.deepEqual(decideAfterClose({ ...base, statusCode: 403 }), { action: 'stop', reason: 'forbidden' });
    assert.deepEqual(decideAfterClose({ ...base, statusCode: 411 }), { action: 'stop', reason: 'not_retryable' });
    assert.deepEqual(decideAfterClose({ ...base, paired: false }), { action: 'stop', reason: 'not_paired' });
    assert.deepEqual(decideAfterClose({ ...base, manualStop: true, statusCode: 401 }), { action: 'stop', reason: 'manual' });
  });

  test('WHATSAPP_RECONNECT_DELAYS_MS: lista válida ou o padrão', () => {
    assert.deepEqual(readReconnectDelays('100, 200'), [100, 200]);
    for (const bad of [undefined, '', ' ', 'abc', '100,-1', '0', '1.5', '100,,200', String(11 * 60_000)]) {
      assert.equal(readReconnectDelays(bad), DEFAULT_RECONNECT_DELAYS_MS, String(bad));
    }
  });
});
