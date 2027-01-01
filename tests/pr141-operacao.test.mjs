// PR #141 (R-5 do parecer v3): operação do livro de envios.
// - dois processos na mesma pasta de dados: o segundo não sobe;
// - livro de envios inválido: o CRM continua no ar, só os envios com chave ficam bloqueados.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireDataDirLock, DataDirLockedError } from '../src/ops/instance-lock.ts';
import { sendLedgerHealth } from '../src/ops/health.ts';
import { startServer } from './helpers/server.mjs';

const DEV = { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' };

describe('R-5 — um processo por pasta de dados', () => {
  test('trava: segunda aquisição com dono vivo falha; dono encerrado libera', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-instancia-'));
    try {
      const first = acquireDataDirLock(dir, { pid: 1111, isProcessAlive: () => true });
      assert.throws(() => acquireDataDirLock(dir, { pid: 2222, isProcessAlive: () => true }), DataDirLockedError);
      // Processo dono encerrado (mesmo computador): a trava abandonada é recuperada.
      const second = acquireDataDirLock(dir, { pid: 3333, isProcessAlive: pid => pid !== 1111 });
      assert.equal(first.owned(), false);
      assert.equal(second.owned(), true);
      second.stop();
      first.stop();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('servidor real: o segundo processo na mesma pasta não sobe e o primeiro continua no ar', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-dois-processos-'));
    const first = await startServer({ env: DEV, workDir });
    try {
      await assert.rejects(() => startServer({ env: DEV, workDir }), /pasta de dados/);
      assert.equal(first.alive, true);
      assert.equal((await fetch(first.base + '/api/health')).status, 200);
    } finally {
      await first.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('servidor real: depois que o primeiro cai (kill -9), um novo processo assume a pasta', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-reinicio-'));
    const first = await startServer({ env: DEV, workDir });
    await first.crash();
    const second = await startServer({ env: DEV, workDir });
    try {
      assert.equal((await fetch(second.base + '/api/health')).status, 200);
    } finally {
      await second.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe('R-5 — livro de envios inválido não derruba o CRM', () => {
  test('servidor sobe, saúde mostra o livro indisponível e envio com chave recebe 503 sem enviar', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-livro-invalido-'));
    fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
    const ledgerFile = path.join(workDir, 'data', 'send-ledger.json');
    fs.writeFileSync(ledgerFile, '{ livro quebrado');
    const srv = await startServer({ env: DEV, workDir });
    try {
      assert.equal((await fetch(srv.base + '/api/health')).status, 200, 'o CRM está no ar');
      assert.equal((await fetch(srv.base + '/api/conversations')).status, 200, 'telas que não enviam continuam funcionando');
      const health = await (await fetch(srv.base + '/api/health/details')).json();
      assert.equal(health.sendLedger.state, 'down');
      const send = await fetch(srv.base + '/api/messages/send', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'chave-livro-quebrado' }, body: JSON.stringify({ jid: '5585999990001@s.whatsapp.net', text: 'oi' }) });
      assert.equal(send.status, 503);
      assert.match((await send.json()).error, /Nenhuma mensagem foi enviada/);
      const admin = await fetch(srv.base + '/api/admin/send-intents');
      assert.equal(admin.status, 503);
      assert.equal((await admin.json()).stats.available, false);
      assert.equal(fs.readFileSync(ledgerFile, 'utf8'), '{ livro quebrado', 'o arquivo original fica para conferência');
    } finally {
      await srv.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe('R-2 — saúde do livro de envios', () => {
  const base = { available: true, reason: null, entries: 0, pending: 0, completed: 0, maxEntries: 100, oldestPendingAt: null };
  test('ok, pendentes aguardando conferência, perto do limite e indisponível', () => {
    assert.equal(sendLedgerHealth(base).state, 'ok');
    const pending = sendLedgerHealth({ ...base, entries: 2, pending: 2, oldestPendingAt: 0 }, 30 * 60_000);
    assert.equal(pending.state, 'degraded');
    assert.match(pending.reason, /2 envio\(s\) com resultado incerto/);
    assert.equal(pending.oldestPendingMinutes, 30);
    assert.match(sendLedgerHealth({ ...base, entries: 85, completed: 85 }).reason, /85% da capacidade/);
    assert.equal(sendLedgerHealth({ ...base, available: false, reason: 'x' }).state, 'down');
  });
});
