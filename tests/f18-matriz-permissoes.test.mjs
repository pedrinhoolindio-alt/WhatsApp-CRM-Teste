// F1.8 — PR 4 do plano do ADR-002: permissões (caixas) aplicadas nas rotas e no Socket.IO.
// Servidor real com o dublê do Baileys; contas criadas pelo administrador geral; dados
// fictícios. Cobre: fila em prévia (sem texto nem telefone), assumir pela prévia, 404 fora do
// alcance, transições (409/403), resposta, contatos, lista de transferência, eventos por
// usuário e queda do socket quando a conta é desativada.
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
import { canChangeStatus, canEditContacts, moduleAllowed, statusChoices, UI_STATUSES } from '../src/ui/permissions.ts';
import { decideTransition, PERMISSIONS } from '../src/domain/access-contract.ts';
import { actorOf } from '../src/crm/access.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const PHONE_A = '5585999990011';
const PHONE_B = '5585999990012';
const PHONE_C = '5585999990013';
const PN = phone => phone + '@s.whatsapp.net';
const SECRET_TEXT = 'texto-secreto-da-fila';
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

describe('F1.8 PR 4 — caixas de permissão aplicadas (servidor real)', () => {
  let srv, workDir, control, headers;
  const people = {};
  const fake = {
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()),
    state: async () => json(await fetch(control + '/state', { headers }))
  };
  const call = (cookie, method, route, body) => fetch(srv.base + route, {
    method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const incoming = (phone, id, text) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN(phone), id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] });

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
    const password = `Frase-Longa-Para-${key}-2027`;
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: password });
    assert.equal(changed.status, 200, key);
    people[key] = changed.headers.get('set-cookie').split(';')[0];
    people[key + 'Id'] = user.id;
    people[key + 'Email'] = email;
    people[key + 'Password'] = password;
  }
  const list = async who => json(await call(people[who], 'GET', '/api/conversations'));

  function openSocket(cookie) {
    const events = [];
    const client = io(srv.base, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie } });
    const ready = new Promise((resolve, reject) => {
      client.on('whatsapp:history', items => { events.push(['history', items]); resolve(); });
      client.on('connect_error', reject);
    });
    for (const name of ['whatsapp:message', 'whatsapp:message-status', 'whatsapp:contact-updated', 'whatsapp:qr']) client.on(name, payload => events.push([name, payload]));
    client.on('disconnect', reason => events.push(['disconnect', reason]));
    return { client, events, ready };
  }

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-matriz-'));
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
    await incoming(PHONE_A, 'IN-A', SECRET_TEXT);
    await incoming(PHONE_B, 'IN-B', 'outra mensagem');
    await until(async () => (await list('owner')).length === 2);

    await account('ana', 'Ana Atendente', ['queue.view', 'queue.claim']);
    await account('bia', 'Bia Atendente', ['queue.view', 'queue.claim']);
    await account('sol', 'Sol Supervisora', ['queue.view', 'queue.claim', 'conversations.view_all', 'conversations.reply_any', 'conversations.assign', 'conversations.reopen', 'contacts.view_all', 'contacts.edit', 'alerts.view_all']);
    await account('rui', 'Rui Sem Caixas', []);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('fila em prévia: sem texto, sem telefone, id opaco; sem caixas não vê nada', async () => {
    const ana = await list('ana');
    assert.equal(ana.length, 2);
    for (const item of ana) {
      assert.match(item.id, /^q_/);
      assert.deepEqual(Object.keys(item).sort(), ['displayName', 'id', 'lastMessageType', 'status', 'time']);
      assert.equal(item.lastMessageType, 'text');
    }
    const raw = JSON.stringify(ana);
    for (const secret of [SECRET_TEXT, PHONE_A, PHONE_B, PN(PHONE_A)]) assert.ok(!raw.includes(secret), secret);
    assert.deepEqual(await list('rui'), []);
    assert.deepEqual((await list('sol')).map(c => c.id).sort(), [PN(PHONE_A), PN(PHONE_B)].sort());
  });

  test('primeira mensagem recebida grava a entrada na fila no arquivo local', () => {
    const file = path.join(srv.dataDir, 'conversation-assignments.json');
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const phone of [PHONE_A, PHONE_B]) {
      assert.deepEqual(rows[PN(phone)].serviceEvents?.map(event => event.type), ['queue_entered']);
      assert.equal(rows[PN(phone)].serviceEvents[0].actorId, null);
      assert.ok(Number.isFinite(Date.parse(rows[PN(phone)].serviceEvents[0].at)));
    }
  });

  test('assumir pela prévia; depois a conversa some para os outros atendentes (404)', async () => {
    const preview = (await list('ana')).find(item => item.displayName.includes('••') && item.displayName.endsWith('11'));
    assert.ok(preview, 'prévia com telefone mascarado');
    const claimed = await call(people.ana, 'POST', `/api/conversations/${preview.id}/claim`);
    assert.equal(claimed.status, 200);
    const conversation = (await json(claimed)).conversation;
    assert.equal(conversation.id, PN(PHONE_A));
    assert.equal(conversation.assignedTo, people.anaId);
    assert.ok(conversation.messages.some(m => m.text === SECRET_TEXT), 'quem assumiu vê o histórico');

    const bia = await list('bia');
    assert.equal(bia.length, 1, 'só resta a outra conversa na fila');
    for (const route of [`/api/conversations/${encodeURIComponent(PN(PHONE_A))}/claim`, `/api/conversations/${preview.id}/claim`]) {
      assert.equal((await call(people.bia, 'POST', route)).status, 404, route);
    }
    assert.equal((await call(people.bia, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_A))}/status`, { status: 'closed' })).status, 404);
    assert.equal((await call(people.rui, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/claim`)).status, 404, 'sem queue.view a fila não existe');
    assert.equal((await call(people.sol, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_A))}/claim`)).status, 409, 'quem vê tudo recebe 409: já tem responsável');
  });

  test('resposta: responsável e quem tem reply_any enviam; os demais recebem 404', async () => {
    const before = (await fake.state()).sockets[0].sent.length;
    assert.equal((await call(people.ana, 'POST', '/api/messages/send', { jid: PN(PHONE_A), text: 'resposta da Ana' })).status, 200);
    assert.equal((await call(people.sol, 'POST', '/api/messages/send', { jid: PN(PHONE_A), text: 'resposta da Sol' })).status, 200);
    assert.equal((await call(people.bia, 'POST', '/api/messages/send', { jid: PN(PHONE_A), text: 'não sai' })).status, 404);
    assert.equal((await call(people.bia, 'POST', '/api/messages/send', { jid: PN(PHONE_B), text: 'fila não' })).status, 404, 'prévia não permite responder');
    assert.equal((await fake.state()).sockets[0].sent.length, before + 2);
  });

  test('transições: própria conversa muda e encerra; reabrir exige a caixa; transição inválida 409', async () => {
    const id = encodeURIComponent(PN(PHONE_A));
    assert.equal((await call(people.ana, 'POST', `/api/conversations/${id}/status`, { status: 'waiting' })).status, 200);
    assert.equal((await call(people.ana, 'POST', `/api/conversations/${id}/status`, { status: 'closed' })).status, 200);
    assert.equal((await call(people.ana, 'POST', `/api/conversations/${id}/status`, { status: 'queue' })).status, 403, 'reabrir sem conversations.reopen');
    const reopened = await call(people.sol, 'POST', `/api/conversations/${id}/status`, { status: 'queue' });
    assert.equal(reopened.status, 200);
    assert.deepEqual([(await json(reopened)).conversation.assignedTo, (await json(await call(people.sol, 'GET', '/api/conversations'))).find(c => c.id === PN(PHONE_A)).status], [null, 'queue']);
    assert.equal((await call(people.owner, 'POST', `/api/conversations/${id}/status`, { status: 'closed' })).status, 409, 'fila → encerrada não existe na tabela');
  });

  test('transferência: só quem distribui; lista de destinos sem e-mail; destino inativo 400', async () => {
    const id = encodeURIComponent(PN(PHONE_A));
    assert.equal((await call(people.ana, 'GET', '/api/users')).status, 403);
    const team = (await json(await call(people.sol, 'GET', '/api/users'))).users;
    assert.deepEqual(team.map(u => u.id).sort(), ['owner', people.anaId, people.biaId, people.solId, people.ruiId].sort());
    assert.ok(!JSON.stringify(team).includes('@'), 'sem e-mail');
    assert.equal((await call(people.sol, 'POST', `/api/conversations/${id}/assign`, { userId: people.biaId })).status, 200);
    assert.equal((await list('bia')).find(c => c.id === PN(PHONE_A))?.assignedTo, people.biaId, 'Bia passa a ver por completo');
    assert.equal((await list('ana')).some(c => c.id === PN(PHONE_A)), false, 'Ana deixa de ver');
    assert.equal((await call(people.bia, 'POST', `/api/conversations/${id}/assign`, { userId: people.anaId })).status, 403, 'sem conversations.assign');
  });

  test('contatos: sem contacts.edit 403; fora do alcance 404; supervisora edita e vê todos', async () => {
    assert.equal((await call(people.bia, 'PUT', `/api/contacts/${encodeURIComponent(PN(PHONE_A))}`, { crmName: 'Trocado' })).status, 403, 'vê, mas não edita');
    assert.equal((await call(people.ana, 'PUT', `/api/contacts/${encodeURIComponent(PN(PHONE_A))}`, { crmName: 'Trocado' })).status, 404, 'não vê mais');
    assert.equal((await call(people.sol, 'PUT', `/api/contacts/${encodeURIComponent(PN(PHONE_A))}`, { crmName: 'Cliente A' })).status, 200);
    const solContacts = await json(await call(people.sol, 'GET', '/api/contacts'));
    const anaContacts = await json(await call(people.ana, 'GET', '/api/contacts'));
    assert.ok(solContacts.length >= anaContacts.length);
    assert.ok(!JSON.stringify(anaContacts).includes(PHONE_A), 'Ana não vê o contato da conversa que saiu dela');
  });

  test('funções do administrador geral seguem exclusivas', async () => {
    for (const [method, route] of [['GET', '/api/admin/users'], ['GET', '/api/health/details'], ['GET', '/api/storage/status'], ['GET', '/api/whatsapp/status'], ['POST', '/api/whatsapp/disconnect']]) {
      assert.equal((await call(people.sol, method, route, method === 'GET' ? undefined : {})).status, 403, `${method} ${route}`);
    }
  });

  test('relatórios só do administrador geral (revisão 6): supervisora e atendente recebem 403', async () => {
    for (const who of ['sol', 'ana']) {
      assert.equal((await call(people[who], 'GET', '/api/reports/heatmap')).status, 403, who + ' heatmap');
      assert.equal((await call(people[who], 'POST', '/api/ai/report-analysis', { purpose: 'screen', report: {} })).status, 403, who + ' análise');
    }
    assert.equal((await call(people.owner, 'GET', '/api/reports/heatmap')).status, 200);
    const created = await call(people.owner, 'POST', '/api/admin/users', { email: 'rel@exemplo.test', name: 'Rel', permissions: ['reports.view'], ...CONFIRM });
    assert.equal(created.status, 400, 'a caixa Ver relatórios não existe mais');
  });

  test('Socket.IO: histórico por usuário, eventos só para quem vê por completo, prévia atualizada sem texto', async () => {
    const bia = openSocket(people.bia);
    const ana = openSocket(people.ana);
    const sol = openSocket(people.sol);
    try {
      await Promise.all([bia.ready, ana.ready, sol.ready]);
      assert.ok(bia.events[0][1].some(c => c.id === PN(PHONE_A)), 'Bia recebe a conversa dela');
      assert.ok(!ana.events[0][1].some(c => c.id === PN(PHONE_A)), 'Ana não recebe a conversa que saiu dela');
      assert.ok(!ana.events.some(([name]) => name === 'whatsapp:qr'));

      await incoming(PHONE_A, 'IN-A2', 'mensagem para a Bia');
      await until(() => bia.events.some(([name, p]) => name === 'whatsapp:message' && p.chatId === PN(PHONE_A)));
      await until(() => sol.events.some(([name, p]) => name === 'whatsapp:message' && p.chatId === PN(PHONE_A)));
      await sleep(300);
      assert.ok(!ana.events.some(([name]) => name === 'whatsapp:message'), 'Ana não recebe a mensagem');

      const historiesBefore = ana.events.filter(([name]) => name === 'history').length;
      await incoming(PHONE_C, 'IN-C', 'texto-novo-da-fila');
      await until(() => ana.events.filter(([name]) => name === 'history').length > historiesBefore);
      const latest = ana.events.filter(([name]) => name === 'history').at(-1)[1];
      assert.ok(latest.some(c => c.id.startsWith('q_') && c.displayName.endsWith('13')), 'nova conversa aparece como prévia');
      assert.ok(!JSON.stringify(ana.events).includes('texto-novo-da-fila'), 'sem o texto');
    } finally {
      for (const s of [bia, ana, sol]) s.client.close();
    }
  });

  test('desativar a conta derruba o socket aberto na hora', async () => {
    const rui = openSocket(people.rui);
    await rui.ready;
    assert.equal((await call(people.owner, 'POST', `/api/admin/users/${people.ruiId}/deactivate`, {})).status, 200);
    await until(() => rui.events.some(([name]) => name === 'disconnect'), 3000);
    assert.equal((await call(people.rui, 'GET', '/api/conversations')).status, 401);
    rui.client.close();
  });
});

describe('tela: controles conforme as caixas (revisão do #94)', () => {
  const ADMIN = { id: 'owner', role: 'admin' };
  const user = permissions => ({ id: 'u1', role: 'agent', kind: 'user', active: true, permissions });

  test('seletor de status: mesma decisão do servidor (decideTransition) em todas as combinações', () => {
    const accounts = [ADMIN, user([]), user(['queue.view', 'queue.claim']), user(['conversations.reopen']), user(['conversations.assign']), user([...PERMISSIONS])];
    let checked = 0;
    for (const account of accounts) {
      for (const assignedTo of [null, 'u1', 'outro']) {
        for (const status of UI_STATUSES) {
          for (const to of UI_STATUSES) {
            const server = decideTransition(actorOf(account), { assignedTo, status }, to).ok;
            assert.equal(canChangeStatus(account, { assignedTo, status }, to), server, JSON.stringify({ account: account.permissions ?? 'admin', assignedTo, status, to }));
            checked++;
          }
        }
      }
    }
    assert.equal(checked, 6 * 3 * 4 * 4);
  });

  test('reabrir: o responsável reabre o próprio para atender; voltar à fila exige conversations.reopen; prévia não oferece nada', () => {
    const closedOwn = { assignedTo: 'u1', status: 'closed' };
    const closedOther = { assignedTo: 'outro', status: 'closed' };
    assert.deepEqual(statusChoices(user(['queue.view', 'queue.claim']), closedOwn), ['in_progress', 'closed']);
    assert.deepEqual(statusChoices(user(['queue.view', 'queue.claim']), closedOther), ['closed']);
    assert.deepEqual(statusChoices(user(['conversations.reopen']), closedOwn), ['queue', 'in_progress', 'closed']);
    assert.deepEqual(statusChoices(user(['conversations.reopen']), closedOther), ['queue', 'in_progress', 'closed']);
    assert.deepEqual(statusChoices(ADMIN, closedOwn), ['queue', 'in_progress', 'closed']);
    assert.deepEqual(statusChoices(user(['queue.view', 'queue.claim']), { assignedTo: 'u1', status: 'in_progress' }), ['queue', 'in_progress', 'waiting', 'closed']);
    assert.deepEqual(statusChoices(user([...PERMISSIONS]), { status: 'queue', preview: true }), ['queue']);
  });

  test('editar contato e relatórios dependem das caixas', () => {
    assert.equal(canEditContacts(user([])), false);
    assert.equal(canEditContacts(user(['contacts.edit'])), true);
    assert.equal(canEditContacts(ADMIN), true);
    assert.equal(moduleAllowed(user([]), 'reports'), false);
    assert.equal(moduleAllowed(ADMIN, 'reports'), true);
    assert.equal(moduleAllowed(user([]), 'conversations'), true);
  });

  test('atendente (qualquer conta que não seja o admin) fica com atendimento e os próprios resultados', () => {
    const todas = user([...PERMISSIONS]);
    for (const conta of [user([]), user(['queue.view', 'queue.claim']), todas]) {
      for (const module of ['dashboard', 'inbox', 'conversations', 'kanban', 'businesses', 'contacts', 'tasks']) {
        assert.equal(moduleAllowed(conta, module), true, module);
      }
      for (const module of ['reports', 'automation', 'settings']) assert.equal(moduleAllowed(conta, module), false, module);
    }
    for (const module of ['reports', 'automation', 'settings']) assert.equal(moduleAllowed(ADMIN, module), true, module);
  });

  test('App.tsx: Meus resultados do atendente e telas só do admin', () => {
    const source = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(source, /label: isAdmin \? 'Visão geral' : 'Meus resultados'/);
    assert.match(source, /<CommercialDashboard members=\{teamMembers\} personal=\{!isAdmin\} currentUserId=\{user\.id\}\/>/);
    assert.match(source, /activeModule === 'automation' && isAdmin \?/);
    assert.match(source, /activeModule === 'settings' && isAdmin \?/);
    const dashboard = fs.readFileSync('src/ui/CommercialDashboard.tsx', 'utf8');
    assert.match(dashboard, /personal \? allDeals\.filter\(deal => deal\.ownerId === currentUserId\)/);
    assert.match(dashboard, /personal \? allActivities\.filter\(item => item\.assigneeId === currentUserId\)/);
    assert.match(dashboard, /\{!personal && <section className="commercial-card">\s*<div className="commercial-card-title"><div><h3>Negócios por atendente/);
  });

  test('App.tsx usa essas regras nos controles', () => {
    const source = fs.readFileSync('src/App.tsx', 'utf8');
    assert.equal(source.split('{editContacts && <button').length - 1, 2, 'os dois botões "Editar contato"');
    assert.equal(source.split('beginEditContact(').length - 1, 3, 'definição + os dois botões');
    assert.match(source, /function beginEditContact[^{]*\{\s*if \(!editContacts\) return;/);
    // Menu lateral: os itens passam por moduleAllowed (Relatórios, Automação e Configurações só para o admin);
    // atalho da Visão geral: botão condicionado a showReports.
    assert.match(source, /navItems\.filter\(item => moduleAllowed\(user, item\.id\)\)/, 'menu lateral filtrado pelas caixas');
    assert.match(source, /\{ id: 'reports', label: 'Visão 360'/, 'Relatórios (Visão 360 com BI) é um item do menu');
    // Desde a Visão geral reorganizada (14/12/2026) o atalho mora em OverviewPage.tsx e recebe showReports.
    assert.match(source, /<OverviewPage .*showReports=\{showReports\}/, 'o atalho de Relatórios na Visão geral');
    assert.match(fs.readFileSync(path.resolve('src/ui/OverviewPage.tsx'), 'utf8'), /\.\.\.\(showReports \? \[\{ label: 'Visão 360 e BI'/, 'atalho de BI só com showReports');
    assert.match(source, /activeModule === 'reports' && showReports \?/);
    assert.match(source, /if \(!moduleAllowed\(user, module\)\) return;/);
    assert.ok(source.includes('statusChoices(user, active) : [\'queue\' as const]).map(status => <option'));
    assert.doesNotMatch(source, /<option value="queue">Na fila<\/option>/);
  });
});
