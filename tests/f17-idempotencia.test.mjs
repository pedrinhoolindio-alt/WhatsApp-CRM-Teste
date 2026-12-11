// F1.7 — idempotência: envio com Idempotency-Key e status de entrega que só avança.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { messageRoutes } from '../src/crm/routes/messages.ts';
import { createIdempotencyCache } from '../src/crm/idempotency.ts';
import { DurableSendLedger } from '../src/crm/durable-send-ledger.ts';
import { AuditUnavailableError } from '../src/ops/audit-log.ts';
import { handleMessageStatusUpdates, nextDeliveryStatus } from '../src/whatsapp/contact-sync.ts';
import { createSendKeys, fileSendSignature, textSendSignature } from '../src/crm/send-keys.ts';
import { resolveUncertainSend, isUncertainResponse } from '../src/crm/uncertain-send.ts';
import { SEND_KEY_TTL_MS, SEND_KEY_MAX_ENTRIES } from '../src/crm/send-ttl.ts';

const PHONE = '5585999990001';
const JID = PHONE + '@s.whatsapp.net';
const USERS = {
  admin: { id: 'admin', name: 'Admin', email: 'a@x.test', role: 'admin', active: true },
  outro: { id: 'outro', name: 'Outro', email: 'o@x.test', role: 'admin', active: true },
  atendente: { id: 'atendente', name: 'Atendente', email: 't@x.test', role: 'user', permissions: [], active: true }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeEnv({ now, maxEntries, waitMs, ledgerOptions } = {}) {
  const conversations = new Map([[JID, { id: JID, name: 'Um', phone: PHONE, lastMessage: '', time: '', unread: 0, messages: [] }]]);
  const mediaFiles = new Map();
  const sent = [];
  const control = { failNext: false, failAfterAccept: false, breakLedgerOnAccept: false, failResolveOnce: false, delayMs: 0 };
  const socket = {
    sendMessage: async (jid, payload) => {
      if (control.delayMs) await sleep(control.delayMs);
      if (control.failNext) { control.failNext = false; throw new Error('falhou'); }
      sent.push({ jid, payload });
      if (control.breakLedgerOnAccept) { control.breakLedgerOnAccept = false; fs.rmSync(path.join(dir, 'send-ledger.json'), { force: true }); fs.mkdirSync(path.join(dir, 'send-ledger.json')); }
      if (control.failAfterAccept) { control.failAfterAccept = false; throw new Error('resposta perdida após aceitação'); }
      return { key: { id: 'MSG' + sent.length } };
    }
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-idem-'));
  const durableSendLedger = new DurableSendLedger(path.join(dir, 'send-ledger.json'), ledgerOptions ?? {});
  const deps = {
    whatsapp: { socket: () => socket, connected: () => true },
    conversations, mediaFiles, mediaDir: dir,
    persistMediaIndex: () => {},
    resolveRecipientJidFromPhone: async phone => { if (control.failResolveOnce) { control.failResolveOnce = false; throw new Error('falha simulada ao resolver destinatário'); } return phone + '@s.whatsapp.net'; },
    replyAccess: () => 'ok',
    durableSendLedger,
    idempotency: createIdempotencyCache({ ...(now ? { now } : {}), ...(maxEntries ? { maxEntries } : {}), ...(waitMs ? { waitMs } : {}) })
  };
  return { deps, sent, control, mediaFiles, dir };
}

async function listen(env) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.crmUser = USERS[req.headers['x-user']] || USERS.admin; next(); });
  app.use(messageRoutes(env.deps));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}

const sendText = (base, text, { key, user = 'admin', signal } = {}) => fetch(base + '/api/messages/send', {
  method: 'POST', signal,
  headers: { 'content-type': 'application/json', 'x-user': user, ...(key ? { 'idempotency-key': key } : {}) },
  body: JSON.stringify({ jid: JID, to: PHONE, text })
});
const sendFile = (base, buffer, key) => fetch(base + '/api/messages/send-media?' + new URLSearchParams({ jid: JID, to: PHONE }), {
  method: 'POST',
  headers: { 'content-type': 'image/png', 'x-file-name': 'foto.png', 'x-caption': '', ...(key ? { 'idempotency-key': key } : {}) },
  body: buffer
});

describe('F1.7 — envio idempotente', () => {
  let env, srv;
  before(async () => { env = makeEnv(); srv = await listen(env); });
  after(async () => { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); });

  test('mesma chave e mesmo conteúdo: envia uma vez e repete a mesma resposta', async () => {
    const before = env.sent.length;
    const first = await sendText(srv.base, 'oi', { key: 'chave-texto-0001' });
    const again = await sendText(srv.base, 'oi', { key: 'chave-texto-0001' });
    assert.equal(first.status, 200);
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('idempotent-replayed'), 'true');
    assert.deepEqual(await again.json(), await first.json());
    assert.equal(env.sent.length - before, 1);
  });

  test('pedidos simultâneos com a mesma chave: um envio, mesma resposta para os dois', async () => {
    const before = env.sent.length;
    env.control.delayMs = 150;
    try {
      const [a, b] = await Promise.all([sendText(srv.base, 'junto', { key: 'chave-junto-0001' }), sendText(srv.base, 'junto', { key: 'chave-junto-0001' })]);
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.equal((await a.json()).id, (await b.json()).id);
      assert.equal(env.sent.length - before, 1);
    } finally { env.control.delayMs = 0; }
  });

  test('resposta perdida (navegador desistiu): a nova tentativa recebe o resultado, sem reenviar', async () => {
    const before = env.sent.length;
    env.control.delayMs = 200;
    try {
      const abort = new AbortController();
      const lost = sendText(srv.base, 'perdida', { key: 'chave-perdida-01', signal: abort.signal }).catch(error => error);
      await sleep(50);
      abort.abort();
      assert.equal((await lost).name, 'AbortError');
      const retry = await sendText(srv.base, 'perdida', { key: 'chave-perdida-01' });
      assert.equal(retry.status, 200);
      assert.equal(env.sent.length - before, 1);
    } finally { env.control.delayMs = 0; }
  });

  test('falha durante chamada ambígua mantém a chave bloqueada e não repete o envio', async () => {
    const before = env.sent.length;
    env.control.failNext = true;
    assert.equal((await sendText(srv.base, 'falha', { key: 'chave-falha-0001' })).status, 502);
    const retry = await sendText(srv.base, 'falha', { key: 'chave-falha-0001' });
    assert.equal(retry.status, 409);
    assert.equal(env.sent.length - before, 0);
  });

  test('resultado enviado mas falha ao persistir complete fica ambíguo e não duplica', async () => {
    const before = env.sent.length;
    env.control.breakLedgerOnAccept = true;
    const first = await sendText(srv.base, 'persistencia falha', { key: 'chave-complete-falha-01' });
    assert.equal(first.status, 502);
    assert.equal(env.sent.length - before, 1);
    const retry = await sendText(srv.base, 'persistencia falha', { key: 'chave-complete-falha-01' });
    assert.equal(retry.status, 409);
    assert.equal(env.sent.length - before, 1);
    // Remove o diretório artificial usado para simular falha de rename; o estado pendente
    // continua na memória do ledger e será gravado na próxima mutação válida.
    fs.rmSync(path.join(env.dir, 'send-ledger.json'), { recursive: true, force: true });
  });

  test('falha de resolução antes do envio libera a chave para nova tentativa', async () => {
    const before = env.sent.length;
    env.control.failResolveOnce = true;
    const first = await sendText(srv.base, 'resolucao', { key: 'chave-resolve-falha-01' });
    assert.equal(first.status, 502, 'falha interna antes de chamar o WhatsApp');
    const retry = await sendText(srv.base, 'resolucao', { key: 'chave-resolve-falha-01' });
    assert.equal(retry.status, 200);
    assert.equal(env.sent.length - before, 1);
  });

  test('falha após aceitação preserva mídia e bloqueia reenvio duplicado', async () => {
    const before = env.sent.length;
    const files = env.mediaFiles.size;
    env.control.failAfterAccept = true;
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const first = await sendFile(srv.base, png, 'chave-midia-incerta-01');
    assert.equal(first.status, 502);
    assert.equal(env.sent.length - before, 1);
    assert.equal(env.mediaFiles.size - files, 1, 'anexo potencialmente enviado deve permanecer disponível');
    const retry = await sendFile(srv.base, png, 'chave-midia-incerta-01');
    assert.equal(retry.status, 409);
    assert.equal(env.sent.length - before, 1, 'retry não pode disparar segundo envio');
  });

  test('mesma chave com outro conteúdo: 422; chave inválida: 400; outro usuário: chave própria', async () => {
    const before = env.sent.length;
    assert.equal((await sendText(srv.base, 'um', { key: 'chave-conflito-1' })).status, 200);
    assert.equal((await sendText(srv.base, 'dois', { key: 'chave-conflito-1' })).status, 422);
    assert.equal((await sendText(srv.base, 'um', { key: 'curta' })).status, 400);
    assert.equal((await sendText(srv.base, 'um', { key: 'chave conflito 1' })).status, 400);
    assert.equal((await sendText(srv.base, 'um', { key: 'chave-conflito-1', user: 'outro' })).status, 200);
    assert.equal(env.sent.length - before, 2);
  });

  test('sem a chave, o comportamento é o de antes (cada pedido envia)', async () => {
    const before = env.sent.length;
    await sendText(srv.base, 'sem chave');
    await sendText(srv.base, 'sem chave');
    assert.equal(env.sent.length - before, 2);
  });

  test('arquivo: mesma chave envia e guarda o arquivo uma vez só', async () => {
    const before = env.sent.length;
    const files = env.mediaFiles.size;
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const first = await sendFile(srv.base, png, 'chave-arquivo-01');
    const again = await sendFile(srv.base, png, 'chave-arquivo-01');
    assert.equal(first.status, 200);
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), await first.json());
    assert.equal(env.sent.length - before, 1);
    assert.equal(env.mediaFiles.size - files, 1);
    assert.equal((await sendFile(srv.base, Buffer.from('outro'), 'chave-arquivo-01')).status, 422);
  });
});


test('auditoria indisponível libera a chave nas rotas de texto e mídia', async () => {
  const env = makeEnv();
  // As rotas capturam `audit` na construção: a auditoria precisa existir antes do listen.
  // Este adaptador alterna entre "fora do ar" (intent lança) e "no ar" (grava e segue).
  const auditState = { down: true, intents: 0 };
  env.deps.audit = {
    intent() { if (auditState.down) throw new AuditUnavailableError(); auditState.intents += 1; return 'req-' + auditState.intents; },
    outcome() {},
    denied() {}
  };
  const srv = await listen(env);
  const before = env.sent.length;
  try {
    const textKey = 'chave-auditoria-txt';
    const textFirst = await sendText(srv.base, 'auditoria texto', { key: textKey });
    assert.equal(textFirst.status, 503);
    assert.equal(env.sent.length, before, 'texto não pode sair sem auditoria');
    auditState.down = false;
    const textRetry = await sendText(srv.base, 'auditoria texto', { key: textKey });
    assert.equal(textRetry.status, 200, 'a chave foi liberada: a nova tentativa não recebe 409');
    assert.equal(env.sent.length, before + 1, 'a chave liberada permite uma única tentativa');

    auditState.down = true;
    const mediaKey = 'chave-auditoria-mid';
    const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
    const mediaFirst = await sendFile(srv.base, png, mediaKey);
    assert.equal(mediaFirst.status, 503);
    assert.equal(env.sent.length, before + 1, 'mídia também não pode sair sem auditoria');
    auditState.down = false;
    const mediaRetry = await sendFile(srv.base, png, mediaKey);
    assert.equal(mediaRetry.status, 200, 'a chave da mídia foi liberada: sem 409');
    assert.equal(env.sent.length, before + 2, 'a mídia com a mesma chave envia uma única vez');

    // Disco: nenhuma das duas chaves ficou pendente no livro durável.
    const ledger = fs.readFileSync(path.join(env.dir, 'send-ledger.json'), 'utf8');
    assert.equal(/"pending"/.test(ledger), false, 'nenhuma chave pendente no livro');
  } finally {
    await srv.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test('F1.7 — resultado durável continua protegido após expirar o cache em memória', async () => {
  let clock = Date.now();
  const env = makeEnv({ now: () => clock });
  const srv = await listen(env);
  try {
    await sendText(srv.base, 'oi', { key: 'chave-expira-001' });
    clock += 9 * 60_000;
    await sendText(srv.base, 'oi', { key: 'chave-expira-001' });
    assert.equal(env.sent.length, 1);
    clock += 2 * 60_000;
    const replay = await sendText(srv.base, 'oi', { key: 'chave-expira-001' });
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get('idempotent-replayed'), 'true');
    assert.equal(env.sent.length, 1);
  } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
});

describe('F1.7 — status de entrega só avança', () => {
  test('regra', () => {
    assert.equal(nextDeliveryStatus(undefined, 'sent'), true);
    assert.equal(nextDeliveryStatus('sent', 'sent'), false);
    assert.equal(nextDeliveryStatus('read', 'delivered'), false);
    assert.equal(nextDeliveryStatus('delivered', 'read'), true);
    assert.equal(nextDeliveryStatus('delivered', 'failed'), true);
    assert.equal(nextDeliveryStatus('read', 'failed'), false);
    assert.equal(nextDeliveryStatus('failed', 'sent'), false);
    assert.equal(nextDeliveryStatus('failed', 'delivered'), true);
  });

  test('recibos repetidos ou fora de ordem não voltam o status nem são reenviados à tela; o status fica na mensagem', () => {
    const message = { id: 'M1', fromMe: true, text: 'oi', time: '' };
    const conversations = new Map([[JID, { id: JID, name: 'Um', phone: PHONE, lastMessage: '', time: '', unread: 0, messages: [message] }]]);
    const events = [];
    const deps = { conversations, emitConversationEvent: (event, payload, chatId) => events.push({ event, payload, chatId }) };
    const upd = status => ({ key: { id: 'M1' }, update: { status } });
    handleMessageStatusUpdates([upd(2), upd(3), upd(3), upd(2), upd(4), upd(3), upd(4), upd(99)], deps);
    handleMessageStatusUpdates([{ key: { id: 'M1' }, update: { status: 0, messageStubParameters: [463] } }], deps);
    assert.deepEqual(events.map(e => e.payload.statusName), ['sent', 'delivered', 'read']);
    assert.equal(message.deliveryStatus, 'read');
    assert.equal(message.deliveryErrorCode, undefined);
  });

  test('falha guarda o código; entrega posterior prevalece e limpa o código', () => {
    const message = { id: 'M2', fromMe: true, text: 'oi', time: '' };
    const conversations = new Map([[JID, { id: JID, name: 'Um', phone: PHONE, lastMessage: '', time: '', unread: 0, messages: [message] }]]);
    const events = [];
    const deps = { conversations, emitConversationEvent: (event, payload) => events.push(payload) };
    handleMessageStatusUpdates([{ key: { id: 'M2' }, update: { status: 2 } }, { key: { id: 'M2' }, update: { status: 0, messageStubParameters: [463] } }], deps);
    assert.equal(message.deliveryStatus, 'failed');
    assert.equal(message.deliveryErrorCode, '463');
    handleMessageStatusUpdates([{ key: { id: 'M2' }, update: { status: 2 } }, { key: { id: 'M2' }, update: { status: 3 } }], deps);
    assert.equal(message.deliveryStatus, 'delivered');
    assert.equal(message.deliveryErrorCode, undefined);
    assert.deepEqual(events.map(e => [e.statusName, e.errorCode]), [['sent', null], ['failed', '463'], ['delivered', null]]);
  });
});

test('F1.7 — limite também para envios em andamento: chave nova recebe 503 em vez de crescer o cache', async () => {
  const env = makeEnv({ maxEntries: 2 });
  const srv = await listen(env);
  env.control.delayMs = 300;
  try {
    const results = await Promise.all(['chave-cheia-0001', 'chave-cheia-0002', 'chave-cheia-0003'].map((key, i) => sendText(srv.base, 'm' + i, { key })));
    const statuses = results.map(r => r.status).sort();
    assert.deepEqual(statuses, [200, 200, 503]);
    assert.equal(results.find(r => r.status === 503).headers.get('retry-after'), '5');
    assert.equal(env.deps.idempotency.entries.size, 2);
    assert.equal(env.sent.length, 2);
    // Concluídos os envios, há espaço de novo (os concluídos mais antigos dão lugar).
    env.control.delayMs = 0;
    assert.equal((await sendText(srv.base, 'depois', { key: 'chave-cheia-0004' })).status, 200);
    assert.ok(env.deps.idempotency.entries.size <= 2);
  } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
});

describe('F1.7 — chaves de envio no navegador', () => {
  const fakeStorage = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) }; };
  let counter = 0;
  const newKey = () => 'chave-' + (++counter);

  test('sobrevive a recarregar a página e vale até a confirmação', () => {
    const storage = fakeStorage();
    const a = textSendSignature('conversa-1', 'oi');
    const key = createSendKeys({ storage, newKey }).keyFor(a);
    // "Recarregar": nova instância sobre o mesmo armazenamento da aba.
    const reloaded = createSendKeys({ storage, newKey });
    assert.equal(reloaded.keyFor(a), key);
    reloaded.confirm(a);
    assert.notEqual(createSendKeys({ storage, newKey }).keyFor(a), key, 'depois de confirmado, mesmo conteúdo é envio novo');
  });

  test('envios intercalados têm chaves independentes', () => {
    const keys = createSendKeys({ storage: fakeStorage(), newKey });
    const a = textSendSignature('conversa-1', 'primeira');
    const b = textSendSignature('conversa-1', 'segunda');
    const c = textSendSignature('conversa-2', 'primeira');
    const ka = keys.keyFor(a);
    const kb = keys.keyFor(b);
    const kc = keys.keyFor(c);
    assert.equal(new Set([ka, kb, kc]).size, 3);
    keys.confirm(b);
    assert.equal(keys.keyFor(a), ka, 'tentar de novo a primeira depois de enviar outra reaproveita a chave');
    assert.equal(keys.keyFor(c), kc);
  });

  test('R-3: chave comum vence antes do livro; chave incerta só sai pela conferência', () => {
    let clock = 1_000_000;
    const keys = createSendKeys({ storage: fakeStorage(), newKey, now: () => clock });
    const a = textSendSignature('conversa-1', 'oi');
    const b = textSendSignature('conversa-1', 'tchau');
    const keyA = keys.keyFor(a);
    const keyB = keys.keyFor(b);
    keys.markUncertain(b);
    clock += SEND_KEY_TTL_MS - 1;
    assert.equal(keys.keyFor(a), keyA, 'dentro do prazo a nova tentativa reaproveita a chave');
    clock += 2;
    assert.notEqual(keys.keyFor(a), keyA, 'vencido o prazo do navegador (antes do livro), a chave não é reaproveitada');
    clock += 365 * 24 * 60 * 60_000;
    assert.equal(keys.keyFor(b), keyB, 'a chave incerta nunca expira sozinha');
    assert.equal(keys.isUncertain(b), true);
    keys.confirm(b);
    assert.notEqual(keys.keyFor(b), keyB, 'depois da conferência "já foi", o mesmo texto é um envio novo');
  });

  test('R-4: teto de chaves por aba descarta as comuns mais antigas e nunca as incertas', () => {
    let clock = 1;
    const keys = createSendKeys({ storage: fakeStorage(), newKey, now: () => clock++, maxEntries: 3 });
    const uncertain = textSendSignature('c', 'incerta');
    const kept = keys.keyFor(uncertain);
    keys.markUncertain(uncertain);
    const first = textSendSignature('c', 'm-0');
    const firstKey = keys.keyFor(first);
    for (let i = 1; i <= 4; i++) keys.keyFor(textSendSignature('c', 'm-' + i));
    assert.equal(keys.size(), 4, '3 comuns + 1 incerta');
    assert.equal(keys.keyFor(uncertain), kept);
    assert.notEqual(keys.keyFor(first), firstKey, 'a comum mais antiga saiu pelo teto');
    assert.ok(SEND_KEY_MAX_ENTRIES >= 100);
  });

  test('arquivo é identificado pelo conteúdo, não pelo nome ou tamanho', async () => {
    const one = new TextEncoder().encode('conteudo-A').buffer;
    const other = new TextEncoder().encode('conteudo-B').buffer;
    const same = new TextEncoder().encode('conteudo-A').buffer;
    const sigOne = await fileSendSignature('conversa-1', '', one);
    assert.notEqual(sigOne, await fileSendSignature('conversa-1', '', other), 'mesmo tamanho, bytes diferentes');
    assert.equal(sigOne, await fileSendSignature('conversa-1', '', same));
    assert.notEqual(sigOne, await fileSendSignature('conversa-1', 'legenda', one));
  });

  test('sem armazenamento (bloqueado), envio é recusado com segurança', () => {
    const keys = createSendKeys({ storage: null, newKey });
    const a = textSendSignature('conversa-1', 'oi');
    assert.throws(() => keys.keyFor(a), /armazenamento seguro/i);
  });
});

test('F1.7 — envio em andamento além do prazo continua reservado: a mesma chave nunca inicia um segundo envio', async () => {
  let clock = Date.now();
  const env = makeEnv({ now: () => clock, waitMs: 100 });
  const srv = await listen(env);
  env.control.delayMs = 600;
  try {
    const first = sendText(srv.base, 'lento', { key: 'chave-lenta-0001' });
    await sleep(50);
    clock += 11 * 60_000; // relógio passa do prazo de 10 minutos com o envio ainda pendente
    const second = await sendText(srv.base, 'lento', { key: 'chave-lenta-0001' });
    assert.equal(second.status, 409, 'espera um pouco e responde que o anterior ainda não terminou');
    assert.match((await second.json()).error, /ainda não terminou/);
    assert.equal(env.sent.length, 0, 'nenhum envio extra');
    assert.equal((await first).status, 200);
    const third = await sendText(srv.base, 'lento', { key: 'chave-lenta-0001' });
    assert.equal(third.status, 200);
    assert.equal(third.headers.get('idempotent-replayed'), 'true');
    assert.equal(env.sent.length, 1);
  } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
});

test('F1.7 — armazenamento da aba indisponível bloqueia envio para não perder a chave', () => {
  let n = 0;
  const newKey = () => 'k' + (++n);
  const failingGet = { getItem: () => { throw new Error('bloqueado'); }, setItem: () => {} };
  const failingSet = { getItem: () => null, setItem: () => { throw new Error('cota cheia'); } };
  for (const storage of [null, failingGet, failingSet]) {
    const keys = createSendKeys({ storage, newKey });
    const a = textSendSignature('conversa-1', 'oi');
    assert.throws(() => keys.keyFor(a), /armazenamento|salvar a chave/i);
  }
});

// R-4 (parecer v3): conferência do resultado incerto, ponta a ponta (rota + livro + cliente).
describe('PR #141 (R-4) — conferência do envio incerto', () => {
  const fakeStorage = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) }; };
  const clientFetch = base => (input, init) => fetch(base + input, { ...init, headers: { ...(init.headers || {}), 'x-user': 'admin' } });

  test('"já foi enviada": nada é reenviado e o mesmo texto pode ser mandado de novo depois', async () => {
    const env = makeEnv();
    const srv = await listen(env);
    const keys = createSendKeys({ storage: fakeStorage() });
    try {
      const signature = textSendSignature(JID, 'Bom dia!');
      const key = keys.keyFor(signature);
      env.control.failAfterAccept = true;
      const first = await sendText(srv.base, 'Bom dia!', { key });
      const firstBody = await first.json();
      assert.equal(first.status, 502);
      assert.equal(isUncertainResponse(first.status, firstBody), true, 'falha depois de chamar o WhatsApp é incerta');
      keys.markUncertain(signature);
      const again = await sendText(srv.base, 'Bom dia!', { key: keys.keyFor(signature) });
      assert.equal(again.status, 409);
      assert.equal(isUncertainResponse(again.status, await again.json()), true);
      assert.equal(env.sent.length, 1, 'o CRM não reenviou sozinho');

      const resend = await resolveUncertainSend(clientFetch(srv.base), keys, { scope: 'send', key, signature }, 'sent');
      assert.equal(resend, false);
      assert.equal(keys.isUncertain(signature), false);
      const replay = await sendText(srv.base, 'Bom dia!', { key });
      assert.equal(replay.status, 200, 'a chave conferida reproduz o resultado');
      assert.equal(env.sent.length, 1, 'sem reenviar');

      const legit = await sendText(srv.base, 'Bom dia!', { key: keys.keyFor(signature) });
      assert.equal(legit.status, 200);
      assert.equal(env.sent.length, 2, 'o mesmo texto, depois da conferência, é um envio novo e legítimo');
    } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('"não foi, enviar de novo": a mesma chave envia exatamente uma vez', async () => {
    const env = makeEnv();
    const srv = await listen(env);
    const keys = createSendKeys({ storage: fakeStorage() });
    try {
      const signature = textSendSignature(JID, 'Segue o boleto');
      const key = keys.keyFor(signature);
      env.control.failNext = true; // a chamada ao WhatsApp lança: incerto para o CRM
      const first = await sendText(srv.base, 'Segue o boleto', { key });
      assert.equal(first.status, 502);
      keys.markUncertain(signature);
      assert.equal(env.sent.length, 0);
      const resend = await resolveUncertainSend(clientFetch(srv.base), keys, { scope: 'send', key, signature }, 'not_sent');
      assert.equal(resend, true);
      assert.equal(keys.keyFor(signature), key, 'a nova tentativa usa a mesma chave');
      const retry = await sendText(srv.base, 'Segue o boleto', { key });
      assert.equal(retry.status, 200);
      const replay = await sendText(srv.base, 'Segue o boleto', { key });
      assert.equal(replay.status, 200);
      assert.equal(env.sent.length, 1, 'exatamente um envio');
    } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('um atendente não resolve a chave de outro', async () => {
    const env = makeEnv();
    const srv = await listen(env);
    try {
      env.control.failNext = true;
      await sendText(srv.base, 'da ana', { key: 'chave-da-ana-01' });
      const other = await fetch(srv.base + '/api/messages/send-intents/resolve', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'outro' }, body: JSON.stringify({ scope: 'send', key: 'chave-da-ana-01', decision: 'not_sent' }) });
      assert.equal(other.status, 404, 'a chave do outro usuário não existe para ele');
      assert.equal((await sendText(srv.base, 'da ana', { key: 'chave-da-ana-01' })).status, 409, 'continua pendente');
    } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('R-2: pendentes demais bloqueiam só o próprio atendente (429), não os outros', async () => {
    const env = makeEnv({ ledgerOptions: { maxPendingPerOwner: 1 } });
    const srv = await listen(env);
    try {
      env.control.failNext = true;
      assert.equal((await sendText(srv.base, 'primeira', { key: 'chave-limite-01' })).status, 502);
      const blocked = await sendText(srv.base, 'segunda', { key: 'chave-limite-02' });
      assert.equal(blocked.status, 429);
      assert.equal((await blocked.json()).code, 'send_uncertain_limit');
      assert.equal((await sendText(srv.base, 'de outro', { key: 'chave-limite-03', user: 'outro' })).status, 200, 'outro atendente continua enviando');
      assert.equal(env.sent.length, 1);
    } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('R-5: anexo de envio incerto só é removido com "não foi enviado"; "já foi" preserva', async () => {
    const env = makeEnv();
    const srv = await listen(env);
    const resolve = (key, decision) => fetch(srv.base + '/api/messages/send-intents/resolve', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'admin' }, body: JSON.stringify({ scope: 'send-media', key, decision }) });
    const filesInDir = () => fs.readdirSync(env.dir).filter(name => name !== 'send-ledger.json' && !name.endsWith('.tmp'));
    try {
      env.control.failAfterAccept = true;
      const png = Buffer.from('89504e470d0a1a0a0001', 'hex');
      assert.equal((await sendFile(srv.base, png, 'chave-midia-nao')).status, 502);
      assert.equal(filesInDir().length, 1, 'anexo preservado após resultado incerto');
      assert.equal(env.mediaFiles.size, 1);
      assert.equal(env.deps.durableSendLedger.listPending()[0].mediaIds.length, 1, 'anexo ligado à intenção no livro');
      const notSent = await resolve('chave-midia-nao', 'not_sent');
      assert.equal(notSent.status, 200);
      assert.equal((await notSent.json()).mediaRemoved, 1);
      assert.equal(filesInDir().length, 0, '"não foi enviado": o anexo órfão sai do disco');
      assert.equal(env.mediaFiles.size, 0, 'e do índice');

      env.control.failAfterAccept = true;
      const other = Buffer.from('89504e470d0a1a0a0002', 'hex');
      assert.equal((await sendFile(srv.base, other, 'chave-midia-sim')).status, 502);
      const sent = await resolve('chave-midia-sim', 'sent');
      assert.equal((await sent.json()).mediaRemoved, 0);
      assert.equal(filesInDir().length, 1, '"já foi": o anexo enviado nunca é apagado');
      assert.equal(env.mediaFiles.size, 1);
    } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('admin lista e resolve pendentes; atendente comum recebe 403', async () => {
    const env = makeEnv();
    const srv = await listen(env);
    try {
      env.control.failNext = true;
      await sendText(srv.base, 'para o admin', { key: 'chave-admin-001', user: 'outro' });
      assert.equal((await fetch(srv.base + '/api/admin/send-intents', { headers: { 'x-user': 'atendente' } })).status, 403);
      const list = await fetch(srv.base + '/api/admin/send-intents', { headers: { 'x-user': 'admin' } });
      const body = await list.json();
      assert.equal(body.stats.pending, 1);
      assert.equal(body.pending[0].owner, 'outro');
      assert.equal(JSON.stringify(body).includes('para o admin'), false, 'sem conteúdo da mensagem');
      const resolved = await fetch(srv.base + '/api/admin/send-intents/' + body.pending[0].id + '/resolve', { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'admin' }, body: JSON.stringify({ decision: 'not_sent' }) });
      assert.equal(resolved.status, 200);
      assert.equal((await sendText(srv.base, 'para o admin', { key: 'chave-admin-001', user: 'outro' })).status, 200);
    } finally { await srv.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });
});
