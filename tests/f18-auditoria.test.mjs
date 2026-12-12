// F1.8 — PR 5 do plano do ADR-002: auditoria das operações de atendimento.
// Servidor real com o dublê do Baileys; dados fictícios. Cobre: intenção antes e resultado
// depois (assumir, status, transferir, envio de texto e de arquivo, conectar/desconectar),
// recusas de escopo como `denied`, falha fechada (503 sem efeito quando a auditoria não grava),
// ausência de texto de mensagem no registro e reconciliação de intenções pendentes.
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

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const PHONE_A = '5585999990021';
const PHONE_B = '5585999990022';
const PN = phone => phone + '@s.whatsapp.net';
const SECRET_IN = 'texto-recebido-nao-auditar';
const SECRET_OUT = 'texto-enviado-nao-auditar';
const SECRET_CAPTION = 'legenda-nao-auditar';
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
function auditRaw(dataDir) {
  const dir = path.join(dataDir, 'audit');
  if (!fs.existsSync(dir)) return '';
  return fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
}
function auditLines(dataDir) {
  return auditRaw(dataDir).split('\n').filter(Boolean).map(line => JSON.parse(line));
}
/** Intenção e resultado da última operação com essa ação. */
function lastPair(dataDir, action) {
  const events = auditLines(dataDir).filter(e => e.action === action);
  const outcome = events.filter(e => e.phase === 'outcome').at(-1);
  const intent = outcome && events.find(e => e.phase === 'intent' && e.requestId === outcome.requestId);
  return { intent, outcome };
}
/** Torna a pasta da auditoria impossível de gravar enquanto `fn` roda. */
async function withAuditBlocked(dataDir, fn) {
  const dir = path.join(dataDir, 'audit');
  fs.renameSync(dir, dir + '.bak');
  fs.writeFileSync(dir, 'bloqueado');
  try { return await fn(); } finally {
    fs.rmSync(dir);
    fs.renameSync(dir + '.bak', dir);
  }
}

describe('F1.8 PR 5 — auditoria em operação (servidor real)', () => {
  let srv, workDir, control, headers;
  const people = {};
  const fake = {
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()),
    state: async () => json(await fetch(control + '/state', { headers }))
  };
  const call = (cookie, method, route, body, extra = {}) => fetch(srv.base + route, {
    method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...extra }, body: body === undefined ? undefined : (Buffer.isBuffer(body) ? body : JSON.stringify(body))
  });
  const incoming = (phone, id, text) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN(phone), id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] });
  const sentCount = async () => (await fake.state()).sockets.at(-1).sent.length;
  const conversation = async (who, id) => (await json(await call(people[who], 'GET', '/api/conversations'))).find(c => c.id === id);

  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200, email);
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function account(key, name, permissions) {
    const email = `${key}@exemplo.test`;
    const created = await call(people.owner, 'POST', '/api/admin/users', { email, name, permissions, ...CONFIRM });
    assert.equal(created.status, 201, key);
    const { user, temporaryPassword } = await json(created);
    const temp = await login(email, temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: `Frase-Longa-Para-${key}-2027` });
    assert.equal(changed.status, 200, key);
    people[key] = changed.headers.get('set-cookie').split(';')[0];
    people[key + 'Id'] = user.id;
  }

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-auditoria-'));
    const authDir = path.join(workDir, 'baileys');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({
      workDir,
      env: {
        NODE_ENV: 'test', ...NO_TOTP,
        FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
      }
    });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    people.owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await until(async () => (await json(await call(people.owner, 'GET', '/api/whatsapp/status'))).connected);
    await incoming(PHONE_A, 'IN-A', SECRET_IN);
    await incoming(PHONE_B, 'IN-B', 'outra');
    await until(async () => (await json(await call(people.owner, 'GET', '/api/conversations'))).length === 2);
    await account('ana', 'Ana Atendente', ['queue.view', 'queue.claim']);
    await account('bia', 'Bia Atendente', ['queue.view', 'queue.claim']);
    await account('sol', 'Sol Supervisora', ['queue.view', 'queue.claim', 'conversations.view_all', 'conversations.reply_any', 'conversations.assign', 'conversations.reopen', 'contacts.view_all']);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('assumir: intenção antes e resultado com responsável antes/depois e a conversa', async () => {
    const preview = (await json(await call(people.ana, 'GET', '/api/conversations'))).find(c => c.displayName.endsWith('21'));
    const res = await call(people.ana, 'POST', `/api/conversations/${preview.id}/claim`);
    assert.equal(res.status, 200);
    const { intent, outcome } = lastPair(srv.dataDir, 'conversations.claim');
    assert.ok(intent && outcome, 'intenção e resultado');
    assert.equal(intent.result, 'pending');
    assert.ok(intent.at <= outcome.at);
    assert.equal(outcome.result, 'ok');
    assert.deepEqual(outcome.actor, { id: people.anaId, kind: 'user' });
    assert.equal(outcome.conversationId, PN(PHONE_A));
    assert.equal(outcome.details.assignedAfter, people.anaId);
  });

  test('envio de texto: intenção e resultado com messageId, sem o texto', async () => {
    const before = await sentCount();
    const res = await call(people.ana, 'POST', '/api/messages/send', { jid: PN(PHONE_A), text: SECRET_OUT });
    assert.equal(res.status, 200);
    const { id } = await json(res);
    assert.equal(await sentCount(), before + 1);
    const { intent, outcome } = lastPair(srv.dataDir, 'messages.send');
    assert.equal(intent.conversationId, PN(PHONE_A));
    assert.equal(outcome.result, 'ok');
    assert.equal(outcome.details.messageId, id);
    assert.deepEqual(Object.keys(outcome.details), ['messageId']);
  });

  test('envio de arquivo: intenção e resultado com tipo e messageId, sem legenda nem nome', async () => {
    const res = await call(people.ana, 'POST', `/api/messages/send-media?jid=${encodeURIComponent(PN(PHONE_A))}`, Buffer.from('conteudo-ficticio'), {
      'content-type': 'text/plain', 'x-file-name': encodeURIComponent('boleto-fulano.txt'), 'x-caption': encodeURIComponent(SECRET_CAPTION)
    });
    assert.equal(res.status, 200);
    const { intent, outcome } = lastPair(srv.dataDir, 'messages.send_media');
    assert.equal(intent.details.kind, 'document');
    assert.equal(outcome.result, 'ok');
    assert.equal(outcome.details.messageId, (await json(res)).id);
    const raw = auditRaw(srv.dataDir);
    assert.ok(!raw.includes('boleto-fulano'), 'sem nome de arquivo');
  });

  test('recusas de escopo viram `denied`: envio, status, anexo e contato', async () => {
    const id = encodeURIComponent(PN(PHONE_A));
    const deniedBefore = auditLines(srv.dataDir).filter(e => e.action === 'access.denied').length;
    assert.equal((await call(people.bia, 'POST', '/api/messages/send', { jid: PN(PHONE_A), text: 'não sai' })).status, 404);
    assert.equal((await call(people.bia, 'POST', `/api/conversations/${id}/status`, { status: 'closed' })).status, 404);
    const mediaId = (await conversation('ana', PN(PHONE_A))).messages.find(m => m.attachment)?.attachment.id;
    assert.ok(mediaId, 'anexo enviado aparece na conversa');
    assert.equal((await call(people.bia, 'GET', `/api/media/${mediaId}`)).status, 404);
    assert.equal((await call(people.bia, 'PUT', `/api/contacts/${id}`, { crmName: 'X' })).status, 404);
    assert.equal((await call(people.bia, 'PUT', `/api/contacts/${encodeURIComponent(PN('5585000000000'))}`, { crmName: 'X' })).status, 404, 'id inventado');

    const denied = auditLines(srv.dataDir).filter(e => e.action === 'access.denied').slice(deniedBefore);
    assert.deepEqual(denied.map(e => e.details.route).sort(), ['contacts.update', 'conversations.status', 'media.get', 'messages.send'].sort(), 'id inventado não gera linha');
    for (const event of denied) {
      assert.equal(event.result, 'denied');
      assert.deepEqual(event.actor, { id: people.biaId, kind: 'user' });
      assert.equal(event.conversationId, PN(PHONE_A));
    }
  });

  test('status e transferência: antes/depois no resultado', async () => {
    const id = encodeURIComponent(PN(PHONE_A));
    assert.equal((await call(people.ana, 'POST', `/api/conversations/${id}/status`, { status: 'waiting' })).status, 200);
    const status = lastPair(srv.dataDir, 'conversations.status').outcome;
    assert.deepEqual([status.details.statusBefore, status.details.statusAfter], ['in_progress', 'waiting']);

    assert.equal((await call(people.sol, 'POST', `/api/conversations/${id}/assign`, { userId: people.biaId })).status, 200);
    const assign = lastPair(srv.dataDir, 'conversations.assign').outcome;
    assert.deepEqual([assign.details.assignedBefore, assign.details.assignedAfter], [people.anaId, people.biaId]);
    assert.deepEqual(assign.actor, { id: people.solId, kind: 'user' });
  });

  test('transferência para destino inválido não grava intenção', async () => {
    const before = auditLines(srv.dataDir).filter(e => e.action === 'conversations.assign').length;
    assert.equal((await call(people.sol, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_A))}/assign`, { userId: 'nao-existe' })).status, 400);
    assert.equal(auditLines(srv.dataDir).filter(e => e.action === 'conversations.assign').length, before);
  });

  test('auditoria indisponível: 503 e nada acontece (envio, assumir, desconectar)', async () => {
    const sentBefore = await sentCount();
    const previewB = (await json(await call(people.ana, 'GET', '/api/conversations'))).find(c => c.id.startsWith('q_'));
    const statusB = await conversation('owner', PN(PHONE_B));
    await withAuditBlocked(srv.dataDir, async () => {
      assert.equal((await call(people.bia, 'POST', '/api/messages/send', { jid: PN(PHONE_A), text: 'não pode sair' })).status, 503);
      assert.equal((await call(people.ana, 'POST', `/api/conversations/${previewB.id}/claim`)).status, 503);
      assert.equal((await call(people.owner, 'POST', '/api/whatsapp/disconnect', {})).status, 503);
    });
    assert.equal(await sentCount(), sentBefore, 'nada saiu pelo WhatsApp');
    const after = await conversation('owner', PN(PHONE_B));
    assert.deepEqual([after.assignedTo ?? null, after.status], [statusB.assignedTo ?? null, statusB.status], 'fila intacta');
    assert.equal((await json(await call(people.owner, 'GET', '/api/whatsapp/status'))).connected, true, 'WhatsApp segue conectado');
  });

  test('nenhum texto de mensagem nem legenda no registro', () => {
    const raw = auditRaw(srv.dataDir);
    for (const secret of [SECRET_IN, SECRET_OUT, SECRET_CAPTION, 'não pode sair']) assert.ok(!raw.includes(secret), secret);
  });

  test('conectar/desconectar: recusa para quem não é o administrador; desconectar auditado', async () => {
    assert.equal((await call(people.sol, 'POST', '/api/whatsapp/connect', {})).status, 403);
    const denied = auditLines(srv.dataDir).filter(e => e.action === 'access.denied').at(-1);
    assert.equal(denied.details.route, 'whatsapp.connect');
    assert.deepEqual(denied.target, { type: 'whatsapp', id: 'session' });

    assert.equal((await call(people.owner, 'POST', '/api/whatsapp/disconnect', {})).status, 200);
    const { intent, outcome } = lastPair(srv.dataDir, 'whatsapp.disconnect');
    assert.ok(intent);
    assert.equal(outcome.result, 'ok');
    assert.deepEqual(outcome.actor, { id: 'owner', kind: 'admin' });
  });

  test('exportação PDF do BI registra intenção e resultado sem dados do relatório', async () => {
    const res = await call(people.owner, 'POST', '/api/reports/export', { format: 'pdf', period: '30d', kpiCount: 3 });
    assert.equal(res.status, 200);
    const { intent, outcome } = lastPair(srv.dataDir, 'reports.export');
    assert.ok(intent);
    assert.equal(outcome.result, 'ok');
    assert.deepEqual(intent.target, { type: 'report', id: 'visao360' });
    assert.deepEqual(outcome.details, { format: 'pdf', period: '30d', kpiCount: 3 });
    assert.equal((await call(people.ana, 'POST', '/api/reports/export', { format: 'pdf', period: '30d', kpiCount: 3 })).status, 403);
    const denied = auditLines(srv.dataDir).filter(e => e.action === 'access.denied').at(-1);
    assert.equal(denied.details.route, 'reports.export');
  });

  test('toda intenção gravada tem resultado', () => {
    const events = auditLines(srv.dataDir);
    const outcomes = new Set(events.filter(e => e.phase === 'outcome').map(e => e.requestId));
    const pending = events.filter(e => e.phase === 'intent' && !outcomes.has(e.requestId));
    assert.deepEqual(pending, []);
  });
});

describe('reconciliação na partida (servidor real)', () => {
  test('intenção sem resultado vira `unknown` (nunca sucesso), uma única vez; linha corrompida não impede', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-audit-reconcile-'));
    const auditDir = path.join(workDir, 'data', 'audit');
    fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 });
    const now = new Date();
    const file = path.join(auditDir, `audit-${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}.log`);
    const base = { at: now.toISOString(), actor: { id: 'u1', kind: 'user' }, target: { type: 'conversation', id: PN(PHONE_A) }, conversationId: PN(PHONE_A) };
    const lines = [
      { ...base, id: 'e1', action: 'messages.send', phase: 'intent', result: 'pending', requestId: 'r-ok' },
      { ...base, id: 'e2', action: 'messages.send', phase: 'outcome', result: 'ok', requestId: 'r-ok', details: { messageId: 'M1' } },
      { ...base, id: 'e3', action: 'conversations.claim', phase: 'intent', result: 'pending', requestId: 'r-crash' }
    ];
    fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n{"incompleta":', { mode: 0o600 });
    const read = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
    let srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    try {
      const closing = read().filter(e => e.requestId === 'r-crash' && e.phase === 'outcome');
      assert.equal(closing.length, 1);
      assert.deepEqual([closing[0].result, closing[0].details.code, closing[0].action, closing[0].conversationId], ['unknown', 'no_outcome_before_restart', 'conversations.claim', PN(PHONE_A)]);
      assert.equal(read().filter(e => e.requestId === 'r-ok').length, 2, 'operação concluída não ganha outra linha');
    } finally {
      await srv.stop();
    }
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    try {
      assert.equal(read().filter(e => e.requestId === 'r-crash' && e.phase === 'outcome').length, 1, 'segunda partida não fecha de novo');
    } finally {
      await srv.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('olha só o mês atual e o anterior (calendário), mesmo com mês sem arquivo no meio', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-audit-months-'));
    const auditDir = path.join(workDir, 'data', 'audit');
    fs.mkdirSync(auditDir, { recursive: true, mode: 0o700 });
    const now = new Date();
    const monthFile = back => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
      return path.join(auditDir, `audit-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.log`);
    };
    const pending = (requestId, at) => JSON.stringify({ id: 'e-' + requestId, at, actor: { id: 'u1', kind: 'user' }, action: 'messages.send', target: { type: 'conversation', id: 'c1' }, phase: 'intent', result: 'pending', requestId }) + '\n';
    // Mês anterior com pendência; dois meses atrás sem arquivo; três meses atrás com pendência.
    fs.writeFileSync(monthFile(1), pending('r-anterior', new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString()), { mode: 0o600 });
    fs.writeFileSync(monthFile(3), pending('r-antigo', new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 15)).toISOString()), { mode: 0o600 });
    const outcomes = () => fs.readdirSync(auditDir).flatMap(f => fs.readFileSync(path.join(auditDir, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))).filter(e => e.phase === 'outcome').map(e => e.requestId);
    const srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    try {
      assert.deepEqual(outcomes(), ['r-anterior'], 'fecha a do mês anterior; a de três meses atrás fica fora da janela');
      assert.ok(fs.existsSync(monthFile(0)), 'o resultado vai para o arquivo do mês atual');
    } finally {
      await srv.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
