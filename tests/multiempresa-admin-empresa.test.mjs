// Multiempresa: administrador da empresa e cara própria (nome e logo).
// O administrador da empresa cadastra os atendentes e configura SÓ a empresa dele. Não vê nem
// altera nada da empresa 1, não usa o que vale para o CRM inteiro (empresas, auditoria,
// diagnóstico, horário dos alertas) e não promove ninguém a administrador. Servidor real;
// dados fictícios.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { GENERAL_ADMIN_ONLY_ROUTES, ROUTE_CONTRACT } from '../src/domain/access-contract.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const OWNER_CONFIRM = { confirmPassword: TEST_OWNER.password };
const SECRET = 'SEGREDO-EMPRESA-UM';
const PHONE = '5585933334444';
const JID = PHONE + '@s.whatsapp.net';
const ADMIN_PASSWORD = 'Montanha-Verde-Correnteza-77';
const AGENT_PASSWORD = 'Floresta-Clara-Travessia-51';
const AT = '2026-12-01T12:00:00.000Z';
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function seedLegacy(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(dataDir, name), JSON.stringify(value));
  write('conversations.json', [{ id: JID, name: `Cliente ${SECRET}`, phone: PHONE, lastMessage: `oi ${SECRET}`, time: '09:00', unread: 1,
    messages: [{ id: 'M1', fromMe: false, text: `mensagem ${SECRET}`, time: '09:00', at: AT }] }]);
  write('welcome.json', { enabled: true, text: `Boas-vindas ${SECRET}` });
  write('knowledge.json', { types: ['Produto'], products: [{ id: 'p1', name: `Produto ${SECRET}`, type: 'Produto', price: 'R$ 10', active: true }], notes: `notas ${SECRET}` });
}

function client(base) {
  let cookie = '';
  const api = (method, route, body) => fetch(base + route, {
    method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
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

async function firstAccess(base, email, temporary, password) {
  const c = client(base);
  assert.equal((await c.login(email, temporary)).status, 200);
  assert.equal((await c.api('POST', '/api/auth/change-password', { currentPassword: temporary, newPassword: password })).status, 200);
  assert.equal((await c.login(email, password)).status, 200);
  return c;
}

describe('administrador da empresa', () => {
  let srv, owner, adminB, agentB, companyB, legacyAgent, dataDir;
  before(async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-admin-empresa-'));
    dataDir = path.join(workDir, 'data');
    seedLegacy(dataDir);
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = client(srv.base);
    assert.equal((await owner.login(TEST_OWNER.email, TEST_OWNER.password)).status, 200);
    legacyAgent = (await json(await owner.api('POST', '/api/admin/users', { ...OWNER_CONFIRM, email: 'velho@um.test', name: 'Atendente Um', permissions: ['queue.view'] }))).user;
    companyB = (await json(await owner.api('POST', '/api/admin/companies', { name: 'Loja Bela' }))).company;
  });
  after(async () => { await srv?.stop(); });

  test('o administrador geral cria o administrador da empresa', async () => {
    const created = await json(await owner.api('POST', '/api/admin/users', { ...OWNER_CONFIRM, email: 'bia@loja.test', name: 'Bia Gerente', permissions: [], companyId: companyB.id, companyAdmin: true }));
    assert.equal(created.user.companyAdmin, true);
    assert.equal(created.user.companyId, companyB.id);
    adminB = await firstAccess(srv.base, 'bia@loja.test', created.temporaryPassword, ADMIN_PASSWORD);
    const me = (await json(await adminB.api('GET', '/api/auth/me'))).user;
    assert.equal(me.role, 'admin');
    assert.equal(me.kind, 'user');
    assert.equal(me.companyAdmin, true);
  });

  test('cadastra atendente só na própria empresa, confirmando com a própria senha', async () => {
    assert.equal((await adminB.api('POST', '/api/admin/users', { email: 'caio@loja.test', name: 'Caio', permissions: ['queue.view'] })).status, 401, 'sem confirmação');
    const wrong = await adminB.api('POST', '/api/admin/users', { confirmPassword: 'errada-errada', email: 'caio@loja.test', name: 'Caio', permissions: ['queue.view'] });
    assert.equal(wrong.status, 401);
    const other = await adminB.api('POST', '/api/admin/users', { confirmPassword: ADMIN_PASSWORD, email: 'x@loja.test', name: 'X', permissions: [], companyId: 'empresa-1' });
    assert.equal(other.status, 400, 'não cadastra na empresa 1');
    const promote = await adminB.api('POST', '/api/admin/users', { confirmPassword: ADMIN_PASSWORD, email: 'y@loja.test', name: 'Y', permissions: [], companyAdmin: true });
    assert.equal(promote.status, 400, 'não cria outro administrador da empresa');
    const created = await adminB.api('POST', '/api/admin/users', { confirmPassword: ADMIN_PASSWORD, email: 'caio@loja.test', name: 'Caio', permissions: ['queue.view', 'queue.claim'] });
    assert.equal(created.status, 201);
    const body = await json(created);
    assert.equal(body.user.companyId, companyB.id);
    assert.equal(body.user.companyAdmin, false);
    agentB = await firstAccess(srv.base, 'caio@loja.test', body.temporaryPassword, AGENT_PASSWORD);
  });

  test('vê e altera só as contas comuns da própria empresa', async () => {
    const list = await json(await adminB.api('GET', '/api/admin/users'));
    assert.equal(list.manager, 'company');
    assert.deepEqual(list.users.map(u => u.email).sort(), ['bia@loja.test', 'caio@loja.test']);
    assert.deepEqual(list.companies.map(c => c.id), [companyB.id]);
    const caio = list.users.find(u => u.email === 'caio@loja.test');
    const bia = list.users.find(u => u.email === 'bia@loja.test');
    assert.equal((await adminB.api('PUT', `/api/admin/users/${caio.id}/name`, { name: 'Caio Souza' })).status, 200);
    assert.equal((await adminB.api('PUT', `/api/admin/users/${legacyAgent.id}/name`, { name: 'invadido' })).status, 404, 'conta da empresa 1 não existe para ele');
    assert.equal((await adminB.api('POST', `/api/admin/users/${legacyAgent.id}/deactivate`)).status, 404);
    assert.equal((await adminB.api('POST', `/api/admin/users/${bia.id}/deactivate`)).status, 403, 'a própria conta é com o administrador geral');
    assert.equal((await adminB.api('PUT', `/api/admin/users/${caio.id}/company-admin`, { confirmPassword: ADMIN_PASSWORD, companyAdmin: true })).status, 403, 'não promove ninguém');
    const ownerView = await json(await owner.api('GET', '/api/admin/users'));
    assert.equal(ownerView.users.find(u => u.id === legacyAgent.id).name, 'Atendente Um');
  });

  test('rotas que valem para o CRM inteiro são recusadas', async () => {
    for (const key of GENERAL_ADMIN_ONLY_ROUTES) {
      assert.ok(ROUTE_CONTRACT[key], `${key} está no contrato`);
      const [method, route] = key.split(' ');
      const res = await adminB.api(method, route.replace(':id', companyB.id), method === 'GET' ? undefined : { confirmPassword: ADMIN_PASSWORD, companyId: 'empresa-1', name: 'x', companyAdmin: true });
      assert.ok([403, 404].includes(res.status), `${key} respondeu ${res.status}`);
    }
  });

  test('nenhuma rota de leitura mostra dado da empresa 1', async () => {
    for (const key of Object.keys(ROUTE_CONTRACT).filter(k => k.startsWith('GET '))) {
      const route = key.slice(4).replace(':id', encodeURIComponent(JID));
      const body = await (await adminB.api('GET', route)).text();
      assert.ok(!body.includes(SECRET), `${route} mostrou dado da empresa 1`);
      assert.ok(!body.includes(PHONE), `${route} mostrou telefone da empresa 1`);
      assert.ok(!body.includes('velho@um.test'), `${route} mostrou conta da empresa 1`);
    }
  });

  test('números de WhatsApp: só os da própria empresa', async () => {
    const all = (await json(await owner.api('GET', '/api/whatsapp/lines'))).lines;
    const mine = (await json(await adminB.api('GET', '/api/whatsapp/lines'))).lines;
    assert.ok(mine.every(line => line.companyId === companyB.id));
    for (const line of all.filter(item => item.companyId !== companyB.id)) {
      assert.equal((await adminB.api('PATCH', `/api/whatsapp/lines/${line.id}`, { name: 'invadido' })).status, 404);
      assert.equal((await adminB.api('POST', `/api/whatsapp/lines/${line.id}/off`)).status, 404);
      assert.equal((await adminB.api('DELETE', `/api/whatsapp/lines/${line.id}`)).status, 404);
    }
    assert.equal((await adminB.api('POST', '/api/whatsapp/lines', { name: 'Vendas', companyId: 'empresa-1' })).status, 400);
  });

  test('configura a própria empresa sem tocar na empresa 1', async () => {
    assert.equal((await adminB.api('PUT', '/api/admin/welcome', { enabled: true, text: 'Olá da Loja Bela' })).status, 200);
    assert.equal((await json(await adminB.api('GET', '/api/admin/welcome'))).text, 'Olá da Loja Bela');
    assert.equal((await json(await owner.api('GET', '/api/admin/welcome'))).text, `Boas-vindas ${SECRET}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'welcome.json'), 'utf8')).text, `Boas-vindas ${SECRET}`);
  });

  test('nome e logo da empresa: o administrador muda, a equipe vê, a empresa 1 não muda', async () => {
    assert.equal((await agentB.api('PUT', '/api/admin/company', { name: 'Tentativa' })).status, 403, 'atendente não muda');
    assert.equal((await adminB.api('PUT', '/api/admin/company', { logo: 'data:text/html;base64,PHNjcmlwdD4=' })).status, 400, 'só imagem');
    assert.equal((await adminB.api('PUT', '/api/admin/company', { logo: 'data:image/png;base64,' + 'A'.repeat(300_000) })).status, 400, 'até 200 KB');
    const saved = await adminB.api('PUT', '/api/admin/company', { name: 'Loja Bela Moda', logo: LOGO });
    assert.equal(saved.status, 200);
    assert.ok(!JSON.stringify(await json(saved)).includes('base64'), 'a lista de empresas não carrega a imagem');
    assert.deepEqual((await json(await agentB.api('GET', '/api/company'))).company, { id: companyB.id, name: 'Loja Bela Moda', logo: LOGO });
    assert.deepEqual((await json(await owner.api('GET', '/api/company'))).company, { id: 'empresa-1', name: 'Empresa principal', logo: null });
    assert.equal((await adminB.api('PUT', '/api/admin/company', { logo: null })).status, 200);
    assert.equal((await json(await agentB.api('GET', '/api/company'))).company.logo, null);
  });

  test('o administrador geral tira o acesso de administrador: a sessão cai e volta como conta comum', async () => {
    const bia = (await json(await owner.api('GET', '/api/admin/users'))).users.find(u => u.email === 'bia@loja.test');
    assert.equal((await owner.api('PUT', `/api/admin/users/${bia.id}/company-admin`, { companyAdmin: false })).status, 401, 'pede confirmação');
    const res = await owner.api('PUT', `/api/admin/users/${bia.id}/company-admin`, { ...OWNER_CONFIRM, companyAdmin: false });
    assert.equal(res.status, 200);
    assert.equal((await json(res)).user.companyAdmin, false);
    assert.equal((await adminB.api('GET', '/api/admin/users')).status, 401, 'sessão encerrada');
    const again = client(srv.base);
    assert.equal((await again.login('bia@loja.test', ADMIN_PASSWORD)).status, 200);
    assert.equal((await again.api('GET', '/api/admin/users')).status, 403);
    assert.equal((await json(await again.api('GET', '/api/auth/me'))).user.role, 'agent');
  });
});
