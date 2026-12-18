// F1.8 — PR 2b do plano do ADR-002: gestão das contas pelo administrador geral em
// /api/admin/users, com confirmação de senha (e TOTP em produção) e auditoria com intenção e
// resultado. As contas ainda não fazem login. Servidor real; dados fictícios.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER, ownerLoginBody, nextOwnerCode } from './helpers/owner.mjs';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };

function client(srv) {
  let cookie = '';
  const api = (method, route, body) => fetch(srv.base + route, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return {
    api,
    async login(body) {
      const res = await api('POST', '/api/auth/login', body);
      assert.equal(res.status, 200);
      cookie = res.headers.get('set-cookie').split(';')[0];
    },
    logout() { cookie = ''; }
  };
}

function auditLines(dataDir) {
  const dir = path.join(dataDir, 'audit');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));
}

describe('gestão de contas (servidor sem TOTP, senha de confirmação)', () => {
  let srv, c, dataDir;
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'test', ...NO_TOTP } });
    dataDir = srv.dataDir;
    c = client(srv);
    await c.login({ email: TEST_OWNER.email, password: TEST_OWNER.password });
  });
  after(async () => { await srv?.stop(); });

  test('sem sessão: 401 em todas as rotas de gestão', async () => {
    const anon = client(srv);
    for (const [m, r] of [['GET', '/api/admin/users'], ['POST', '/api/admin/users'], ['PUT', '/api/admin/users/x/name'], ['PUT', '/api/admin/users/x/permissions'], ['POST', '/api/admin/users/x/deactivate'], ['POST', '/api/admin/users/x/reactivate'], ['POST', '/api/admin/users/x/reset-password']]) {
      assert.equal((await anon.api(m, r, m === 'GET' ? undefined : {})).status, 401, `${m} ${r}`);
    }
  });

  test('lista vazia com catálogo de caixas e modelos; sem cache', async () => {
    const res = await c.api('GET', '/api/admin/users');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    assert.deepEqual(body.users, []);
    assert.equal(body.limit, 20);
    assert.equal(body.temporaryPasswordHours, 24);
    assert.equal(body.permissions.length, 11, 'sem Ver relatórios: relatórios são só do administrador geral');
    assert.deepEqual(body.permissions.find(p => p.code === 'queue.claim'), { code: 'queue.claim', label: 'Assumir conversas da fila', requires: 'queue.view' });
    assert.deepEqual(body.templates.atendente, ['queue.view', 'queue.claim']);
  });

  test('criar exige confirmação; senha errada = 401, nada gravado, recusa auditada', async () => {
    const without = await c.api('POST', '/api/admin/users', { email: 'ana@exemplo.com', name: 'Ana', permissions: [] });
    assert.equal(without.status, 401);
    const wrong = await c.api('POST', '/api/admin/users', { email: 'ana@exemplo.com', name: 'Ana', permissions: [], confirmPassword: 'errada-errada-123' });
    assert.equal(wrong.status, 401);
    assert.ok(!fs.existsSync(path.join(dataDir, 'users.json')));
    const denied = auditLines(dataDir).filter(e => e.action === 'accounts.reauth');
    assert.equal(denied.length, 2);
    assert.ok(denied.every(e => e.phase === 'outcome' && e.result === 'denied' && e.details.code === 'accounts.create'));
  });

  let anaId, firstTemp;
  test('criar com confirmação: 201, senha temporária só na resposta, auditoria intenção + resultado', async () => {
    const res = await c.api('POST', '/api/admin/users', { email: 'Ana@Exemplo.com', name: 'Ana Lima', permissions: ['queue.view', 'queue.claim'], ...CONFIRM });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    anaId = body.user.id;
    firstTemp = body.temporaryPassword;
    assert.equal(body.user.email, 'ana@exemplo.com');
    assert.equal(body.user.mustChangePassword, true);
    assert.equal('passwordHash' in body.user, false);
    assert.equal(firstTemp.length, 16);
    const list = await json(await c.api('GET', '/api/admin/users'));
    assert.equal(list.users.length, 1);
    assert.ok(!JSON.stringify(list).includes(firstTemp));
    const events = auditLines(dataDir).filter(e => e.action === 'accounts.create');
    assert.deepEqual(events.map(e => [e.phase, e.result]), [['intent', 'pending'], ['outcome', 'ok']]);
    assert.equal(events[0].requestId, events[1].requestId);
    assert.equal(events[1].target.id, anaId);
    assert.deepEqual(events[1].actor, { id: 'owner', kind: 'admin' });
    assert.deepEqual(events[1].details, { permissionsAfter: ['queue.view', 'queue.claim'], companyId: 'empresa-1', companyAdmin: false });
    const raw = fs.readdirSync(path.join(dataDir, 'audit')).map(f => fs.readFileSync(path.join(dataDir, 'audit', f), 'utf8')).join('');
    for (const secret of [firstTemp, TEST_OWNER.password, 'scrypt:', 'confirmPassword']) assert.ok(!raw.includes(secret), secret);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(dataDir, 'audit')).mode & 0o777, 0o700);
      for (const f of fs.readdirSync(path.join(dataDir, 'audit'))) assert.equal(fs.statSync(path.join(dataDir, 'audit', f)).mode & 0o777, 0o600);
      assert.match(fs.readdirSync(path.join(dataDir, 'audit'))[0], /^audit-\d{4}-\d{2}\.log$/);
    }
  });

  test('erros de cadastro: repetido 409, e-mail do administrador 409, caixa sem dependência 400, auditados como error', async () => {
    const dup = await c.api('POST', '/api/admin/users', { email: 'ana@exemplo.com', name: 'Outra', permissions: [], ...CONFIRM });
    assert.equal(dup.status, 409);
    const owner = await c.api('POST', '/api/admin/users', { email: TEST_OWNER.email, name: 'Dono', permissions: [], ...CONFIRM });
    assert.equal(owner.status, 409);
    const perm = await c.api('POST', '/api/admin/users', { email: 'b@exemplo.com', name: 'B', permissions: ['queue.claim'], ...CONFIRM });
    assert.equal(perm.status, 400);
    assert.match((await json(perm)).error, /exige/);
    const admin = await c.api('POST', '/api/admin/users', { email: 'b@exemplo.com', name: 'B', permissions: ['accounts.manage'], ...CONFIRM });
    assert.equal(admin.status, 400);
    const errors = auditLines(dataDir).filter(e => e.action === 'accounts.create' && e.result === 'error').map(e => e.details.code);
    assert.deepEqual(errors, ['duplicate', 'owner_email', 'invalid_permissions', 'invalid_permissions']);
  });

  test('permissões: confirmação obrigatória, antes/depois na auditoria, credentialVersion sobe', async () => {
    assert.equal((await c.api('PUT', `/api/admin/users/${anaId}/permissions`, { permissions: ['alerts.view_all'] })).status, 401);
    const res = await c.api('PUT', `/api/admin/users/${anaId}/permissions`, { permissions: ['alerts.view_all'], ...CONFIRM });
    assert.equal(res.status, 200);
    const { user } = await json(res);
    assert.deepEqual(user.permissions, ['alerts.view_all']);
    assert.equal(user.credentialVersion, 2);
    const outcome = auditLines(dataDir).filter(e => e.action === 'accounts.permissions' && e.phase === 'outcome').at(-1);
    assert.deepEqual(outcome.details, { permissionsBefore: ['queue.view', 'queue.claim'], permissionsAfter: ['alerts.view_all'], credentialVersion: 2 });
  });

  test('renomear e desativar sem confirmação; reativar e nova senha com confirmação', async () => {
    assert.equal((await json(await c.api('PUT', `/api/admin/users/${anaId}/name`, { name: 'Ana L.' }))).user.name, 'Ana L.');
    const off = await json(await c.api('POST', `/api/admin/users/${anaId}/deactivate`, {}));
    assert.equal(off.user.active, false);
    assert.equal((await c.api('POST', `/api/admin/users/${anaId}/reactivate`, {})).status, 401);
    assert.equal((await json(await c.api('POST', `/api/admin/users/${anaId}/reactivate`, CONFIRM))).user.active, true);
    assert.equal((await c.api('POST', `/api/admin/users/${anaId}/reset-password`, {})).status, 401);
    const reset = await json(await c.api('POST', `/api/admin/users/${anaId}/reset-password`, CONFIRM));
    assert.notEqual(reset.temporaryPassword, firstTemp);
    assert.equal(reset.user.credentialVersion, 5);
    const actions = auditLines(dataDir).filter(e => e.phase === 'outcome' && e.result === 'ok').map(e => e.action);
    for (const a of ['accounts.rename', 'accounts.deactivate', 'accounts.reactivate', 'accounts.reset_password']) assert.ok(actions.includes(a), a);
    assert.ok(!JSON.stringify(auditLines(dataDir)).includes(reset.temporaryPassword));
  });

  test('conta inexistente 404; nome inválido 400', async () => {
    assert.equal((await c.api('POST', '/api/admin/users/u_0000000000000000/deactivate', {})).status, 404);
    assert.equal((await c.api('PUT', `/api/admin/users/${anaId}/name`, { name: '' })).status, 400);
  });

  test('lista de transferência só com id e nome; senha temporária antiga (já redefinida) não entra', async () => {
    const team = (await json(await c.api('GET', '/api/users'))).users;
    assert.equal(team[0].id, 'owner');
    for (const member of team) assert.deepEqual(Object.keys(member).sort(), ['id', 'name']);
    const users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8')).users;
    assert.equal(users.length, 1);
    const anon = client(srv);
    const res = await anon.api('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: firstTemp });
    assert.equal(res.status, 401);
  });

  test('sem auditoria, nada muda: 503 e conta intacta', async () => {
    const auditDir = path.join(dataDir, 'audit');
    const files = fs.readdirSync(auditDir);
    // Torna o diretório da auditoria impossível de gravar: troca por um arquivo comum.
    fs.renameSync(auditDir, auditDir + '.bak');
    fs.writeFileSync(auditDir, 'bloqueado');
    try {
      const res = await c.api('POST', `/api/admin/users/${anaId}/deactivate`, {});
      assert.equal(res.status, 503);
      assert.match((await json(res)).error, /Nada foi alterado/);
      assert.equal((await json(await c.api('GET', '/api/admin/users'))).users[0].active, true);
    } finally {
      fs.rmSync(auditDir);
      fs.renameSync(auditDir + '.bak', auditDir);
    }
    assert.deepEqual(fs.readdirSync(auditDir), files);
  });
});

describe('partida com users.json corrompido', () => {
  test('o CRM não sobe (falha fechada)', async () => {
    const workDir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'crm-f18-users-'));
    fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'data', 'users.json'), '{"version":1,"users":[{"id":"x"}]}');
    try {
      await assert.rejects(() => startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } }), /corrompido/);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe('produção com TOTP: confirmação exige o código do autenticador', () => {
  let srv, c;
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
    c = client(srv);
    await c.login(await ownerLoginBody(srv.base));
  });
  after(async () => { await srv?.stop(); });

  test('só senha não basta; senha + código novo cria a conta; código repetido é recusado', async () => {
    const body = { email: 'p@exemplo.com', name: 'P', permissions: [] };
    assert.equal((await c.api('POST', '/api/admin/users', { ...body, confirmPassword: TEST_OWNER.password })).status, 401);
    const code = await nextOwnerCode(srv.base);
    const ok = await c.api('POST', '/api/admin/users', { ...body, confirmPassword: TEST_OWNER.password, confirmCode: code });
    assert.equal(ok.status, 201);
    const again = await c.api('POST', '/api/admin/users', { ...body, email: 'q@exemplo.com', confirmPassword: TEST_OWNER.password, confirmCode: code });
    assert.equal(again.status, 401, 'o mesmo código não vale duas vezes');
  });
});
