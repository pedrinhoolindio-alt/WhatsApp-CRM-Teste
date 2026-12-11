// F1.7 — livro durável de envios: reinício não pode liberar uma chave ambígua.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DurableSendLedger, LedgerFullError, LedgerOwnerLimitError, LedgerUnavailableError, decodeLedgerId } from '../src/crm/durable-send-ledger.ts';
import { SEND_KEY_TTL_MS, SEND_LEDGER_COMPLETED_TTL_MS } from '../src/crm/send-ttl.ts';

test('intenção pendente sobrevive ao reinício e bloqueia reenvio', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const first = new DurableSendLedger(file);
    assert.equal((await first.begin('send\\0user\\0key-12345678', 'fp-1')).kind, 'started');
    const afterRestart = new DurableSendLedger(file);
    assert.equal((await afterRestart.begin('send\\0user\\0key-12345678', 'fp-1')).kind, 'pending');
    assert.equal((await afterRestart.begin('send\\0user\\0key-12345678', 'fp-2')).kind, 'conflict');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('resultado confirmado é reproduzido após reinício sem novo envio', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const first = new DurableSendLedger(file);
    const key = 'send\\0user\\0key-abcdefgh';
    assert.equal((await first.begin(key, 'fp')).kind, 'started');
    await first.complete(key, 'fp', { status: 200, body: { ok: true, id: 'MSG1' } });
    const afterRestart = new DurableSendLedger(file);
    const replay = await afterRestart.begin(key, 'fp');
    assert.equal(replay.kind, 'completed');
    if (replay.kind === 'completed') assert.deepEqual(replay.entry.result, { status: 200, body: { ok: true, id: 'MSG1' } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('falha de pré-condição libera intenção; registro corrompido bloqueia só os envios', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file);
    const key = 'send\\0user\\0key-abcdefgh';
    await ledger.begin(key, 'fp');
    await ledger.release(key, 'fp');
    assert.equal((await new DurableSendLedger(file).begin(key, 'fp')).kind, 'started');
    // R-5: livro ilegível não derruba o processo; os envios com chave ficam bloqueados (nada sai)
    // e o arquivo original não é sobrescrito, para conferência manual.
    fs.writeFileSync(file, '{ quebrado');
    const broken = new DurableSendLedger(file);
    assert.equal(broken.stats().available, false);
    assert.match(broken.stats().reason, /ilegível/);
    await assert.rejects(() => broken.begin(key, 'fp'), LedgerUnavailableError);
    await assert.rejects(() => broken.resolve(key, 'sent', 'admin'), LedgerUnavailableError);
    assert.throws(() => broken.listPending(), LedgerUnavailableError);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ quebrado');
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { k: { fingerprint: 'x', state: 'feito', createdAt: 1, expiresAt: 2 } } }));
    assert.equal(new DurableSendLedger(file).stats().available, false, 'estrutura inválida também bloqueia');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reservas concorrentes da mesma chave são serializadas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file);
    const results = await Promise.all([
      ledger.begin('send\\0user\\0same-key-123', 'fp'),
      ledger.begin('send\\0user\\0same-key-123', 'fp'),
      ledger.begin('send\\0user\\0same-key-123', 'fp')
    ]);
    assert.equal(results.filter(result => result.kind === 'started').length, 1);
    assert.equal(results.filter(result => result.kind === 'pending').length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('falha ao persistir begin não deixa chave fantasma na memória', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const dir = path.join(root, 'data');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.writeFileSync(dir, 'não é uma pasta');
    await assert.rejects(() => ledger.begin('send\\0user\\0ghost-key-123', 'fp'));
    fs.rmSync(dir, { force: true });
    fs.mkdirSync(dir);
    assert.equal((await ledger.begin('send\\0user\\0ghost-key-123', 'fp')).kind, 'started');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('capacidade recupera espaço após expiração dos resultados concluídos', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  let now = 1_000;
  try {
    const ledger = new DurableSendLedger(file, { ttlMs: 100, maxEntries: 3, now: () => now });
    for (let i = 0; i < 3; i++) {
      const key = 'send\\0user\\0completed-' + i;
      await ledger.begin(key, 'fp-' + i);
      await ledger.complete(key, 'fp-' + i, { status: 200, body: { ok: true } });
    }
    now += 101;
    assert.equal((await ledger.begin('send\\0user\\0fourth-123', 'fp-4')).kind, 'started');
    assert.equal(ledger.stats().entries, 1, 'os concluídos vencidos saíram');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// R-2 (parecer v3): concluídos não ocupam o limite global; pendentes nunca são descartados.
test('R-2 capacidade: livro cheio despeja o concluído mais antigo, nunca um pendente', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  let now = 1_000;
  try {
    const ledger = new DurableSendLedger(file, { maxEntries: 3, now: () => now });
    await ledger.begin('send\\0a\\0pendente-01', 'p1', { owner: 'a' });
    for (let i = 0; i < 2; i++) {
      now += 10;
      await ledger.begin('send\\0a\\0concluido-' + i, 'c' + i, { owner: 'a' });
      await ledger.complete('send\\0a\\0concluido-' + i, 'c' + i, { status: 200, body: { ok: true, n: i } });
    }
    // Cheio (1 pendente + 2 concluídos dentro do prazo): a chave nova entra no lugar do concluído mais antigo.
    assert.equal((await ledger.begin('send\\0b\\0nova-chave-1', 'n1', { owner: 'b' })).kind, 'started');
    const after = new DurableSendLedger(file, { maxEntries: 3, now: () => now });
    assert.equal((await after.begin('send\\0a\\0pendente-01', 'p1')).kind, 'pending', 'o pendente continua bloqueando o reenvio');
    assert.equal((await after.begin('send\\0a\\0concluido-1', 'c1')).kind, 'completed', 'o concluído mais novo continua reproduzível');
    assert.equal(after.stats().entries, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R-2 capacidade: só com pendentes, chaves novas recebem erro e as existentes continuam respondendo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file, { maxEntries: 2 });
    await ledger.begin('send\\0a\\0pendente-01', 'p1', { owner: 'a' });
    await ledger.begin('send\\0b\\0pendente-02', 'p2', { owner: 'b' });
    await assert.rejects(() => ledger.begin('send\\0c\\0nova-chave-1', 'n1', { owner: 'c' }), LedgerFullError);
    assert.equal((await ledger.begin('send\\0a\\0pendente-01', 'p1')).kind, 'pending', 'a chave existente não é afetada pelo limite');
    await ledger.resolve('send\\0a\\0pendente-01', 'not_sent', 'admin');
    assert.equal((await ledger.begin('send\\0c\\0nova-chave-1', 'n1', { owner: 'c' })).kind, 'started', 'resolver um pendente devolve espaço');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R-2 limite por usuário: um atendente com pendentes demais não bloqueia os outros', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file, { maxEntries: 100, maxPendingPerOwner: 2 });
    await ledger.begin('send\\0ana\\0pendente-01', 'p1', { owner: 'ana' });
    await ledger.begin('send\\0ana\\0pendente-02', 'p2', { owner: 'ana' });
    await assert.rejects(() => ledger.begin('send\\0ana\\0pendente-03', 'p3', { owner: 'ana' }), LedgerOwnerLimitError);
    assert.equal((await ledger.begin('send\\0bia\\0pendente-01', 'p1', { owner: 'bia' })).kind, 'started');
    await ledger.complete('send\\0ana\\0pendente-01', 'p1', { status: 200, body: { ok: true } });
    assert.equal((await ledger.begin('send\\0ana\\0pendente-03', 'p3', { owner: 'ana' })).kind, 'started', 'concluídos não contam no limite por usuário');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R-2 saídas do pendente: eco do WhatsApp, decisão "sent" e "not_sent", com lista para o admin', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file);
    await ledger.begin('send\\0ana\\0eco-000001', 'e', { owner: 'ana', messageId: '3EB0ECO' });
    await ledger.begin('send-media\\0ana\\0sent-00001', 's', { owner: 'ana', messageId: '3EB0SENT' });
    await ledger.attachMedia('send-media\\0ana\\0sent-00001', 's', 'midia-1');
    await ledger.begin('send\\0bia\\0naosaiu-01', 'n', { owner: 'bia' });
    const pending = ledger.listPending();
    assert.equal(pending.length, 3);
    assert.deepEqual(pending.map(item => decodeLedgerId(item.id)).sort(), ['send\\0ana\\0eco-000001', 'send\\0bia\\0naosaiu-01', 'send-media\\0ana\\0sent-00001'].sort());
    assert.deepEqual(ledger.listPending('bia').map(item => item.owner), ['bia']);
    assert.deepEqual(pending.find(item => item.messageId === '3EB0SENT').mediaIds, ['midia-1']);

    assert.ok(ledger.pendingByMessageId('3EB0ECO'));
    await ledger.confirmEcho('3EB0ECO');
    assert.equal(ledger.pendingByMessageId('3EB0ECO'), null);
    const echoed = await new DurableSendLedger(file).begin('send\\0ana\\0eco-000001', 'e');
    assert.equal(echoed.kind, 'completed', 'o eco conclui de forma durável');
    assert.equal(echoed.entry.result.body.id, '3EB0ECO');

    const sent = await ledger.resolve('send-media\\0ana\\0sent-00001', 'sent', 'ana');
    assert.deepEqual(sent.mediaIds, ['midia-1']);
    assert.equal((await ledger.begin('send-media\\0ana\\0sent-00001', 's')).kind, 'completed', '"sent": a mesma chave não reenvia');

    await ledger.resolve('send\\0bia\\0naosaiu-01', 'not_sent', 'admin');
    assert.equal((await ledger.begin('send\\0bia\\0naosaiu-01', 'n', { owner: 'bia' })).kind, 'started', '"not_sent": a mesma chave pode enviar de novo');
    assert.equal(await ledger.resolve('send\\0inexistente', 'sent', 'admin'), null);
    assert.equal(ledger.stats().pending, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('R-3 contrato de prazos: a chave do navegador vence antes do resultado no livro', () => {
  assert.ok(SEND_KEY_TTL_MS < SEND_LEDGER_COMPLETED_TTL_MS, 'o navegador não pode reaproveitar uma chave que o livro já esqueceu');
  assert.ok(SEND_LEDGER_COMPLETED_TTL_MS - SEND_KEY_TTL_MS >= 30 * 60_000, 'folga mínima de 30 min entre os prazos');
});

test('persistência de resultado grande não bloqueia o event loop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file);
    const key = 'send\\0user\\0large-result-123';
    await ledger.begin(key, 'fp');
    let timerFired = false;
    const completing = ledger.complete(key, 'fp', { status: 200, body: { payload: 'x'.repeat(3_600_000) } });
    setImmediate(() => { timerFired = true; });
    await completing;
    assert.equal(timerFired, true, 'outros callbacks devem executar enquanto o arquivo é persistido');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
