// F1.8 — consulta da auditoria pelo administrador geral (ADR-002, seção 7): GET /api/admin/audit,
// estado da auditoria no health/details e textos da tela (src/ui/audit-view.ts).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { AUDIT_ACTION_LABELS, actorLabel, auditQueryUrl, detailsText } from '../src/ui/audit-view.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };

describe('consulta da auditoria (servidor real)', () => {
  let srv, owner, bia;
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    for (const [i, email] of ['a@exemplo.test', 'b@exemplo.test', 'c@exemplo.test'].entries()) {
      const res = await call(owner, 'POST', '/api/admin/users', { email, name: 'Conta ' + i, permissions: ['queue.view', 'queue.claim', 'alerts.view_all'], ...CONFIRM });
      assert.equal(res.status, 201);
      if (i === 1) {
        const { temporaryPassword } = await json(res);
        const temp = await login(email, temporaryPassword);
        const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: 'Ipe-Amarelo-Floresce-2027' });
        bia = changed.headers.get('set-cookie').split(';')[0];
      }
    }
  });
  after(async () => { await srv?.stop(); });

  test('administrador consulta o mês atual, do mais novo para o mais antigo', async () => {
    const res = await call(owner, 'GET', '/api/admin/audit');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const data = await json(res);
    const now = new Date();
    assert.equal(data.month, `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`);
    assert.deepEqual(data.months, [data.month]);
    assert.ok(data.total >= 6, 'criações (intenção + resultado), logins e troca de senha');
    const times = data.events.map(e => e.at);
    assert.deepEqual(times, [...times].sort().reverse());
    assert.ok(data.actions.includes('messages.send'));
  });

  test('filtros e paginação', async () => {
    const created = await json(await call(owner, 'GET', '/api/admin/audit?action=accounts.create&result=ok'));
    assert.equal(created.total, 3);
    assert.ok(created.events.every(e => e.action === 'accounts.create' && e.result === 'ok'));
    const page1 = await json(await call(owner, 'GET', '/api/admin/audit?action=accounts.create&pageSize=2'));
    const page2 = await json(await call(owner, 'GET', '/api/admin/audit?action=accounts.create&pageSize=2&page=2'));
    assert.deepEqual([page1.total, page1.pages, page1.events.length], [6, 3, 2]);
    assert.notDeepEqual(page1.events.map(e => e.id), page2.events.map(e => e.id));
    const mine = await json(await call(owner, 'GET', '/api/admin/audit?actorId=owner'));
    assert.ok(mine.total > 0 && mine.events.every(e => e.actor.id === 'owner'));
    assert.equal((await json(await call(owner, 'GET', '/api/admin/audit?month=2020-01'))).total, 0, 'mês sem arquivo = vazio');
  });

  test('parâmetros inválidos: 400', async () => {
    for (const query of ['month=2026-13', 'month=../x', 'month=2026-01-extra', 'month=2026-01/../../x', 'month=2026-01&month=2026-02', 'month[a]=2026-01',
      'action=apagar.tudo', 'action=' + 'messages.send'.padEnd(80, 'x'), 'action=messages.send&action=auth.login', 'result=talvez', 'result=ok&result=error',
      'page=abc', 'page=1.5', 'pageSize=-1', 'actorId=' + 'x'.repeat(200)]) {
      assert.equal((await call(owner, 'GET', '/api/admin/audit?' + query)).status, 400, query);
    }
  });

  test('conta de usuário: 403 e a recusa fica registrada', async () => {
    assert.equal((await call(bia, 'GET', '/api/admin/audit')).status, 403);
    const denied = await json(await call(owner, 'GET', '/api/admin/audit?action=audit.view'));
    assert.equal(denied.total, 1);
    assert.equal(denied.events[0].result, 'denied');
    assert.equal(denied.events[0].actor.kind, 'user');
  });

  test('linha ilegível é contada e não derruba a consulta', async () => {
    const dir = path.join(srv.dataDir, 'audit');
    const file = path.join(dir, fs.readdirSync(dir)[0]);
    fs.appendFileSync(file, 'lixo-que-nao-e-json\n');
    const data = await json(await call(owner, 'GET', '/api/admin/audit'));
    assert.equal(data.unreadable, 1);
    assert.ok(!JSON.stringify(data).includes('lixo-que-nao-e-json'));
  });

  test('health/details mostra o estado da auditoria', async () => {
    const health = await json(await call(owner, 'GET', '/api/health/details'));
    assert.equal(health.audit.state, 'ok');
    assert.equal(health.audit.months, 1);
    assert.deepEqual(Object.keys(health.audit.reconcile).sort(), ['at', 'closed', 'unreadable']);
  });
});

describe('textos da tela de auditoria', () => {
  test('toda ação do registro tem nome na tela', () => {
    const source = fs.readFileSync('src/ops/audit-log.ts', 'utf8');
    const block = source.slice(source.indexOf('export const AUDIT_ACTIONS = ['), source.indexOf('] as const;'));
    const actions = [...block.matchAll(/'([a-z_.]+)'/g)].map(m => m[1]);
    assert.ok(actions.length >= 20);
    for (const action of actions) assert.ok(AUDIT_ACTION_LABELS[action], action);
  });

  test('quem fez, detalhes e URL', () => {
    assert.equal(actorLabel({ id: 'owner', kind: 'admin' }, {}), 'Administrador');
    assert.equal(actorLabel({ id: 'u1', kind: 'user' }, { u1: 'Ana' }), 'Ana');
    assert.equal(detailsText({ action: 'conversations.assign', details: { assignedBefore: 'u1', assignedAfter: null } }, { u1: 'Ana' }), 'responsável Ana → fila');
    assert.equal(detailsText({ action: 'messages.send_media', details: { kind: 'image', messageId: 'M1' } }, {}), 'tipo image · mensagem M1');
    assert.equal(auditQueryUrl({ month: '2026-12', action: '', page: 2 }), '/api/admin/audit?month=2026-12&page=2');
  });

  test('Configurações mostra a auditoria só para o administrador geral', () => {
    const tabs = fs.readFileSync('src/ui/settings-tabs.ts', 'utf8');
    assert.match(tabs, /\{ id: 'audit', label: 'Auditoria'[^}]*adminOnly: true/);
    const page = fs.readFileSync('src/ui/SettingsPage.tsx', 'utf8');
    assert.ok(page.includes('<AuditViewer/>'));
  });
});
