// F1.7 — saúde separada: processo, armazenamento e WhatsApp; público mínimo, detalhe só admin.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { healthReport, storageHealth, whatsappHealth, readyHandler, healthDetailsHandler, isReady } from '../src/ops/health.ts';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, ownerLoginBody } from './helpers/owner.mjs';

const restore = (state, extra = {}) => ({ state, startedAt: null, finishedAt: null, conversations: 0, messages: 0, orphanMessages: 0, attention: [], lastError: null, ...extra });
const media = (extra = {}) => ({ checkedAt: '', total: 0, ok: 0, hashed: 0, missing: [], corrupt: [], orphanFiles: 0, partialFilesRemoved: 0, ...extra });
const mirror = (extra = {}) => ({ running: true, consecutiveFailures: 0, attention: [], lastSuccessAt: null, ...extra });
const wa = (extra = {}) => ({ connected: false, connecting: false, hasQr: false, reconnect: null, diagnosisError: null, ...extra });

describe('F1.7 — avaliação de saúde', () => {
  test('armazenamento: planilhas desligadas e anexos ok = ok; cada problema aparece na parte certa', () => {
    assert.equal(storageHealth({ restore: restore('desligado'), mirror: null, media: media() }).state, 'ok');
    assert.equal(storageHealth({ restore: restore('lendo'), mirror: mirror(), media: media() }).state, 'starting');
    assert.equal(storageHealth({ restore: restore('ok'), mirror: mirror(), media: null }).parts.media.state, 'starting');
    const failing = storageHealth({ restore: restore('falhou'), mirror: mirror({ consecutiveFailures: 4 }), media: media({ missing: ['a'] }) });
    assert.equal(failing.state, 'degraded');
    assert.equal(failing.parts.restore.state, 'degraded');
    assert.match(failing.parts.mirror.reason, /4 falhas/);
    assert.match(failing.parts.media.reason, /1 anexos ausentes/);
    assert.equal(storageHealth({ restore: restore('ok'), mirror: mirror({ running: false }), media: media() }).state, 'down');
    assert.equal(storageHealth({ restore: restore('ok', { attention: ['x'] }), mirror: mirror(), media: media() }).state, 'degraded');
  });

  test('WhatsApp: conectado, conectando, QR, reconectando, parado pelo admin e motivos de parada', () => {
    assert.equal(whatsappHealth(wa({ connected: true })).state, 'ok');
    assert.equal(whatsappHealth(wa({ connecting: true })).state, 'starting');
    assert.match(whatsappHealth(wa({ hasQr: true })).reason, /QR/);
    assert.match(whatsappHealth(wa({ reconnect: { attempt: 2, nextAt: '' } })).reason, /tentativa 2/);
    assert.equal(whatsappHealth(wa({ reconnect: { stopped: 'manual' } })).state, 'off');
    assert.equal(whatsappHealth(wa({ diagnosisError: 'session_locked' })).state, 'down');
    for (const stopped of ['logged_out', 'replaced', 'lock_lost', 'forbidden', 'not_retryable', 'not_paired', 'exhausted']) {
      const result = whatsappHealth(wa({ reconnect: { stopped } }));
      assert.equal(result.state, 'down', stopped);
      assert.ok(result.reason && result.reason !== 'desconectado', stopped);
    }
    assert.equal(whatsappHealth(wa()).state, 'off');
  });

  test('pronto = partida terminou de ler o histórico; WhatsApp fora não tira a prontidão', () => {
    assert.equal(isReady(restore('lendo')), false);
    for (const state of ['desligado', 'ok', 'falhou']) assert.equal(isReady(restore(state)), true);
    const report = healthReport({ uptimeMs: 65_400, memoryRssBytes: 50 * 1024 * 1024, restore: restore('ok'), mirror: null, media: media(), whatsapp: wa({ reconnect: { stopped: 'logged_out' } }) });
    assert.equal(report.ready, true);
    assert.equal(report.process.uptimeSeconds, 65);
    assert.equal(report.process.memoryMb, 50);
    assert.equal(report.whatsapp.state, 'down');
    assert.equal(report.storage.state, 'ok');
  });

  test('rotas: ready só com { ready } e 503 durante a partida; detalhe exige admin', () => {
    const res = () => ({ statusCode: 200, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
    const r1 = res(); readyHandler(() => restore('lendo'))({}, r1);
    assert.deepEqual([r1.statusCode, r1.body], [503, { ready: false }]);
    const r2 = res(); readyHandler(() => restore('ok'))({}, r2);
    assert.deepEqual([r2.statusCode, r2.body], [200, { ready: true }]);
    const input = () => ({ uptimeMs: 1, memoryRssBytes: 1, restore: restore('ok'), mirror: null, media: media(), whatsapp: wa() });
    for (const [user, code] of [[undefined, 401], [{ role: 'agent' }, 403], [{ role: 'admin' }, 200]]) {
      const r = res(); healthDetailsHandler(input, () => user)({}, r);
      assert.equal(r.statusCode, code);
      if (code !== 200) assert.equal(r.body.storage, undefined, 'nada do detalhe vaza');
    }
  });
});

test('F1.7 — servidor real: health e ready públicos e mínimos; detalhe só com login de admin', async () => {
  const srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
  try {
    assert.deepEqual(await json(await fetch(srv.base + '/api/health')), { ok: true });
    const ready = await fetch(srv.base + '/api/health/ready');
    assert.equal(ready.status, 200);
    assert.deepEqual(await json(ready), { ready: true });
    assert.equal((await fetch(srv.base + '/api/health/details')).status, 401);

    const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await ownerLoginBody(srv.base)) });
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    const details = await json(await fetch(srv.base + '/api/health/details', { headers: { cookie } }));
    assert.equal(details.ready, true);
    assert.equal(details.process.state, 'ok');
    assert.equal(details.storage.parts.local.state, 'ok');
    assert.equal(details.storage.parts.mirror.state, 'off');
    assert.equal(details.whatsapp.state, 'off', 'sem sessão pareada, WhatsApp desligado');
  } finally { await srv.stop(); }
});
