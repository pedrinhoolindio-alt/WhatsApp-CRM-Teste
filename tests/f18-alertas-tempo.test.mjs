// F1.8 — ADR-002, seção 8A: marcos de mensagem, verificação dos tempos e alertas em tempo real.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { io } from 'socket.io-client';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { DEFAULT_SLA_SETTINGS } from '../src/domain/sla-settings.ts';
import { recordCustomerMessage, recordReply, messageMarkersOf } from '../src/domain/service-timeline.ts';
import { createSlaMonitor, receivesSlaAlert } from '../src/crm/sla-monitor.ts';
import { loadAssignmentsFile, LocalStoreReadError } from '../src/crm/stores.ts';
import { applySlaAlert, slaBadge } from '../src/ui/sla-alerts.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const copy = value => JSON.parse(JSON.stringify(value));
const ALL_DAY = copy(DEFAULT_SLA_SETTINGS);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const iso = ms => new Date(ms).toISOString();

describe('marcos de mensagem (regras puras)', () => {
  const t0 = Date.parse('2026-12-09T12:00:00Z');
  const base = { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue', serviceEvents: [{ type: 'queue_entered', at: iso(t0), actorId: null, assignedTo: null }] };

  test('primeira resposta só uma vez por ciclo; ciclo novo (volta à fila) abre outra', () => {
    let record = recordReply(base, iso(t0 + 60_000));
    record = recordReply(record, iso(t0 + 120_000));
    assert.equal(record.firstReplyAt, iso(t0 + 60_000));
    assert.equal(record.lastReplyAt, iso(t0 + 120_000));
    record = { ...record, serviceEvents: [...record.serviceEvents, { type: 'queue_entered', at: iso(t0 + 600_000), actorId: 'u1', assignedTo: null }] };
    record = recordReply(record, iso(t0 + 660_000));
    assert.equal(record.firstReplyAt, iso(t0 + 660_000), 'resposta do ciclo novo');
  });

  test('última mensagem do cliente fica com a mais recente; marcos sobrevivem a mudanças de status', () => {
    let record = recordCustomerMessage(base, iso(t0 + 5_000));
    record = recordCustomerMessage(record, iso(t0 + 1_000)); // entregue fora de ordem
    assert.equal(record.lastCustomerMessageAt, iso(t0 + 5_000));
    assert.deepEqual(messageMarkersOf(record), { lastCustomerMessageAt: iso(t0 + 5_000) });
    assert.deepEqual(messageMarkersOf(undefined), {});
    assert.throws(() => recordReply(base, 'ontem'));
  });

  test('arquivo de atendimentos: marcos válidos são lidos; inválidos impedem a partida', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-sla-store-'));
    const file = path.join(dir, 'conversation-assignments.json');
    fs.writeFileSync(file, JSON.stringify({ a: { ...base, firstReplyAt: iso(t0), lastCustomerMessageAt: iso(t0), lastReplyAt: iso(t0) } }));
    const target = new Map();
    loadAssignmentsFile(file, target);
    assert.equal(target.get('a').lastReplyAt, iso(t0));
    fs.writeFileSync(file, JSON.stringify({ a: { ...base, lastReplyAt: 'ontem' } }));
    assert.throws(() => loadAssignmentsFile(file, new Map()), LocalStoreReadError);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('verificação dos tempos (monitor)', () => {
  const t0 = Date.parse('2026-12-09T12:00:00Z');
  test('dispara uma vez por nível, sobe para estourado e limpa quando resolve', () => {
    let now = t0 + 60_000;
    const conversations = new Map([['c1', { id: 'c1' }]]);
    const assignments = new Map([['c1', { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue', serviceEvents: [{ type: 'queue_entered', at: iso(t0) }] }]]);
    const monitor = createSlaMonitor({ conversations, assignments, settings: () => ALL_DAY, now: () => now });
    assert.deepEqual(monitor.check(), [], '1 min: nada');
    now = t0 + 5 * 60_000;
    assert.deepEqual(monitor.check().map(a => [a.indicator, a.level]), [['tme', 'attention'], ['tpr', 'breach']], 'TPR estoura em 5 min');
    assert.deepEqual(monitor.check(), [], 'o mesmo nível não dispara de novo');
    assert.deepEqual(monitor.levelsOf('c1'), { tme: 'attention', tpr: 'breach' });
    now = t0 + 15 * 60_000;
    assert.deepEqual(monitor.check().map(a => [a.indicator, a.level]), [['tme', 'breach']], 'só o TME sobe; o TPR já estava estourado');
  });

  test('assumir e responder limpa; conversa que some limpa o que estava ativo', () => {
    let now = t0 + 16 * 60_000;
    const conversations = new Map([['c1', { id: 'c1' }]]);
    const record = { assignedTo: 'u1', assignedName: 'U', assignedAt: iso(t0), status: 'queue', serviceEvents: [{ type: 'queue_entered', at: iso(t0) }] };
    const assignments = new Map([['c1', record]]);
    const monitor = createSlaMonitor({ conversations, assignments, settings: () => ALL_DAY, now: () => now });
    assert.deepEqual(monitor.check().map(a => [a.indicator, a.level]), [['tme', 'breach'], ['tpr', 'breach']]);
    assignments.set('c1', { ...record, status: 'in_progress', serviceEvents: [...record.serviceEvents, { type: 'claimed', at: iso(now) }], firstReplyAt: iso(now), lastReplyAt: iso(now) });
    now += 1000;
    assert.deepEqual(monitor.check().map(a => [a.indicator, a.level]), [['tme', 'ok'], ['tpr', 'ok']]);
    assert.deepEqual(monitor.levelsOf('c1'), {});
    // Cliente escreve e ninguém responde por 6 minutos: sem resposta em atenção. Depois a conversa some.
    assignments.set('c1', { ...assignments.get('c1'), lastCustomerMessageAt: iso(now) });
    now += 6 * 60_000;
    assert.deepEqual(monitor.check().map(a => [a.indicator, a.level]), [['noReply', 'attention']]);
    conversations.delete('c1');
    assert.deepEqual(monitor.check().map(a => [a.conversationId, a.indicator, a.level]), [['c1', 'noReply', 'ok']]);
  });

  test('quem recebe: responsável, administrador e alerts.view_all (conta ativa)', () => {
    const record = { assignedTo: 'u1', status: 'in_progress' };
    const owner = { id: 'owner', role: 'admin', name: 'P', email: 'p@x', active: true };
    const agent = (id, permissions = [], active = true) => ({ id, role: 'agent', kind: 'user', name: id, email: id + '@x', active, permissions });
    assert.equal(receivesSlaAlert(owner, record), true);
    assert.equal(receivesSlaAlert(agent('u1'), record), true, 'responsável');
    assert.equal(receivesSlaAlert(agent('u2', ['queue.view']), record), false, 'outro atendente');
    assert.equal(receivesSlaAlert(agent('u3', ['alerts.view_all']), record), true);
    assert.equal(receivesSlaAlert(agent('u3', ['alerts.view_all'], false), record), false, 'conta desativada');
    assert.equal(receivesSlaAlert(agent('u2'), undefined), false);
  });

  test('tela: selo mostra o pior nível; limpeza remove o indicador', () => {
    let sla = applySlaAlert(undefined, { conversationId: 'c', indicator: 'tme', level: 'attention', seconds: 300 });
    assert.deepEqual(slaBadge(sla), { level: 'attention', text: 'TME em atenção' });
    sla = applySlaAlert(sla, { conversationId: 'c', indicator: 'noReply', level: 'breach', seconds: 900 });
    assert.deepEqual(slaBadge(sla), { level: 'breach', text: 'Sem resposta estourado' });
    sla = applySlaAlert(sla, { conversationId: 'c', indicator: 'noReply', level: 'ok', seconds: null });
    sla = applySlaAlert(sla, { conversationId: 'c', indicator: 'tme', level: 'ok', seconds: null });
    assert.equal(slaBadge(sla), null);
  });
});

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

describe('alertas no servidor real', () => {
  let srv, workDir, control, headers, owner, ana, rui, sockets = [];
  const PHONE = '5585999990051';
  const JID = PHONE + '@s.whatsapp.net';
  const fake = { emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()), state: async () => json(await fetch(control + '/state', { headers })) };
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function account(email, name, permissions) {
    const { temporaryPassword } = await json(await call(owner, 'POST', '/api/admin/users', { email, name, permissions, confirmPassword: TEST_OWNER.password }));
    const temp = await login(email, temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: 'Ipe-Amarelo-Floresce-2027' });
    return changed.headers.get('set-cookie').split(';')[0];
  }
  function listen(cookie) {
    const received = [];
    const client = io(srv.base, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie, origin: srv.base } });
    client.on('crm:sla-alert', alert => received.push(alert));
    sockets.push(client);
    return new Promise((resolve, reject) => { client.on('connect', () => resolve(received)); client.on('connect_error', reject); });
  }
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-alertas-'));
    fs.mkdirSync(path.join(workDir, 'baileys'), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'baileys', 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    // A conversa entrou na fila há 20 minutos (atendimento gravado antes de um reinício).
    const entered = iso(Date.now() - 20 * 60_000);
    fs.writeFileSync(path.join(workDir, 'data', 'conversation-assignments.json'), JSON.stringify({ [JID]: { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue', statusVersion: 0, serviceEvents: [{ type: 'queue_entered', at: entered, actorId: null, assignedTo: null }] } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP, CRM_SLA_CHECK_MS: '200', FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim() } });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    ana = await account('ana@exemplo.test', 'Ana', ['queue.view', 'queue.claim']);
    rui = await account('rui@exemplo.test', 'Rui', ['queue.view', 'alerts.view_all']);
  });
  after(async () => {
    for (const client of sockets) client.close();
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('fila há 20 min: estourado para o administrador e para alerts.view_all (com id da prévia); nada para quem não é do alerta', async () => {
    const ownerAlerts = await listen(owner);
    const anaAlerts = await listen(ana);
    const ruiAlerts = await listen(rui);
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: JID, id: 'IN-1', fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'oi' } }] });
    await until(() => ownerAlerts.some(a => a.indicator === 'tme' && a.level === 'breach'));
    const tme = ownerAlerts.find(a => a.indicator === 'tme');
    assert.equal(tme.conversationId, JID);
    assert.ok(tme.seconds >= 20 * 60 - 5);
    await until(() => ruiAlerts.some(a => a.indicator === 'tme'));
    const ruiTme = ruiAlerts.find(a => a.indicator === 'tme');
    assert.match(ruiTme.conversationId, /^q_/, 'quem vê só a prévia recebe o id da prévia');
    assert.ok(!JSON.stringify(ruiAlerts).includes(PHONE), 'nenhum telefone no alerta da prévia');
    await sleep(600);
    assert.deepEqual(anaAlerts, [], 'atendente sem a conversa e sem alerts.view_all não recebe');
    assert.equal(ownerAlerts.filter(a => a.indicator === 'tme' && a.level === 'breach').length, 1, 'uma vez por nível');
    const listed = (await json(await call(owner, 'GET', '/api/conversations'))).find(c => c.id === JID);
    assert.equal(listed.sla.tme, 'breach');
  });

  test('assumir limpa o TME; responder pelo CRM limpa o TPR e grava os marcos', async () => {
    const ownerAlerts = await listen(owner);
    assert.equal((await call(owner, 'POST', `/api/conversations/${encodeURIComponent(JID)}/claim`)).status, 200);
    await until(() => ownerAlerts.some(a => a.indicator === 'tme' && a.level === 'ok'));
    const sent = await call(owner, 'POST', '/api/messages/send', { jid: JID, text: 'Olá! Já vou te atender.' });
    assert.equal(sent.status, 200);
    await until(() => ownerAlerts.some(a => a.indicator === 'tpr' && a.level === 'ok'));
    const stored = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'conversation-assignments.json'), 'utf8'))[JID];
    assert.ok(Date.parse(stored.firstReplyAt) > 0 && stored.firstReplyAt === stored.lastReplyAt);
    assert.ok(Date.parse(stored.lastCustomerMessageAt) > 0);
    assert.ok(!JSON.stringify(stored).includes('Já vou te atender'), 'o arquivo não guarda texto de mensagem');
    const listed = (await json(await call(owner, 'GET', '/api/conversations'))).find(c => c.id === JID);
    assert.deepEqual(listed.sla, {});
  });
});
