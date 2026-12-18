// F1.8 — PR 6a do plano do ADR-002: tela de contas do administrador geral.
// Regras da tela (src/ui/accounts-admin.ts) conferidas contra o contrato e contra o servidor
// real: os pedidos montados pela tela são os que /api/admin/users aceita.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { ACTIONS_NEEDING_CONFIRMATION, accountRequest, accountState, successMessage, templateOf, togglePermission } from '../src/ui/accounts-admin.ts';
import { normalizePermissions, PERMISSIONS, PERMISSION_LABELS, PERMISSION_REQUIRES, PERMISSION_TEMPLATES } from '../src/domain/access-contract.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CATALOG = PERMISSIONS.map(code => ({ code, label: PERMISSION_LABELS[code], requires: PERMISSION_REQUIRES[code] ?? null }));
const CONFIRM = { password: TEST_OWNER.password, code: '' };

describe('regras da tela de contas', () => {
  test('marcar/desmarcar caixas sempre produz uma combinação que o contrato aceita', () => {
    // Todas as sequências de um e dois cliques a partir de vazio, modelo atendente e modelo supervisor.
    const starts = [[], [...PERMISSION_TEMPLATES.atendente], [...PERMISSION_TEMPLATES.supervisor]];
    let checked = 0;
    for (const start of starts) {
      for (const first of PERMISSIONS) {
        const one = togglePermission(start, first, CATALOG);
        assert.deepEqual(normalizePermissions(one), one, JSON.stringify({ start, first }));
        for (const second of PERMISSIONS) {
          const two = togglePermission(one, second, CATALOG);
          assert.deepEqual(normalizePermissions(two), two, JSON.stringify({ start, first, second }));
          checked++;
        }
      }
    }
    assert.equal(checked, 3 * PERMISSIONS.length * PERMISSIONS.length);
  });

  test('dependências: marcar “assumir” marca “ver a fila”; desmarcar “ver a fila” tira “assumir”', () => {
    assert.deepEqual(togglePermission([], 'queue.claim', CATALOG), ['queue.view', 'queue.claim']);
    assert.deepEqual(togglePermission(['queue.view', 'queue.claim', 'alerts.view_all'], 'queue.view', CATALOG), ['alerts.view_all']);
    assert.deepEqual(togglePermission([], 'conversations.reply_any', CATALOG), ['conversations.view_all', 'conversations.reply_any']);
  });

  test('modelo reconhecido pelas caixas marcadas', () => {
    assert.equal(templateOf(['queue.claim', 'queue.view'], PERMISSION_TEMPLATES), 'atendente');
    assert.equal(templateOf([...PERMISSIONS], PERMISSION_TEMPLATES), 'supervisor');
    assert.equal(templateOf(['alerts.view_all'], PERMISSION_TEMPLATES), 'personalizado');
  });

  test('estado da conta', () => {
    const base = { id: 'u', email: 'a@b.test', name: 'A', permissions: [], active: true, mustChangePassword: false, tempPasswordExpiresAt: null, credentialVersion: 1, createdAt: '', updatedAt: '' };
    const now = Date.parse('2026-12-08T12:00:00Z');
    assert.equal(accountState({ ...base, active: false }, now), 'inativa');
    assert.equal(accountState({ ...base, mustChangePassword: true, tempPasswordExpiresAt: '2026-12-09T00:00:00Z' }, now), 'senha_temporaria');
    assert.equal(accountState({ ...base, mustChangePassword: true, tempPasswordExpiresAt: '2026-12-08T11:00:00Z' }, now), 'senha_temporaria_vencida');
    assert.equal(accountState(base, now), 'ativa');
  });

  test('a tela pede confirmação exatamente nas rotas em que o servidor exige', () => {
    const source = fs.readFileSync('src/accounts/routes.ts', 'utf8');
    const routeAction = { '/api/admin/users': 'create', '/api/admin/users/:id/name': 'rename', '/api/admin/users/:id/permissions': 'permissions', '/api/admin/users/:id/deactivate': 'deactivate', '/api/admin/users/:id/reactivate': 'reactivate', '/api/admin/users/:id/reset-password': 'reset_password', '/api/admin/users/:id/revoke-sessions': 'revoke_sessions', '/api/admin/users/:id/unlock': 'unlock', '/api/admin/users/:id/company-admin': 'company_admin' };
    const blocks = source.split(/router\.(?:post|put)\('/).slice(1);
    assert.equal(blocks.length, Object.keys(routeAction).length);
    for (const block of blocks) {
      const route = block.slice(0, block.indexOf("'"));
      const body = block.slice(0, block.indexOf('\n  });'));
      assert.equal(ACTIONS_NEEDING_CONFIRMATION.has(routeAction[route]), body.includes('confirmed(req, res'), route);
    }
  });

  test('confirmação só vai no corpo das ações que a exigem; id codificado na URL', () => {
    assert.deepEqual(accountRequest('deactivate', { id: 'a/b' }, CONFIRM), { method: 'POST', url: '/api/admin/users/a%2Fb/deactivate', body: {} });
    assert.deepEqual(accountRequest('permissions', { id: 'u1', permissions: ['alerts.view_all'] }, { password: 'x', code: ' 123456 ' }).body, { permissions: ['alerts.view_all'], confirmPassword: 'x', confirmCode: '123456' });
    assert.equal('confirmCode' in accountRequest('create', { email: 'a@b.test', name: 'A' }, CONFIRM).body, false, 'sem código quando não há autenticador');
    for (const action of ['create', 'rename', 'permissions', 'deactivate', 'reactivate', 'reset_password', 'revoke_sessions', 'unlock']) assert.ok(successMessage(action, 'Ana').length > 0);
  });

  test('Configurações mostra a tela de contas só para o administrador geral', () => {
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    const tabs = fs.readFileSync('src/ui/settings-tabs.ts', 'utf8');
    assert.match(tabs, /\{ id: 'team', label: 'Equipe e acessos'[^}]*adminOnly: true/);
    assert.ok(fs.readFileSync('src/ui/SettingsPage.tsx', 'utf8').includes('<AccountsAdmin/>'));
    assert.ok(!app.includes('o cadastro de atendentes está desativado'));
    const screen = fs.readFileSync('src/ui/AccountsAdmin.tsx', 'utf8');
    assert.ok(!/window\.(confirm|alert|prompt)\(|\balert\(/.test(screen), 'sem diálogos do navegador');
    assert.ok(!/localStorage|sessionStorage/.test(screen), 'senha temporária não é guardada no navegador');
  });
});

describe('pedidos da tela contra o servidor real', () => {
  let srv, cookie;
  const send = async (req, who = cookie) => {
    const res = await fetch(srv.base + req.url, { method: req.method, headers: { 'content-type': 'application/json', cookie: who }, body: JSON.stringify(req.body) });
    return { status: res.status, data: await json(res) };
  };
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'test', ...NO_TOTP } });
    const res = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_OWNER.email, password: TEST_OWNER.password }) });
    cookie = res.headers.get('set-cookie').split(';')[0];
  });
  after(async () => { await srv?.stop(); });

  test('ciclo completo: cadastrar, editar, nova senha, desativar, reativar', async () => {
    const catalog = await json(await fetch(srv.base + '/api/admin/users', { headers: { cookie } }));
    assert.deepEqual(catalog.permissions.map(p => p.code), [...PERMISSIONS], 'a tela usa o catálogo do servidor');
    assert.deepEqual(catalog.templates.atendente, [...PERMISSION_TEMPLATES.atendente]);

    assert.equal((await send(accountRequest('create', { email: 'ana@exemplo.test', name: 'Ana', permissions: ['queue.view', 'queue.claim'] }))).status, 401, 'sem confirmação');
    const created = await send(accountRequest('create', { email: 'ana@exemplo.test', name: 'Ana', permissions: togglePermission([], 'queue.claim', catalog.permissions) }, CONFIRM));
    assert.equal(created.status, 201);
    assert.equal(typeof created.data.temporaryPassword, 'string');
    const id = created.data.user.id;
    assert.equal(accountState(created.data.user), 'senha_temporaria');

    assert.equal((await send(accountRequest('rename', { id, name: 'Ana Souza' }))).status, 200);
    const perms = await send(accountRequest('permissions', { id, permissions: togglePermission(created.data.user.permissions, 'alerts.view_all', catalog.permissions) }, CONFIRM));
    assert.equal(perms.status, 200);
    assert.deepEqual(perms.data.user.permissions, ['queue.view', 'queue.claim', 'alerts.view_all']);

    const reset = await send(accountRequest('reset_password', { id }, CONFIRM));
    assert.equal(reset.status, 200);
    assert.notEqual(reset.data.temporaryPassword, created.data.temporaryPassword);
    assert.equal((await send(accountRequest('revoke_sessions', { id }))).status, 200);
    assert.equal((await send(accountRequest('unlock', { id }, CONFIRM))).status, 200);

    const off = await send(accountRequest('deactivate', { id }));
    assert.equal(off.status, 200);
    assert.equal(accountState(off.data.user), 'inativa');
    assert.equal((await send(accountRequest('reactivate', { id }, { password: 'senha-errada', code: '' }))).status, 401);
    assert.equal((await send(accountRequest('reactivate', { id }, CONFIRM))).status, 200);
  });

  test('conta de atendente não abre a tela (403)', async () => {
    const created = await send(accountRequest('create', { email: 'bia@exemplo.test', name: 'Bia', permissions: [...PERMISSIONS] }, CONFIRM));
    const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'bia@exemplo.test', password: created.data.temporaryPassword }) });
    const temp = login.headers.get('set-cookie').split(';')[0];
    const changed = await fetch(srv.base + '/api/auth/change-password', { method: 'POST', headers: { 'content-type': 'application/json', cookie: temp }, body: JSON.stringify({ currentPassword: created.data.temporaryPassword, newPassword: 'Frase-Longa-Da-Bia-2027' }) });
    const bia = changed.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(srv.base + '/api/admin/users', { headers: { cookie: bia } })).status, 403);
    assert.equal((await send(accountRequest('deactivate', { id: created.data.user.id }), bia)).status, 403);
  });
});
