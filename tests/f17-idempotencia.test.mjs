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

const PHONE = '5585999990001';
const JID = PHONE + '@s.whatsapp.net';
const USERS = {
  admin: { id: 'admin', name: 'Admin', email: 'a@x.test', role: 'admin', active: true },
  outro: { id: 'outro', name: 'Outro', email: 'o@x.test', role: 'admin', active: true }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeEnv({ now, maxEntries, waitMs } = {}) {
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
  const durableSendLedger = new DurableSendLedger(path.join(dir, 'send-ledger.json'));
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

  test('a chave pendente não expira enquanto o envio não for confirmado', () => {
    let clock = 1_000_000;
    const keys = createSendKeys({ storage: fakeStorage(), newKey, now: () => clock });
    const a = textSendSignature('conversa-1', 'oi');
    const key = keys.keyFor(a);
    clock += 365 * 24 * 60 * 60_000;
    assert.equal(keys.keyFor(a), key, 'mesmo após longo período, a tentativa reutiliza a chave original');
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
