// Pedido do Pedro (14/12/2026): depois de finalizar, ninguém envia mensagem na conversa sem
// reabrir antes; o botão Reabrir deixa o atendimento com quem reabriu. E o caso geral: cliente
// de atendimento finalizado que escreve de novo (horas depois) volta para a Sala de Espera.
// Servidor real com o dublê do Baileys; números fictícios; nenhuma mensagem sai do processo.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { canReply, decideTransition, userActor } from '../src/domain/access-contract.ts';
import { serviceEventForTransition } from '../src/domain/service-timeline.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const PHONE_A = '5585999990171';
const PHONE_B = '5585999990172';
const PN = phone => phone + '@s.whatsapp.net';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
async function until(check, ms = 8000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

describe('finalizado não envia; reabrir (regras puras)', () => {
  const ADMIN = { kind: 'admin', id: 'owner' };
  const agent = userActor('u1', ['queue.view', 'queue.claim']);
  const closedOwn = { assignedTo: 'u1', status: 'closed' };

  test('ninguém responde em atendimento finalizado, nem o administrador', () => {
    assert.equal(canReply(ADMIN, closedOwn), false);
    assert.equal(canReply(agent, closedOwn), false);
    assert.equal(canReply(agent, { ...closedOwn, status: 'in_progress' }), true);
  });
  test('o responsável reabre o próprio para atender; o de outro, não', () => {
    assert.deepEqual(decideTransition(agent, closedOwn, 'in_progress'), { ok: true, kind: 'reopen' });
    assert.deepEqual(decideTransition(agent, { assignedTo: 'outro', status: 'closed' }, 'in_progress'), { ok: false, reason: 'not_allowed' });
    assert.deepEqual(decideTransition(agent, closedOwn, 'queue'), { ok: false, reason: 'not_allowed' }, 'devolver à fila segue exigindo conversations.reopen');
  });
  test('reabrir com alguém abre um novo ciclo (claimed) na linha do tempo', () => {
    assert.deepEqual(serviceEventForTransition({ previousStatus: 'closed', nextStatus: 'in_progress', previousAssignee: 'u1', nextAssignee: 'u1', actorId: 'u1', at: '2026-12-14T03:00:00.000Z' }),
      { type: 'claimed', at: '2026-12-14T03:00:00.000Z', actorId: 'u1', assignedTo: 'u1' });
  });
});

describe('servidor real: bloqueio de envio após finalizar e Reabrir', () => {
  let srv, workDir, control, headers, owner;
  const fake = {
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()),
    state: async () => json(await fetch(control + '/state', { headers }))
  };
  const call = (method, route, body, extra = {}) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', cookie: owner, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  const incoming = (phone, id, text, ts = Math.floor(Date.now() / 1000)) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN(phone), id, fromMe: false }, messageTimestamp: ts, message: { conversation: text } }] });
  const conv = async id => (await json(await call('GET', '/api/conversations'))).find(c => c.id === id);
  const assignmentOf = id => JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'conversation-assignments.json'), 'utf8'))[id];
  const sentCount = async () => (await fake.state()).sockets.reduce((sum, socket) => sum + socket.sent.length, 0);

  async function finalize(phone) {
    const id = PN(phone);
    const claimed = await call('POST', `/api/conversations/${encodeURIComponent(id)}/claim`);
    assert.equal(claimed.status, 200);
    const current = await conv(id);
    const closed = await call('POST', `/api/conversations/${encodeURIComponent(id)}/status`, { status: 'closed', expectedVersion: current.statusVersion, closeReason: 'outro' });
    assert.equal(closed.status, 200);
    return id;
  }

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-finalizado-'));
    fs.mkdirSync(path.join(workDir, 'baileys'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'baileys', 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP, FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim() } });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    const res = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_OWNER.email, password: TEST_OWNER.password }) });
    assert.equal(res.status, 200);
    owner = res.headers.get('set-cookie').split(';')[0];
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await until(async () => (await json(await call('GET', '/api/whatsapp/status'))).connected);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('finalizado: envio de texto recusado (409 conversation_closed) e nada sai para o WhatsApp', async () => {
    await incoming(PHONE_A, 'FIN-A1', 'Oi (fictício)');
    await until(async () => (await conv(PN(PHONE_A)))?.status === 'queue');
    const id = await finalize(PHONE_A);
    const before = await sentCount();
    const res = await call('POST', '/api/messages/send', { jid: id, text: 'Depois de finalizar (não pode sair)' }, { 'Idempotency-Key': 'fin-a-0001' });
    assert.equal(res.status, 409);
    const body = await json(res);
    assert.equal(body.code, 'conversation_closed');
    assert.match(body.error, /Reabra a conversa/);
    const media = await fetch(srv.base + `/api/messages/send-media?jid=${encodeURIComponent(id)}`, { method: 'POST', headers: { cookie: owner, 'content-type': 'text/plain', 'x-file-name': 'teste.txt', 'Idempotency-Key': 'fin-a-media' }, body: 'conteudo ficticio' });
    assert.equal(media.status, 409);
    assert.equal((await json(media)).code, 'conversation_closed');
    assert.equal(await sentCount(), before, 'nada foi entregue ao WhatsApp');
  });

  test('Reabrir (finalizado → em atendimento) fica com quem reabriu, abre novo ciclo e libera o envio', async () => {
    const id = PN(PHONE_A);
    const current = await conv(id);
    const reopened = await call('POST', `/api/conversations/${encodeURIComponent(id)}/status`, { status: 'in_progress', expectedVersion: current.statusVersion });
    assert.equal(reopened.status, 200);
    const after = await json(reopened);
    assert.equal(after.conversation.status, 'in_progress');
    assert.ok(after.conversation.assignedTo, 'fica com quem reabriu');
    const rec = assignmentOf(id);
    assert.deepEqual(rec.serviceEvents.map(e => e.type), ['queue_entered', 'claimed', 'closed', 'claimed']);
    assert.equal(rec.closeReason, undefined, 'motivo do encerramento anterior não fica no novo ciclo');
    const res = await call('POST', '/api/messages/send', { jid: id, text: 'Depois de reabrir (pode sair)' }, { 'Idempotency-Key': 'fin-a-0002' });
    assert.equal(res.status, 200);
  });

  test('caso geral: cliente de atendimento finalizado escreve de novo depois e volta para a Sala de Espera', async () => {
    await incoming(PHONE_B, 'FIN-B1', 'Primeiro contato (fictício)');
    await until(async () => (await conv(PN(PHONE_B)))?.status === 'queue');
    const id = await finalize(PHONE_B);
    await sleep(1100); // segundo seguinte ao encerramento, como num retorno horas depois
    await incoming(PHONE_B, 'FIN-B2', 'Voltei com outra dúvida (fictício)');
    const c = await until(async () => { const x = await conv(id); return x?.status === 'queue' ? x : null; });
    assert.equal(c.assignedTo, null);
    assert.ok(c.messages.some(m => m.text === 'Voltei com outra dúvida (fictício)'));
  });
});
