// F1.8 — ADR-002, seção 8: Kanban como visão do status do servidor, com versão por atendimento.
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
import { KANBAN_STAGES, STAGE_OF_STATUS, canMoveCard, moveRequestBody, stageChoices, stageOf, statusOfStage } from '../src/ui/kanban.ts';
import { decideTransition, PERMISSIONS } from '../src/domain/access-contract.ts';
import { actorOf } from '../src/crm/access.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const PHONE_A = '5585999990031';
const PHONE_B = '5585999990032';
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
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

describe('regras do Kanban na tela', () => {
  const ADMIN = { id: 'owner', role: 'admin' };
  const user = permissions => ({ id: 'u1', role: 'agent', kind: 'user', active: true, permissions });

  test('etapas = status do servidor, um para um', () => {
    assert.deepEqual(KANBAN_STAGES.map(s => s.status), ['queue', 'in_progress', 'waiting', 'closed']);
    for (const stage of KANBAN_STAGES) assert.equal(STAGE_OF_STATUS[statusOfStage(stage.id)], stage.id);
    assert.equal(stageOf({}), 'novo', 'sem status = fila');
  });

  test('mover cartão segue decideTransition em todas as combinações', () => {
    const accounts = [ADMIN, user([]), user(['queue.view', 'queue.claim']), user(['conversations.reopen']), user(['conversations.assign']), user([...PERMISSIONS])];
    let checked = 0;
    for (const account of accounts) for (const assignedTo of [null, 'u1', 'outro']) for (const from of KANBAN_STAGES) for (const to of KANBAN_STAGES) {
      const card = { assignedTo, status: from.status };
      const expected = from.id !== to.id && decideTransition(actorOf(account), card, to.status).ok;
      assert.equal(canMoveCard(account, card, to.id), expected, JSON.stringify({ account: account.permissions ?? 'admin', assignedTo, from: from.id, to: to.id }));
      checked++;
    }
    assert.equal(checked, 6 * 3 * 4 * 4);
  });

  test('prévia da fila não se move pelo quadro; seletor mostra a etapa atual e as permitidas', () => {
    assert.deepEqual(stageChoices(user([...PERMISSIONS]), { status: 'queue', preview: true }), ['novo']);
    assert.deepEqual(stageChoices(user(['queue.view', 'queue.claim']), { status: 'closed', assignedTo: 'u1' }), ['andamento', 'finalizado'], 'o responsável reabre o próprio atendimento');
    assert.deepEqual(stageChoices(user(['queue.view', 'queue.claim']), { status: 'closed', assignedTo: 'outro' }), ['finalizado']);
    assert.deepEqual(moveRequestBody({ status: 'in_progress', statusVersion: 7 }, 'aguardando'), { status: 'waiting', expectedVersion: 7 });
    assert.deepEqual(moveRequestBody({ status: 'queue' }, 'andamento'), { status: 'in_progress', expectedVersion: 0 });
  });

  test('App.tsx: quadro sem localStorage, movimento pela rota de status com a versão', () => {
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.ok(!app.includes('localStorage.setItem(kanbanStorageKey'), 'não grava mais o quadro no navegador');
    assert.ok(!/kanbanByPhone/.test(app));
    assert.ok(app.includes("body: JSON.stringify(moveRequestBody(card, stage))"));
    assert.ok(app.includes("stageOf(c) === stage.id"));
  });
});

describe('versão do status no servidor (servidor real)', () => {
  let srv, workDir, control, headers, owner;
  const fake = { emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()), state: async () => json(await fetch(control + '/state', { headers })) };
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const incoming = (phone, id, text) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN(phone), id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] });
  const conv = async (cookie, id) => (await json(await call(cookie, 'GET', '/api/conversations'))).find(c => c.id === id);
  const status = (cookie, id, body) => call(cookie, 'POST', `/api/conversations/${encodeURIComponent(id)}/status`, body);
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function boot() {
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP, FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim() } });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
  }
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-kanban-'));
    fs.mkdirSync(path.join(workDir, 'baileys'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'baileys', 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    await boot();
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await incoming(PHONE_A, 'IN-A', 'oi');
    await incoming(PHONE_B, 'IN-B', 'oi');
    await until(async () => (await json(await call(owner, 'GET', '/api/conversations'))).length === 2);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('versão começa em 0 e sobe a cada mudança; statusChangedAt registrado', async () => {
    const before = await conv(owner, PN(PHONE_A));
    assert.deepEqual([before.statusVersion, before.statusChangedAt, before.status], [0, null, 'queue']);
    const claimed = await status(owner, PN(PHONE_A), { status: 'in_progress', expectedVersion: 0 });
    assert.equal(claimed.status, 200);
    const after = (await json(claimed)).conversation;
    assert.equal(after.statusVersion, 1);
    assert.ok(Date.parse(after.statusChangedAt) > 0);
    assert.equal((await status(owner, PN(PHONE_A), { status: 'waiting', expectedVersion: 1 })).status, 200);
    assert.equal((await conv(owner, PN(PHONE_A))).statusVersion, 2);
  });

  test('versão velha: 409 stale_version, nada muda e nada vai para a auditoria', async () => {
    const auditBefore = fs.readdirSync(path.join(srv.dataDir, 'audit')).map(f => fs.readFileSync(path.join(srv.dataDir, 'audit', f), 'utf8')).join('').split('\n').length;
    const res = await status(owner, PN(PHONE_A), { status: 'closed', expectedVersion: 1 });
    assert.equal(res.status, 409);
    const body = await json(res);
    assert.equal(body.code, 'stale_version');
    assert.equal(body.conversation, undefined, 'a resposta não traz a conversa');
    const now = await conv(owner, PN(PHONE_A));
    assert.deepEqual([now.status, now.statusVersion], ['waiting', 2]);
    const auditAfter = fs.readdirSync(path.join(srv.dataDir, 'audit')).map(f => fs.readFileSync(path.join(srv.dataDir, 'audit', f), 'utf8')).join('').split('\n').length;
    assert.equal(auditAfter, auditBefore);
  });

  test('versão velha + destino que a mudança concorrente tornou inválido: ainda stale_version', async () => {
    // A tela viu B em andamento (versão 1); outra pessoa devolveu B para a fila (versão 2); a tela
    // antiga tenta "aguardando", que a partir da fila nem é transição válida.
    assert.equal((await call(owner, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/claim`)).status, 200);
    const seen = (await conv(owner, PN(PHONE_B))).statusVersion;
    assert.equal((await call(owner, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/assign`, { userId: '' })).status, 200);
    const auditDir = path.join(srv.dataDir, 'audit');
    const auditBefore = fs.readdirSync(auditDir).map(f => fs.readFileSync(path.join(auditDir, f), 'utf8')).join('');
    const res = await status(owner, PN(PHONE_B), { status: 'waiting', expectedVersion: seen });
    assert.equal(res.status, 409);
    const body = await json(res);
    assert.equal(body.code, 'stale_version');
    assert.equal(body.conversation, undefined);
    const now = await conv(owner, PN(PHONE_B));
    assert.deepEqual([now.status, now.statusVersion], ['queue', seen + 1]);
    assert.equal(fs.readdirSync(auditDir).map(f => fs.readFileSync(path.join(auditDir, f), 'utf8')).join(''), auditBefore, 'nada na auditoria');
    // Sem versão, a mesma transição inválida segue com o 409 de transição (sem code).
    const plain = await status(owner, PN(PHONE_B), { status: 'waiting' });
    assert.equal(plain.status, 409);
    assert.equal((await json(plain)).code, undefined);
    // Quem só vê a prévia da fila não fica sabendo do conflito de versão.
    const created = await call(owner, 'POST', '/api/admin/users', { email: 'ana@exemplo.test', name: 'Ana', permissions: ['queue.view', 'queue.claim'], confirmPassword: TEST_OWNER.password });
    const { temporaryPassword } = await json(created);
    const temp = await login('ana@exemplo.test', temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: 'Ipe-Amarelo-Floresce-2027' });
    const ana = changed.headers.get('set-cookie').split(';')[0];
    const preview = (await json(await call(ana, 'GET', '/api/conversations'))).find(c => c.id.startsWith('q_'));
    const hidden = await call(ana, 'POST', `/api/conversations/${preview.id}/status`, { status: 'waiting', expectedVersion: 0 });
    assert.equal(hidden.status, 409);
    assert.equal((await json(hidden)).code, undefined, 'prévia: só o 409 de transição');
  });

  test('versão inválida: 400; sem versão segue funcionando (compatível)', async () => {
    for (const expectedVersion of [-1, 1.5, '2', null]) assert.equal((await status(owner, PN(PHONE_A), { status: 'closed', expectedVersion })).status, 400, JSON.stringify(expectedVersion));
    assert.equal((await status(owner, PN(PHONE_A), { status: 'closed' })).status, 200);
    assert.equal((await conv(owner, PN(PHONE_A))).statusVersion, 3);
  });

  test('assumir e transferir também sobem a versão', async () => {
    const start = (await conv(owner, PN(PHONE_B))).statusVersion;
    assert.equal((await call(owner, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/claim`)).status, 200);
    assert.equal((await conv(owner, PN(PHONE_B))).statusVersion, start + 1);
    assert.equal((await call(owner, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/assign`, { userId: '' })).status, 200);
    assert.equal((await conv(owner, PN(PHONE_B))).statusVersion, start + 2);
  });

  test('versão sobrevive ao reinício (arquivo de atendimentos)', async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv.stop();
    const stored = JSON.parse(fs.readFileSync(path.join(workDir, 'data', 'conversation-assignments.json'), 'utf8'));
    assert.equal(stored[PN(PHONE_A)].statusVersion, 3);
    await boot();
    // O histórico das conversas não fica em arquivo local; as mensagens chegam de novo e a
    // conversa recupera o atendimento gravado (com a versão).
    await until(async () => (await fake.state()).sockets.length >= 1);
    await fake.emit('connection.update', { connection: 'open' });
    await incoming(PHONE_A, 'IN-A2', 'de novo');
    await incoming(PHONE_B, 'IN-B2', 'de novo');
    await until(async () => (await conv(owner, PN(PHONE_B))) !== undefined && (await conv(owner, PN(PHONE_A))) !== undefined);
    // A estava encerrada: a volta do cliente abre novo atendimento na fila e sobe a versão (edb0e94).
    assert.deepEqual([(await conv(owner, PN(PHONE_A))).statusVersion, (await conv(owner, PN(PHONE_B))).statusVersion], [4, 4]);
  });
});
