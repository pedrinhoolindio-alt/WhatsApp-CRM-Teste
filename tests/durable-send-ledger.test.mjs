// F1.7 — livro durável de envios: reinício não pode liberar uma chave ambígua.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DurableSendLedger } from '../src/crm/durable-send-ledger.ts';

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

test('falha de pré-condição libera intenção; registro corrompido impede inicialização', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-send-ledger-'));
  const file = path.join(dir, 'send-ledger.json');
  try {
    const ledger = new DurableSendLedger(file);
    const key = 'send\\0user\\0key-abcdefgh';
    await ledger.begin(key, 'fp');
    await ledger.release(key, 'fp');
    assert.equal((await new DurableSendLedger(file).begin(key, 'fp')).kind, 'started');
    fs.writeFileSync(file, '{ quebrado');
    assert.throws(() => new DurableSendLedger(file), /ilegível/);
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
    const ledger = new DurableSendLedger(file, 100, 3, () => now);
    for (let i = 0; i < 3; i++) {
      const key = 'send\\0user\\0completed-' + i;
      await ledger.begin(key, 'fp-' + i);
      await ledger.complete(key, 'fp-' + i, { status: 200, body: { ok: true } });
    }
    await assert.rejects(() => ledger.begin('send\\0user\\0fourth-123', 'fp-4'), /Limite do livro/);
    now += 101;
    assert.equal((await ledger.begin('send\\0user\\0fourth-123', 'fp-4')).kind, 'started');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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
