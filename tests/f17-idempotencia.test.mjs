// F1.7 — idempotência: envio com Idempotency-Key e status de entrega que só avança.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { messageRoutes } from '../src/crm/routes/messages.ts';
import { createIdempotencyCache } from '../src/crm/idempotency.ts';
import { handleMessageStatusUpdates, nextDeliveryStatus } from '../src/whatsapp/contact-sync.ts';

const PHONE = '5585999990001';
const JID = PHONE + '@s.whatsapp.net';
const USERS = {
  admin: { id: 'admin', name: 'Admin', email: 'a@x.test', role: 'admin', active: true },
  outro: { id: 'outro', name: 'Outro', email: 'o@x.test', role: 'admin', active: true }
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeEnv({ now } = {}) {
  const conversations = new Map([[JID, { id: JID, name: 'Um', phone: PHONE, lastMessage: '', time: '', unread: 0, messages: [] }]]);
  const mediaFiles = new Map();
  const sent = [];
  const control = { failNext: false, delayMs: 0 };
  const socket = {
    sendMessage: async (jid, payload) => {
      if (control.delayMs) await sleep(control.delayMs);
      if (control.failNext) { control.failNext = false; throw new Error('falhou'); }
      sent.push({ jid, payload });
      return { key: { id: 'MSG' + sent.length } };
    }
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-idem-'));
  const deps = {
    whatsapp: { socket: () => socket, connected: () => true },
    conversations, mediaFiles, mediaDir: dir,
    persistMediaIndex: () => {},
    resolveRecipientJidFromPhone: async phone => phone + '@s.whatsapp.net',
    canViewConversation: () => true,
    idempotency: createIdempotencyCache(now ? { now } : {})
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

  test('falha não fica guardada: a nova tentativa com a mesma chave envia de fato', async () => {
    const before = env.sent.length;
    env.control.failNext = true;
    assert.equal((await sendText(srv.base, 'falha', { key: 'chave-falha-0001' })).status, 502);
    const retry = await sendText(srv.base, 'falha', { key: 'chave-falha-0001' });
    assert.equal(retry.status, 200);
    assert.equal(retry.headers.get('idempotent-replayed'), null);
    assert.equal(env.sent.length - before, 1);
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

test('F1.7 — a chave expira depois de 10 minutos', async () => {
  let clock = Date.now();
  const env = makeEnv({ now: () => clock });
  const srv = await listen(env);
  try {
    await sendText(srv.base, 'oi', { key: 'chave-expira-001' });
    clock += 9 * 60_000;
    await sendText(srv.base, 'oi', { key: 'chave-expira-001' });
    assert.equal(env.sent.length, 1);
    clock += 2 * 60_000;
    await sendText(srv.base, 'oi', { key: 'chave-expira-001' });
    assert.equal(env.sent.length, 2);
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
