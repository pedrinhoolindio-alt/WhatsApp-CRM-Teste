// Correções das 2 falhas achadas no QA do PR 152 (13/12/2026), com o servidor real e o dublê
// do Baileys: (1) mensagem recebida não pode sumir numa queda logo depois de chegar;
// (2) cliente que escreve no mesmo segundo do encerramento volta para a Sala de Espera.
// Números fictícios, pastas temporárias, nenhuma mensagem sai do processo.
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
import { needsReopen, reopenClosedAssignment } from '../src/domain/service-timeline.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const PHONE_A = '5585999990161';
const PHONE_B = '5585999990162';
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

describe('reabertura no mesmo segundo do encerramento (regra pura)', () => {
  const closed = { assignedTo: 'u', assignedName: 'U', assignedAt: '2026-12-13T13:00:00.000Z', status: 'closed', statusVersion: 3, statusChangedAt: '2026-12-13T13:24:09.437Z',
    serviceEvents: [{ type: 'queue_entered', at: '2026-12-13T13:20:00.000Z', actorId: null, assignedTo: null }, { type: 'closed', at: '2026-12-13T13:24:09.437Z', actorId: 'u', assignedTo: 'u' }] };

  test('mesmo segundo (horário do WhatsApp sem milissegundos) reabre', () => {
    assert.equal(needsReopen(closed, '2026-12-13T13:24:09.000Z'), true);
  });
  test('segundo anterior ao encerramento não reabre; seguinte reabre', () => {
    assert.equal(needsReopen(closed, '2026-12-13T13:24:08.999Z'), false);
    assert.equal(needsReopen(closed, '2026-12-13T13:24:10.000Z'), true);
  });
  test('não encerrado, horário inválido ou encerramento sem horário: mesmo comportamento de antes', () => {
    assert.equal(needsReopen({ ...closed, status: 'in_progress' }, '2026-12-13T13:30:00.000Z'), false);
    assert.equal(needsReopen(closed, 'x'), false);
    assert.equal(needsReopen({ ...closed, statusChangedAt: undefined }, '2026-12-13T13:30:00.000Z'), true);
    assert.equal(needsReopen(undefined, '2026-12-13T13:30:00.000Z'), false);
  });
  test('novo ciclo nunca começa antes do encerramento (linha do tempo em ordem)', () => {
    const reopened = reopenClosedAssignment(closed, '2026-12-13T13:24:09.000Z');
    assert.equal(reopened.status, 'queue');
    assert.equal(reopened.statusChangedAt, '2026-12-13T13:24:09.437Z');
    assert.deepEqual(reopened.serviceEvents.at(-1), { type: 'queue_entered', at: '2026-12-13T13:24:09.437Z', actorId: null, assignedTo: null });
    const later = reopenClosedAssignment(closed, '2026-12-13T13:30:00.000Z');
    assert.equal(later.serviceEvents.at(-1).at, '2026-12-13T13:30:00.000Z');
  });
});

describe('servidor real: queda logo após mensagem e reabertura no mesmo segundo', () => {
  let srv, workDir, control, headers, owner;
  const fake = {
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()),
    state: async () => json(await fetch(control + '/state', { headers }))
  };
  const call = (method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', cookie: owner }, body: body === undefined ? undefined : JSON.stringify(body) });
  const incoming = (phone, id, text, ts = Math.floor(Date.now() / 1000)) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN(phone), id, fromMe: false }, messageTimestamp: ts, message: { conversation: text } }] });
  const conv = async id => (await json(await call('GET', '/api/conversations'))).find(c => c.id === id);
  const assignmentOf = id => JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'conversation-assignments.json'), 'utf8'))[id];

  async function boot() {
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
  }
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-fila-reabertura-'));
    fs.mkdirSync(path.join(workDir, 'baileys'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'baileys', 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    await boot();
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('mensagem que a tela já mostra sobrevive a uma queda imediata (kill -9)', async () => {
    await incoming(PHONE_A, 'QDA-1', 'Primeira (fictícia)');
    await until(async () => (await conv(PN(PHONE_A)))?.messages.length === 1);
    await sleep(3500); // primeira gravação pelo intervalo já passou
    await incoming(PHONE_A, 'QDA-2', 'Logo antes da queda (fictícia)');
    await until(async () => (await conv(PN(PHONE_A))).messages.some(m => m.text === 'Logo antes da queda (fictícia)'));
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv.crash();
    await boot();
    const after = await conv(PN(PHONE_A));
    assert.deepEqual(after.messages.map(m => m.text), ['Primeira (fictícia)', 'Logo antes da queda (fictícia)']);
  });

  test('mensagem enviada pelo CRM também é gravada na hora', async () => {
    const sent = await call('POST', '/api/messages/send', { jid: PN(PHONE_A), text: 'Resposta antes da queda' });
    assert.equal(sent.status, 200);
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv.crash();
    await boot();
    assert.ok((await conv(PN(PHONE_A))).messages.some(m => m.fromMe && /^\*[^*\n]+:\*\nResposta antes da queda$/.test(m.text)));
  });

  test('cliente escreve no mesmo segundo do encerramento: volta para a Sala de Espera', async () => {
    await incoming(PHONE_B, 'QDB-1', 'Oi (fictício)');
    await until(async () => (await conv(PN(PHONE_B)))?.status === 'queue');
    const claimed = await call('POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/claim`);
    assert.equal(claimed.status, 200);
    const current = await conv(PN(PHONE_B));
    const closed = await call('POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/status`, { status: 'closed', expectedVersion: current.statusVersion, closeReason: 'resolvido' });
    assert.equal(closed.status, 200);
    const closedAt = assignmentOf(PN(PHONE_B)).statusChangedAt;
    await incoming(PHONE_B, 'QDB-2', 'Obrigado! (mesmo segundo)', Math.floor(Date.parse(closedAt) / 1000));
    const rec = await until(async () => { const r = assignmentOf(PN(PHONE_B)); return r.status === 'queue' ? r : null; });
    assert.deepEqual(rec.serviceEvents.map(e => e.type), ['queue_entered', 'claimed', 'closed', 'queue_entered']);
    const times = rec.serviceEvents.map(e => Date.parse(e.at));
    assert.deepEqual([...times].sort((a, b) => a - b), times, 'linha do tempo em ordem');
  });
});
