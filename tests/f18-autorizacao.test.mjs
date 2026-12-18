// F1.8 (Issue #83) — inventário de rotas e eventos e matriz de autorização, por
// caracterização: o servidor real em modo produção, com o proprietário fictício (senha +
// TOTP) e o dublê do Baileys. Nenhum comportamento é alterado aqui; os testes registram o que
// o servidor faz hoje. Dados fictícios. Inventário: docs/f18/inventario-autorizacao.md.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, ownerLoginBody } from './helpers/owner.mjs';

const PHONE = '5585999990001';
const PN = PHONE + '@s.whatsapp.net';
const OTHER_PN = '5585999990002@s.whatsapp.net';
const EVIL = 'https://malicioso.exemplo';
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Inventário das rotas HTTP. Acesso: 'publica' (sem sessão), 'sessao' (qualquer sessão; hoje
 * só existe o proprietário), 'admin' (sessão e papel admin conferido na rota),
 * 'desativada' (responde 410 mesmo com sessão).
 */
const ROUTES = [
  ['GET', '/api/auth/options', 'publica'],
  ['POST', '/api/auth/login', 'publica'],
  ['POST', '/api/auth/logout', 'publica'],
  ['POST', '/api/auth/change-password', 'sessao'],
  ['POST', '/api/auth/company', 'admin'],
  ['GET', '/api/auth/me', 'sessao'],
  ['GET', '/api/users', 'sessao'],
  ['POST', '/api/users', 'desativada'],
  ['GET', '/api/health', 'publica'],
  ['GET', '/api/health/ready', 'publica'],
  ['GET', '/api/health/details', 'admin'],
  ['GET', '/api/storage/status', 'admin'],
  ['GET', '/api/whatsapp/status', 'admin'],
  ['POST', '/api/whatsapp/connect', 'admin'],
  ['POST', '/api/whatsapp/disconnect', 'admin'],
  ['GET', '/api/whatsapp/lines', 'admin'],
  ['POST', '/api/whatsapp/lines', 'admin'],
  ['PATCH', '/api/whatsapp/lines/:id', 'admin'],
  ['POST', '/api/whatsapp/lines/:id/on', 'admin'],
  ['POST', '/api/whatsapp/lines/:id/off', 'admin'],
  ['DELETE', '/api/whatsapp/lines/:id', 'admin'],
  ['GET', '/api/whatsapp/line-names', 'sessao'],
  ['GET', '/api/conversations', 'sessao'],
  ['POST', '/api/conversations/:id/claim', 'sessao'],
  ['POST', '/api/conversations/:id/assign', 'sessao'],
  ['POST', '/api/conversations/:id/status', 'sessao'],
  ['PUT', '/api/conversations/:id/observations', 'sessao'],
  ['GET', '/api/media/:id', 'sessao'],
  ['GET', '/api/contacts', 'sessao'],
  ['POST', '/api/contacts/start', 'sessao'],
  ['PUT', '/api/contacts/:id', 'sessao'],
  ['POST', '/api/messages/send', 'sessao'],
  ['POST', '/api/messages/send-media', 'sessao'],
  ['GET', '/api/admin/users', 'admin'],
  ['POST', '/api/admin/users', 'admin'],
  ['PUT', '/api/admin/users/:id/name', 'admin'],
  ['PUT', '/api/admin/users/:id/permissions', 'admin'],
  ['POST', '/api/admin/users/:id/deactivate', 'admin'],
  ['POST', '/api/admin/users/:id/reactivate', 'admin'],
  ['POST', '/api/admin/users/:id/reset-password', 'admin'],
  ['POST', '/api/admin/users/:id/revoke-sessions', 'admin'],
  ['POST', '/api/admin/users/:id/unlock', 'admin'],
  ['PUT', '/api/admin/users/:id/company-admin', 'admin'],
  ['GET', '/api/admin/companies', 'admin'],
  ['POST', '/api/admin/companies', 'admin'],
  ['PUT', '/api/admin/companies/:id/name', 'admin'],
  ['POST', '/api/admin/companies/:id/deactivate', 'admin'],
  ['POST', '/api/admin/companies/:id/reactivate', 'admin'],
  ['GET', '/api/company', 'session'],
  ['PUT', '/api/admin/company', 'admin'],
  ['POST', '/api/kanban-migration/preview', 'admin'],
  ['POST', '/api/kanban-migration/confirm', 'admin'],
  ['GET', '/api/admin/audit', 'admin'],
  ['GET', '/api/admin/settings', 'admin'],
  ['PUT', '/api/admin/settings', 'admin'],
  ['GET', '/api/admin/customer-wait', 'admin'],
  ['PUT', '/api/admin/customer-wait', 'admin'],
  ['GET', '/api/admin/knowledge', 'admin'],
  ['PUT', '/api/admin/knowledge', 'admin'],
  ['GET', '/api/conversations/:id/photo', 'sessao'],
  ['GET', '/api/conversations/:id/photo/image', 'sessao'],
  ['GET', '/api/conversations/:id/service-history', 'sessao'],
  ['GET', '/api/admin/welcome', 'admin'],
  ['PUT', '/api/admin/welcome', 'admin'],
  ['GET', '/api/admin/service-menu', 'admin'],
  ['PUT', '/api/admin/service-menu', 'admin'],
  ['GET', '/api/reports/heatmap', 'sessao'],
  ['GET', '/api/sla/clocks', 'sessao'],
  ['POST', '/api/conversations/:id/read', 'sessao'],
  ['GET', '/api/deals', 'sessao'],
  ['POST', '/api/deals', 'sessao'],
  ['PUT', '/api/deals/:id', 'sessao'],
  ['POST', '/api/deals/:id/stage', 'sessao'],
  ['POST', '/api/deals/:id/sale', 'sessao'],
  ['GET', '/api/products', 'sessao'],
  ['GET', '/api/activities', 'sessao'],
  ['POST', '/api/clients/:key/activities', 'sessao'],
  ['POST', '/api/clients/:key/cadence', 'sessao'],
  ['PUT', '/api/activities/:id', 'sessao'],
  ['DELETE', '/api/activities/:id', 'sessao']
];
const PUBLIC = new Set(ROUTES.filter(([, , access]) => access === 'publica').map(([m, p]) => `${m} ${p}`));

describe('F1.8 — inventário de rotas confere com o código', () => {
  test('toda rota /api registrada no servidor está no inventário, e vice-versa', () => {
    const files = ['server.ts', 'src/accounts/routes.ts', 'src/accounts/companies-routes.ts', 'src/ops/audit-routes.ts', ...fs.readdirSync('src/crm/routes').map(f => path.join('src/crm/routes', f))];
    const found = new Set();
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      for (const match of source.matchAll(/\b(?:app|router)\.(get|post|put|patch|delete)\(\s*'(\/api[^']*)'/g)) {
        found.add(`${match[1].toUpperCase()} ${match[2]}`);
      }
    }
    const listed = new Set(ROUTES.map(([m, p]) => `${m} ${p}`));
    assert.deepEqual([...found].sort(), [...listed].sort(), 'rota nova precisa entrar no inventário (docs/f18/inventario-autorizacao.md e este teste)');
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
const concrete = route => route.replace(':id', 'qualquer-id');
function socketOutcome(base, headers) {
  return new Promise(resolve => {
    const client = io(base, { transports: ['websocket'], reconnection: false, extraHeaders: headers });
    const done = value => { client.close(); resolve(value); };
    client.on('whatsapp:history', items => done({ ok: true, items }));
    client.on('connect_error', error => done({ ok: false, message: error.message }));
    setTimeout(() => done({ ok: false, message: 'tempo esgotado' }), 5000);
  });
}

describe('F1.8 — matriz de autorização no servidor real (produção, proprietário com TOTP)', () => {
  let srv, workDir, cookie, control, headers;
  const fake = {
    state: async () => json(await fetch(control + '/state', { headers })),
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json())
  };
  const api = (method, route, { body, auth = true, extra = {} } = {}) => fetch(srv.base + route, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { cookie } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-'));
    fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
    // Mesmo preparo do helper para TOTP: registro do último código aceito numa partida anterior.
    fs.writeFileSync(path.join(workDir, 'data', 'owner-totp.json'), JSON.stringify({ lastStep: Math.floor(Date.now() / 30_000) - 10 }));
    const authDir = path.join(workDir, 'baileys');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({
      workDir,
      env: {
        NODE_ENV: 'production', ...OWNER_ENV,
        FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
      }
    });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await ownerLoginBody(srv.base)) });
    assert.equal(login.status, 200);
    cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await until(async () => (await json(await api('GET', '/api/whatsapp/status'))).connected);
    await fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN, id: 'IN1', fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'olá' } }] });
    await until(async () => (await json(await api('GET', '/api/conversations'))).length === 1);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('sem sessão: toda rota não pública responde 401, inclusive rota /api desconhecida', async () => {
    for (const [method, route] of ROUTES) {
      if (PUBLIC.has(`${method} ${route}`)) continue;
      const res = await api(method, concrete(route), { auth: false, body: method === 'GET' ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${route}`);
    }
    assert.equal((await api('GET', '/api/rota-que-nao-existe', { auth: false })).status, 401);
    // Públicas: respondem sem sessão e sem expor estado interno.
    assert.deepEqual(await json(await api('GET', '/api/health', { auth: false })), { ok: true });
    assert.deepEqual(Object.keys(await json(await api('GET', '/api/health/ready', { auth: false }))), ['ready']);
    assert.equal((await api('GET', '/api/auth/options', { auth: false })).status, 200);
  });

  test('sessão inválida ou forjada é recusada como ausente', async () => {
    for (const fakeCookie of ['crm_session=forjado', 'crm_session=', 'outro=1']) {
      const res = await fetch(srv.base + '/api/conversations', { headers: { cookie: fakeCookie } });
      assert.equal(res.status, 401, fakeCookie);
    }
  });

  test('Socket.IO: sem sessão é recusado; com a sessão do proprietário recebe o histórico', async () => {
    const anonymous = await socketOutcome(srv.base, {});
    assert.equal(anonymous.ok, false);
    const forged = await socketOutcome(srv.base, { cookie: 'crm_session=forjado' });
    assert.equal(forged.ok, false);
    const owner = await socketOutcome(srv.base, { cookie });
    assert.equal(owner.ok, true);
    assert.deepEqual(owner.items.map(c => c.id), [PN]);
  });

  test('origem não permitida: Socket.IO recusado e operações que alteram dados dão 403 mesmo com sessão', async () => {
    const evilSocket = await socketOutcome(srv.base, { cookie, Origin: EVIL });
    assert.equal(evilSocket.ok, false);
    const before = await json(await api('GET', '/api/conversations'));
    for (const [method, route, body] of [
      ['POST', `/api/conversations/${encodeURIComponent(PN)}/claim`, {}],
      ['POST', `/api/conversations/${encodeURIComponent(PN)}/status`, { status: 'closed' }],
      ['POST', '/api/messages/send', { jid: PN, to: PHONE, text: 'não deveria sair' }],
      ['PUT', `/api/contacts/${encodeURIComponent(PN)}`, { crmName: 'Trocado' }],
      ['POST', '/api/whatsapp/disconnect', {}],
      ['POST', '/api/users', {}]
    ]) {
      assert.equal((await api(method, route, { body, extra: { Origin: EVIL } })).status, 403, `${method} ${route}`);
    }
    assert.deepEqual(await json(await api('GET', '/api/conversations')), before, 'nada mudou');
    assert.equal((await fake.state()).sockets[0].sent.length, 0, 'nenhuma mensagem enviada');
    assert.equal((await json(await api('GET', '/api/whatsapp/status'))).connected, true);
  });

  test('PR 4: lista de transferência = administrador geral + contas ativas (só id e nome); cadastro antigo 410', async () => {
    const team = await json(await api('GET', '/api/users'));
    assert.deepEqual(team.users.map(u => Object.keys(u).sort()), [['id', 'name']]);
    assert.equal(team.users[0].id, 'owner');
    const create = await api('POST', '/api/users', { body: { name: 'Atendente', email: 'atendente@exemplo.test', password: 'senha-ficticia-123', role: 'agent' } });
    assert.equal(create.status, 410);
    const assignTo = userId => api('POST', `/api/conversations/${encodeURIComponent(PN)}/assign`, { body: { userId } });
    assert.equal((await assignTo('atendente-inexistente')).status, 400);
    const toOwner = await assignTo('owner');
    assert.equal(toOwner.status, 200, 'o administrador geral é destino válido');
    assert.equal((await json(toOwner)).conversation.assignedTo, 'owner');
    const toQueue = await assignTo('');
    assert.equal(toQueue.status, 200);
    const conversation = (await json(toQueue)).conversation;
    assert.deepEqual([conversation.assignedTo, conversation.status], [null, 'queue']);
  });

  test('proprietário: assumir e mudar status persistem em conversation-assignments.json; status inválido 400', async () => {
    const id = encodeURIComponent(PN);
    const claim = await json(await api('POST', `/api/conversations/${id}/claim`, { body: {} }));
    assert.deepEqual([claim.conversation.assignedTo, claim.conversation.status], ['owner', 'in_progress']);
    for (const status of ['waiting', 'closed', 'queue', 'in_progress']) {
      const res = await api('POST', `/api/conversations/${id}/status`, { body: { status } });
      assert.equal(res.status, 200, status);
      assert.equal((await json(res)).conversation.status, status);
      const onDisk = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'conversation-assignments.json'), 'utf8'));
      const record = Array.isArray(onDisk) ? onDisk.find(r => r.conversationId === PN || r.id === PN) : onDisk[PN];
      assert.equal(record?.status, status, `status ${status} gravado no disco`);
    }
    // Qualquer status vale a partir de qualquer outro; a atribuição é mantida ao mudar o status.
    assert.equal((await json(await api('GET', '/api/conversations')))[0].assignedTo, 'owner');
    for (const bad of ['aberto', '', null, 'QUEUE']) {
      assert.equal((await api('POST', `/api/conversations/${id}/status`, { body: { status: bad } })).status, 400, String(bad));
    }
  });

  test('ids inexistentes ou não relacionados não permitem leitura nem envio', async () => {
    for (const action of ['claim', 'assign', 'status']) {
      assert.equal((await api('POST', `/api/conversations/nao-existe/${action}`, { body: { status: 'closed' } })).status, 404, action);
    }
    assert.equal((await api('GET', `/api/media/${randomUUID()}`)).status, 404);
    assert.equal((await api('GET', '/api/media/..%2F..%2Fetc%2Fpasswd')).status, 400);
    assert.equal((await api('GET', '/api/media/nao-e-uuid')).status, 400);
    // Envio para endereço válido que não é conversa do CRM: recusado antes de chegar ao WhatsApp.
    const send = await api('POST', '/api/messages/send', { body: { jid: OTHER_PN, text: 'teste' } });
    assert.equal(send.status, 404);
    const media = await fetch(srv.base + '/api/messages/send-media?jid=' + encodeURIComponent(OTHER_PN), { method: 'POST', headers: { cookie, 'content-type': 'image/png', 'x-file-name': 'a.png' }, body: Buffer.from('png') });
    assert.equal(media.status, 404);
    assert.equal((await api('POST', '/api/messages/send', { body: { jid: 'nao-e-jid', text: 'teste' } })).status, 422);
    assert.equal((await api('POST', '/api/messages/send', { body: { jid: PN, text: '   ' } })).status, 400);
    assert.equal((await fake.state()).sockets[0].sent.length, 0, 'nada foi enviado ao WhatsApp');
  });

  test('proprietário: leitura de contatos, conversas, diagnósticos e envio para a própria conversa', async () => {
    for (const route of ['/api/contacts', '/api/conversations', '/api/storage/status', '/api/health/details', '/api/whatsapp/status', '/api/auth/me']) {
      assert.equal((await api('GET', route)).status, 200, route);
    }
    const sent = await api('POST', '/api/messages/send', { body: { jid: PN, text: 'resposta fictícia' } });
    assert.equal(sent.status, 200);
    assert.deepEqual((await fake.state()).sockets[0].sent.map(s => s.jid), [PN]);
  });

  test('sessão encerrada no logout deixa de valer na API e no Socket.IO', async () => {
    const second = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await ownerLoginBody(srv.base)) });
    const other = (second.headers.get('set-cookie') || '').split(';')[0];
    assert.equal((await fetch(srv.base + '/api/conversations', { headers: { cookie } })).status, 401, 'login novo encerra a sessão anterior');
    await fetch(srv.base + '/api/auth/logout', { method: 'POST', headers: { cookie: other } });
    assert.equal((await fetch(srv.base + '/api/conversations', { headers: { cookie: other } })).status, 401);
    assert.equal((await socketOutcome(srv.base, { cookie: other })).ok, false);
  });
});
