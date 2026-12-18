// Multiempresa, etapa 3a: conversas, contatos, envio e transferência separados por empresa.
// Servidor real com o dublê do Baileys; números e nomes fictícios.
// O mesmo cliente fala com o número da empresa 1 e com o da empresa B: viram duas conversas,
// cada empresa só vê a sua e cada resposta sai pelo número da própria empresa.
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
import { companyOfId, jidOf, scopedId } from '../src/crm/company-scope.ts';

const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };
const CLIENT = '5585988887777@s.whatsapp.net';
const NEW_PASSWORD = 'Horizonte-Azul-Ventania-42';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
async function until(check, ms = 6000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}
function client(base) {
  let cookie = '';
  const api = (method, route, body) => fetch(base + route, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return {
    api,
    async login(email, password) {
      const res = await api('POST', '/api/auth/login', { email, password });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return res;
    }
  };
}
function incoming(jid, id, text) {
  return { type: 'notify', messages: [{ key: { remoteJid: jid, fromMe: false, id }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] };
}

test('id com a empresa: empresa 1 fica igual; as outras levam a marca', () => {
  assert.equal(scopedId(CLIENT, 'empresa-1'), CLIENT);
  assert.equal(scopedId(CLIENT, 'c-0123456789'), CLIENT + '#c-0123456789');
  assert.equal(scopedId(CLIENT + '#c-0123456789', 'c-aaaaaaaaaa'), CLIENT + '#c-aaaaaaaaaa');
  assert.equal(jidOf(CLIENT + '#c-0123456789'), CLIENT);
  assert.equal(companyOfId(CLIENT), 'empresa-1');
  assert.equal(companyOfId(CLIENT + '#c-0123456789'), 'c-0123456789');
  assert.equal(companyOfId(CLIENT + '#../x'), '', 'marca inválida não é de empresa nenhuma');
});

describe('dados separados por empresa (servidor real)', () => {
  let srv, owner, emit, state, stop, companyB, lineB, agentB;
  before(async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-multi-'));
    const authDir = path.join(workDir, 'baileys');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000001:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({ workDir, env: {
      NODE_ENV: 'test', ...NO_TOTP,
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
    } });
    const control = `http://127.0.0.1:${controlPort}`;
    const headers = { 'x-fake-token': token };
    state = async () => json(await fetch(control + '/state', { headers }));
    emit = (socket, event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket, event, data }) }).then(r => r.json());
    stop = async () => { try { await fetch(control + '/shutdown', { method: 'POST', headers }); } catch {} await srv.stop(); };

    owner = client(srv.base);
    assert.equal((await owner.login(TEST_OWNER.email, TEST_OWNER.password)).status, 200);
    await until(async () => (await state()).sockets.length === 1);
    await emit(1, 'connection.update', { connection: 'open' });

    companyB = (await json(await owner.api('POST', '/api/admin/companies', { name: 'Loja B' }))).company;
    lineB = (await json(await owner.api('POST', '/api/whatsapp/lines', { name: 'Loja B', companyId: companyB.id }))).line;
    await until(async () => (await state()).sockets.length === 2);
    fs.writeFileSync(path.join(authDir + '-numeros', lineB.id, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000002:3@s.whatsapp.net' } }));
    await emit(2, 'connection.update', { connection: 'open' });

    const created = await json(await owner.api('POST', '/api/admin/users', { ...CONFIRM, email: 'bia@lojab.test', name: 'Bia Loja B', permissions: ['queue.view', 'queue.claim'], companyId: companyB.id }));
    agentB = client(srv.base);
    assert.equal((await agentB.login('bia@lojab.test', created.temporaryPassword)).status, 200);
    assert.equal((await agentB.api('POST', '/api/auth/change-password', { currentPassword: created.temporaryPassword, newPassword: NEW_PASSWORD })).status, 200);
    assert.equal((await agentB.login('bia@lojab.test', NEW_PASSWORD)).status, 200);

    // O mesmo cliente escreve para as duas empresas.
    await emit(1, 'messages.upsert', incoming(CLIENT, 'E1', 'oi empresa um'));
    await emit(2, 'messages.upsert', incoming(CLIENT, 'B1', 'oi loja b'));
    await until(async () => (await json(await owner.api('GET', '/api/conversations'))).length === 1);
    await sleep(200);
  });
  after(async () => { await stop?.(); });

  test('duas conversas: cada empresa vê só a sua', async () => {
    const mine = await json(await owner.api('GET', '/api/conversations'));
    assert.deepEqual(mine.map(c => c.id), [CLIENT]);
    assert.deepEqual(mine[0].messages.map(m => m.text), ['oi empresa um']);

    // Atendente da empresa B: só a prévia da fila da B (sem texto nem telefone da empresa 1).
    const theirs = await json(await agentB.api('GET', '/api/conversations'));
    assert.equal(theirs.length, 1);
    assert.ok(!JSON.stringify(theirs).includes('oi empresa um'));

    // Administrador geral troca para a empresa B: vê a conversa da B, não a da empresa 1.
    assert.equal((await owner.api('POST', '/api/auth/company', { companyId: companyB.id })).status, 200);
    const inB = await json(await owner.api('GET', '/api/conversations'));
    assert.deepEqual(inB.map(c => c.id), [scopedId(CLIENT, companyB.id)]);
    assert.deepEqual(inB[0].messages.map(m => m.text), ['oi loja b']);
    assert.equal(inB[0].lineId, lineB.id);
    assert.equal((await owner.api('POST', '/api/auth/company', { companyId: 'c-ffffffffff' })).status, 404);
    assert.equal((await agentB.api('POST', '/api/auth/company', { companyId: 'empresa-1' })).status, 403);
  });

  test('resposta sai pelo número da empresa em uso; nunca pelo da outra', async () => {
    const before = (await state()).sockets.map(s => s.sent.length);
    // Ainda na empresa B: o endereço "puro" do cliente vira a conversa da B.
    assert.equal((await owner.api('POST', '/api/messages/send', { jid: CLIENT, to: '5585988887777', text: 'resposta da loja b' })).status, 200);
    let sockets = (await state()).sockets;
    assert.equal(sockets[0].sent.length, before[0], 'nada saiu pelo número da empresa 1');
    assert.deepEqual(sockets[1].sent.slice(before[1]).map(s => s.jid), [CLIENT]);

    assert.equal((await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' })).status, 200);
    assert.equal((await owner.api('POST', '/api/messages/send', { jid: scopedId(CLIENT, companyB.id), to: '5585988887777', text: 'resposta da empresa 1' })).status, 200);
    sockets = (await state()).sockets;
    assert.deepEqual(sockets[0].sent.slice(before[0]).map(s => s.jid), [CLIENT], 'id de outra empresa vira a conversa da empresa em uso');
    assert.equal(sockets[1].sent.length, before[1] + 1);
    const mine = await json(await owner.api('GET', '/api/conversations'));
    assert.ok(!JSON.stringify(mine).includes('resposta da loja b'));
  });

  test('contatos, nomes dos números e lista de transferência só da própria empresa', async () => {
    const contacts = await json(await owner.api('GET', '/api/contacts'));
    assert.ok(contacts.length >= 1 && contacts.every(c => companyOfId(c.id) === 'empresa-1'));
    const names = (await json(await owner.api('GET', '/api/whatsapp/line-names'))).lines.map(l => l.id);
    assert.deepEqual(names, ['principal']);
    const namesB = (await json(await agentB.api('GET', '/api/whatsapp/line-names'))).lines.map(l => l.id);
    assert.deepEqual(namesB, [lineB.id]);
    const team = (await json(await owner.api('GET', '/api/users'))).users.map(u => u.name);
    assert.ok(!team.includes('Bia Loja B'), 'atendente da B não aparece para transferir na empresa 1');
  });

  test('transferir conversa da empresa 1 para atendente da B é recusado', async () => {
    const bia = (await json(await owner.api('GET', '/api/admin/users'))).users.find(u => u.email === 'bia@lojab.test');
    const res = await owner.api('POST', `/api/conversations/${encodeURIComponent(CLIENT)}/assign`, { userId: bia.id });
    assert.equal(res.status, 400);
  });
  test('negócios e atividades: cada empresa vê só os seus', async () => {
    await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' });
    const deal = (await json(await owner.api('POST', '/api/deals', { name: 'Cliente da empresa 1', phone: '5585988887777', origin: 'whatsapp' }))).deal;
    assert.equal(deal.companyId, undefined, 'empresa 1 grava como sempre');
    const note = await owner.api('POST', '/api/clients/5585988887777/activities', { kind: 'note', title: 'Nota', body: 'anotação da empresa 1' });
    assert.equal(note.status, 201);

    await owner.api('POST', '/api/auth/company', { companyId: companyB.id });
    const dealsB = (await json(await owner.api('GET', '/api/deals'))).deals;
    assert.ok(!dealsB.some(d => d.id === deal.id), 'negócio da empresa 1 não aparece na B');
    assert.equal((await owner.api('PUT', `/api/deals/${deal.id}`, { version: deal.version, name: 'invadido' })).status, 404);
    const actsB = (await json(await owner.api('GET', '/api/activities?client=5585988887777'))).activities;
    assert.ok(!JSON.stringify(actsB).includes('anotação da empresa 1'));
    const dealB = (await json(await owner.api('POST', '/api/deals', { name: 'Cliente da loja B', phone: '5585988887777', origin: 'whatsapp' }))).deal;
    assert.equal(dealB.companyId, companyB.id);
    // Nota da B não pode ser ligada a negócio da empresa 1.
    assert.equal((await owner.api('POST', '/api/clients/5585988887777/activities', { kind: 'note', title: 'Nota', body: 'x', dealId: deal.id })).status, 404);

    await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' });
    const deals1 = (await json(await owner.api('GET', '/api/deals'))).deals;
    assert.ok(deals1.some(d => d.id === deal.id) && !deals1.some(d => d.id === dealB.id));
  });
  test('boas-vindas, menu, base da IA e espera pelo cliente: cada empresa tem os seus', async () => {
    await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' });
    assert.equal((await owner.api('PUT', '/api/admin/welcome', { enabled: true, text: 'Bem-vindo à empresa 1' })).status, 200);
    assert.equal((await owner.api('PUT', '/api/admin/customer-wait', { followUpMinutes: 30, closeMinutes: 60 })).status, 200);
    await owner.api('POST', '/api/auth/company', { companyId: companyB.id });
    const welcomeB = await json(await owner.api('GET', '/api/admin/welcome'));
    assert.equal(welcomeB.enabled, false, 'empresa nova começa com o padrão, não com o texto de outra');
    assert.equal((await owner.api('PUT', '/api/admin/welcome', { enabled: true, text: 'Olá, aqui é a Loja B' })).status, 200);
    assert.deepEqual(await json(await owner.api('GET', '/api/admin/customer-wait')), { followUpMinutes: 120, closeMinutes: 1440 });
    assert.ok(fs.existsSync(path.join(srv.dataDir, 'empresas', companyB.id, 'welcome.json')));
    await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' });
    assert.equal((await json(await owner.api('GET', '/api/admin/welcome'))).text, 'Bem-vindo à empresa 1');
    assert.equal(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'welcome.json'), 'utf8')).text, 'Bem-vindo à empresa 1', 'empresa 1 segue no arquivo de sempre');

    // Cliente novo escreve para a Loja B: a boas-vindas que sai é a da Loja B, pelo número da B.
    const before = (await state()).sockets.map(s => s.sent.length);
    await emit(2, 'messages.upsert', incoming('5585977776666@s.whatsapp.net', 'B2', 'olá'));
    const sent = await until(async () => { const list = (await state()).sockets[1].sent; return list.length > before[1] && list; });
    assert.equal(sent.at(-1).jid, '5585977776666@s.whatsapp.net');
    assert.equal((await state()).sockets[0].sent.length, before[0]);
    await owner.api('POST', '/api/auth/company', { companyId: companyB.id });
    const conv = await until(async () => (await json(await owner.api('GET', '/api/conversations'))).find(c => c.phone === '5585977776666' && c.messages.some(m => m.fromMe)));
    assert.match(conv.messages.find(m => m.fromMe).text, /Loja B/);
    await owner.api('POST', '/api/auth/company', { companyId: 'empresa-1' });
  });
});
