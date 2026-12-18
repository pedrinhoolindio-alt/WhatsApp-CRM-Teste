// Multiempresa, etapa 2: cadastro de empresas e contas presas à sua empresa.
// - Sem data/companies.json existe só a empresa 1; contas antigas (sem companyId) são dela.
// - Só o administrador geral cadastra, renomeia, suspende e reativa (reativar pede a senha).
// - Empresa suspensa: login das contas dela recusado e sessões abertas encerradas na hora.
// - Número de WhatsApp novo escolhe a empresa. Servidor real; dados fictícios.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { CompaniesStore, DEFAULT_COMPANY_ID, parseCompaniesFile } from '../src/accounts/companies-store.ts';
import { UsersStore, MAX_USERS } from '../src/accounts/users-store.ts';
import { accountCompanyName, accountRequest } from '../src/ui/accounts-admin.ts';
import { companyStatusLabel } from '../src/ui/companies-admin.ts';
import { SETTINGS_TABS, visibleSettingsTabs } from '../src/ui/settings-tabs.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'crm-empresas-')); }

describe('cadastro de empresas (arquivo)', () => {
  test('sem arquivo: só a empresa 1, ativa', () => {
    const store = new CompaniesStore(path.join(tmp(), 'companies.json'));
    assert.deepEqual(store.list().map(c => [c.id, c.active]), [[DEFAULT_COMPANY_ID, true]]);
    assert.equal(store.isActive(DEFAULT_COMPANY_ID), true);
    assert.equal(store.isActive('c-0000000000'), false);
  });

  test('cadastrar, renomear, suspender e reativar; grava e relê', () => {
    const file = path.join(tmp(), 'companies.json');
    const store = new CompaniesStore(file);
    const loja = store.add('  Loja   Azul ');
    assert.match(loja.id, /^c-[0-9a-f]{10}$/);
    assert.equal(loja.name, 'Loja Azul');
    assert.throws(() => store.add('loja azul'), { code: 'duplicate' });
    assert.throws(() => store.add('   '), { code: 'invalid' });
    store.rename(loja.id, 'Loja Verde');
    store.setActive(loja.id, false);
    assert.throws(() => store.setActive(DEFAULT_COMPANY_ID, false), { code: 'protected' });
    const again = new CompaniesStore(file);
    assert.deepEqual(again.get(loja.id) && [again.get(loja.id).name, again.get(loja.id).active], ['Loja Verde', false]);
    assert.equal(again.isActive(loja.id), false);
  });

  test('arquivo fora do formato: falha fechada', () => {
    assert.throws(() => parseCompaniesFile({ version: 1, companies: [] }));
    assert.throws(() => parseCompaniesFile({ version: 1, companies: [{ id: '../x', name: 'X', active: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] }));
    const stamp = new Date().toISOString();
    // A empresa 1 precisa existir e estar ativa.
    assert.throws(() => parseCompaniesFile({ version: 1, companies: [{ id: 'empresa-1', name: 'A', active: false, createdAt: stamp, updatedAt: stamp }] }));
    assert.equal(parseCompaniesFile({ version: 1, companies: [{ id: 'empresa-1', name: 'A', active: true, createdAt: stamp, updatedAt: stamp }] }).length, 1);
  });
});

describe('contas presas à empresa (arquivo)', () => {
  test('conta antiga, sem companyId, é da empresa 1 e é regravada com o campo', () => {
    const dir = tmp();
    const file = path.join(dir, 'users.json');
    const store = new UsersStore(file, { ownerEmail: 'dono@exemplo.test' });
    store.create({ email: 'ana@exemplo.test', name: 'Ana', permissions: [] });
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete raw.users[0].companyId;
    fs.writeFileSync(file, JSON.stringify(raw));
    const legacy = new UsersStore(file, { ownerEmail: 'dono@exemplo.test' });
    assert.equal(legacy.list()[0].companyId, DEFAULT_COMPANY_ID);
    legacy.create({ email: 'bia@exemplo.test', name: 'Bia', permissions: [], companyId: 'c-0123456789' });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')).users;
    assert.deepEqual(saved.map(u => u.companyId), [DEFAULT_COMPANY_ID, 'c-0123456789']);
    assert.equal(legacy.list('c-0123456789').length, 1);
    assert.equal(legacy.count(DEFAULT_COMPANY_ID), 1);
  });

  test(`limite de ${MAX_USERS} contas vale por empresa`, () => {
    const store = new UsersStore(path.join(tmp(), 'users.json'), { ownerEmail: 'dono@exemplo.test' });
    for (let i = 0; i < MAX_USERS; i++) store.create({ email: `a${i}@exemplo.test`, name: `A${i}`, permissions: [] });
    assert.throws(() => store.create({ email: 'mais@exemplo.test', name: 'Mais', permissions: [] }), { code: 'limit' });
    store.create({ email: 'outra@exemplo.test', name: 'Outra', permissions: [], companyId: 'c-aaaaaaaaaa' });
    assert.throws(() => store.create({ email: 'x@exemplo.test', name: 'X', permissions: [], companyId: '../x' }), { code: 'invalid' });
  });
});

function client(srv) {
  let cookie = '';
  const api = (method, route, body) => fetch(srv.base + route, {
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

describe('empresas no servidor real', () => {
  let srv, owner, loja, conta;
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = client(srv);
    assert.equal((await owner.login(TEST_OWNER.email, TEST_OWNER.password)).status, 200);
  });
  after(async () => { await srv?.stop(); });

  test('lista inicial: só a empresa principal', async () => {
    const res = await owner.api('GET', '/api/admin/companies');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    assert.deepEqual(body.companies.map(c => [c.id, c.active, c.users, c.lines]), [[DEFAULT_COMPANY_ID, true, 0, 1]]);
  });

  test('cadastrar empresa e conta presa a ela; empresa inexistente é recusada', async () => {
    const created = await owner.api('POST', '/api/admin/companies', { name: 'Clínica Bem Estar' });
    assert.equal(created.status, 201);
    loja = (await json(created)).company;
    assert.match(loja.id, /^c-[0-9a-f]{10}$/);
    assert.equal((await owner.api('POST', '/api/admin/companies', { name: 'clínica bem estar' })).status, 409);

    const bad = await owner.api('POST', '/api/admin/users', { ...CONFIRM, email: 'x@exemplo.test', name: 'X', permissions: ['queue.view'], companyId: 'c-ffffffffff' });
    assert.equal(bad.status, 400);
    const res = await owner.api('POST', '/api/admin/users', { ...CONFIRM, email: 'carla@exemplo.test', name: 'Carla', permissions: ['queue.view'], companyId: loja.id });
    assert.equal(res.status, 201);
    conta = await json(res);
    assert.equal(conta.user.companyId, loja.id);

    const list = await json(await owner.api('GET', '/api/admin/users'));
    assert.deepEqual(list.companies.map(c => c.name), ['Empresa principal', 'Clínica Bem Estar']);
    const companies = await json(await owner.api('GET', '/api/admin/companies'));
    assert.equal(companies.companies.find(c => c.id === loja.id).users, 1);
  });

  test('a conta entra com a empresa na sessão; atendente não gere empresas', async () => {
    const user = client(srv);
    const res = await user.login('carla@exemplo.test', conta.temporaryPassword);
    assert.equal(res.status, 200);
    assert.equal((await json(res)).user.companyId, loja.id);
    assert.equal((await user.api('GET', '/api/admin/companies')).status, 403);
    assert.equal((await user.api('POST', '/api/admin/companies', { name: 'Invasora' })).status, 403);
  });

  test('suspender: sessão aberta cai e o login é recusado; reativar pede a senha', async () => {
    const user = client(srv);
    assert.equal((await user.login('carla@exemplo.test', conta.temporaryPassword)).status, 200);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 200);

    assert.equal((await owner.api('POST', `/api/admin/companies/${DEFAULT_COMPANY_ID}/deactivate`, {})).status, 409);
    const off = await owner.api('POST', `/api/admin/companies/${loja.id}/deactivate`, {});
    assert.equal(off.status, 200);
    assert.equal((await json(off)).company.active, false);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401);
    assert.equal((await client(srv).login('carla@exemplo.test', conta.temporaryPassword)).status, 401);
    // Empresa suspensa não recebe contas nem números novos.
    assert.equal((await owner.api('POST', '/api/admin/users', { ...CONFIRM, email: 'd@exemplo.test', name: 'D', permissions: [], companyId: loja.id })).status, 400);
    assert.equal((await owner.api('POST', '/api/whatsapp/lines', { name: 'Loja', companyId: loja.id })).status, 400);

    assert.equal((await owner.api('POST', `/api/admin/companies/${loja.id}/reactivate`, {})).status, 401);
    const on = await owner.api('POST', `/api/admin/companies/${loja.id}/reactivate`, CONFIRM);
    assert.equal(on.status, 200);
    assert.equal((await client(srv).login('carla@exemplo.test', conta.temporaryPassword)).status, 200);
  });

  test('renomear e auditoria de cada alteração', async () => {
    const res = await owner.api('PUT', `/api/admin/companies/${loja.id}/name`, { name: 'Clínica Nova' });
    assert.equal(res.status, 200);
    const dir = path.join(srv.dataDir, 'audit');
    const events = fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));
    const done = events.filter(e => e.action.startsWith('companies.') && e.phase === 'outcome' && e.result === 'ok').map(e => e.action);
    assert.deepEqual(done, ['companies.create', 'companies.deactivate', 'companies.reactivate', 'companies.rename']);
    const created = events.find(e => e.action === 'accounts.create' && e.phase === 'outcome' && e.result === 'ok');
    assert.equal(created.details.companyId, loja.id);
    const saved = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'companies.json'), 'utf8'));
    assert.deepEqual(saved.companies.map(c => c.name), ['Empresa principal', 'Clínica Nova']);
  });

  test('número de WhatsApp novo fica com a empresa escolhida', async () => {
    const res = await owner.api('POST', '/api/whatsapp/lines', { name: 'Recepção', companyId: loja.id });
    assert.equal(res.status, 201);
    const line = (await json(res)).line;
    assert.equal(line.companyId, loja.id);
    assert.equal(line.companyName, 'Clínica Nova');
    await owner.api('DELETE', `/api/whatsapp/lines/${line.id}`);
  });
});

describe('tela de empresas', () => {
  test('aba Empresas só para o administrador, antes de Equipe e acessos', () => {
    const ids = SETTINGS_TABS.map(tab => tab.id);
    assert.equal(ids.indexOf('companies') + 2, ids.indexOf('team'));
    assert.equal(ids.indexOf('brand') + 1, ids.indexOf('team'));
    assert.ok(!visibleSettingsTabs(false).some(tab => tab.id === 'companies'));
  });

  test('textos e pedido de criação com empresa', () => {
    assert.equal(companyStatusLabel({ active: false }), 'Suspensa');
    const companies = [{ id: 'empresa-1', name: 'Principal' }, { id: 'c-0123456789', name: 'Loja' }];
    assert.equal(accountCompanyName({ companyId: 'c-0123456789' }, companies), 'Loja');
    assert.equal(accountCompanyName({}, companies), 'Principal');
    assert.equal(accountCompanyName({ companyId: 'c-0123456789' }, companies.slice(0, 1)), '');
    assert.equal(accountRequest('create', { email: 'a@b.test', name: 'A', permissions: [], companyId: 'c-0123456789' }).body.companyId, 'c-0123456789');
    assert.ok(!('companyId' in accountRequest('create', { email: 'a@b.test', name: 'A', permissions: [] }).body));
  });

  test('seletor de empresa em uso no topo, só para o administrador geral', () => {
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(app, /generalAdmin && <CompanySwitcher/);
    const switcher = fs.readFileSync('src/ui/CompanySwitcher.tsx', 'utf8');
    assert.match(switcher, /\/api\/auth\/company/);
    assert.match(switcher, /companies\.length < 2\) return null/);
  });

  test('a página de Configurações usa CompaniesAdmin', () => {
    const source = fs.readFileSync('src/ui/SettingsPage.tsx', 'utf8');
    assert.match(source, /<CompaniesAdmin\/>/);
  });
});
