// F1.8 — PR 3 do plano do ADR-002: login das contas de usuário (sem TOTP), troca obrigatória
// da senha temporária, limite de tentativas por conta, sessões de 8 h / 30 min sem atividade
// com credentialVersion, revogação pelo administrador e auditoria. Com senha temporária a
// sessão não acessa dados do CRM (403) nem o Socket.IO; depois da troca valem as caixas
// marcadas (PR 4, tests/f18-matriz-permissoes.test.mjs). Servidor real; dados fictícios.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { io } from 'socket.io-client';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER, ownerLoginBody } from './helpers/owner.mjs';
import { loginCodeField, loginRequestBody } from '../src/ui/login-form.ts';
import {
  recordAccountFailureForTests, accountRetryAfterForTests, unlockAccount, resetAuthStateForTests,
  USER_SESSION_MAX_MS, USER_SESSION_IDLE_MS, ACCOUNT_FREE_ATTEMPTS
} from '../src/auth.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const CONFIRM = { confirmPassword: TEST_OWNER.password };
const NEW_PASSWORD = 'Outra-Frase-Bem-Longa-2027';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Cada pedido sai de uma origem diferente (CRM_TRUST_PROXY=1), para que o limite por origem
// não se misture com o limite por conta que estes testes conferem.
let ipCounter = 0;
const nextIp = () => `10.20.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

function client(srv) {
  const c = {
    cookie: '',
    api(method, route, body, { ip = nextIp(), cookie = c.cookie } = {}) {
      return fetch(srv.base + route, {
        method,
        headers: { 'content-type': 'application/json', 'X-Forwarded-For': ip, ...(cookie ? { cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    },
    async login(email, password, expected = 200) {
      const res = await c.api('POST', '/api/auth/login', { email, password });
      assert.equal(res.status, expected, `login ${email}`);
      if (res.status === 200) c.cookie = res.headers.get('set-cookie').split(';')[0];
      return res;
    }
  };
  return c;
}

function auditLines(dataDir) {
  const dir = path.join(dataDir, 'audit');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));
}

function socketOutcome(base, cookie) {
  return new Promise(resolve => {
    const s = io(base, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie } });
    const done = value => { s.close(); resolve(value); };
    s.on('whatsapp:history', () => done({ ok: true }));
    s.on('connect_error', error => done({ ok: false, message: error.message }));
    setTimeout(() => done({ ok: false, message: 'tempo esgotado' }), 5000);
  });
}

async function createAccount(owner, email, name = 'Atendente de Teste') {
  const res = await owner.api('POST', '/api/admin/users', { email, name, permissions: ['queue.view'], ...CONFIRM });
  assert.equal(res.status, 201);
  const body = await json(res);
  return { id: body.user.id, email, temporaryPassword: body.temporaryPassword };
}

describe('limite de tentativas por conta (unidade)', () => {
  test('5 falhas em 15 min impõem espera de 1, 2, 4, 8 e no máximo 15 min; desbloqueio zera', () => {
    resetAuthStateForTests();
    const email = 'limite@exemplo.test';
    const t0 = Date.parse('2026-12-08T12:00:00Z');
    for (let i = 1; i < ACCOUNT_FREE_ATTEMPTS; i++) recordAccountFailureForTests(email, t0 + i);
    assert.equal(accountRetryAfterForTests(email, t0 + 10), 0, 'até a 4ª falha, sem espera');
    const waits = [];
    for (let i = 0; i < 7; i++) {
      const at = t0 + 100 + i;
      recordAccountFailureForTests(email, at);
      waits.push(accountRetryAfterForTests(email, at));
    }
    assert.deepEqual(waits, [60, 120, 240, 480, 900, 900, 900]);
    assert.equal(accountRetryAfterForTests('LIMITE@exemplo.test ', t0 + 200), 900, 'e-mail normalizado');
    assert.equal(accountRetryAfterForTests('outra@exemplo.test', t0 + 200), 0, 'cada conta tem o seu limite');
    assert.equal(unlockAccount(email), true);
    assert.equal(accountRetryAfterForTests(email, t0 + 200), 0);
  });

  test('falhas antigas (mais de 15 min, sem espera ativa) não contam', () => {
    resetAuthStateForTests();
    const email = 'janela@exemplo.test';
    const t0 = Date.parse('2026-12-08T12:00:00Z');
    for (let i = 0; i < ACCOUNT_FREE_ATTEMPTS - 1; i++) recordAccountFailureForTests(email, t0 + i);
    recordAccountFailureForTests(email, t0 + 16 * 60_000);
    assert.equal(accountRetryAfterForTests(email, t0 + 16 * 60_000), 0);
  });

  test('padrões do ADR: sessão de 8 h e 30 min sem atividade', () => {
    assert.equal(USER_SESSION_MAX_MS, 8 * 60 * 60 * 1000);
    assert.equal(USER_SESSION_IDLE_MS, 30 * 60 * 1000);
  });
});

describe('login das contas de usuário (servidor real)', () => {
  let srv, owner, account;
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'test', CRM_TRUST_PROXY: '1', ...NO_TOTP } });
    owner = client(srv);
    await owner.login(TEST_OWNER.email, TEST_OWNER.password);
    account = await createAccount(owner, 'ana@exemplo.test', 'Ana Teste');
  });
  after(async () => { await srv?.stop(); });

  test('senha temporária entra só para trocar a senha; dados do CRM e Socket.IO fechados', async () => {
    const user = client(srv);
    const res = await user.login(account.email.toUpperCase(), account.temporaryPassword);
    const body = await json(res);
    assert.equal(body.mustChangePassword, true);
    assert.deepEqual(body.user, { id: account.id, name: 'Ana Teste', email: account.email, role: 'agent', active: true, kind: 'user', permissions: ['queue.view'], mustChangePassword: true, companyId: 'empresa-1' });
    const setCookie = res.headers.get('set-cookie');
    for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=28800']) assert.ok(setCookie.includes(attribute), attribute);

    const me = await json(await user.api('GET', '/api/auth/me'));
    assert.equal(me.user.mustChangePassword, true);
    for (const route of ['/api/conversations', '/api/contacts', '/api/users', '/api/admin/users', '/api/health/details', '/api/storage/status', '/api/whatsapp/status']) {
      const blocked = await user.api('GET', route);
      assert.equal(blocked.status, 403, route);
      assert.equal((await json(blocked)).code, 'password_change_required', route);
    }
    assert.equal((await user.api('POST', '/api/messages/send', { jid: 'x', to: '1', text: 'não' })).status, 403);
    assert.equal((await socketOutcome(srv.base, user.cookie)).ok, false, 'socket recusado');
  });

  test('troca de senha: confere a atual e a política; derruba a sessão antiga e libera só o perfil', async () => {
    const user = client(srv);
    await user.login(account.email, account.temporaryPassword);
    const oldCookie = user.cookie;

    const wrong = await user.api('POST', '/api/auth/change-password', { currentPassword: 'nao-e-a-senha-atual', newPassword: NEW_PASSWORD });
    assert.equal(wrong.status, 401);
    const weak = await user.api('POST', '/api/auth/change-password', { currentPassword: account.temporaryPassword, newPassword: 'senha1234567' });
    assert.equal(weak.status, 400);
    const withName = await user.api('POST', '/api/auth/change-password', { currentPassword: account.temporaryPassword, newPassword: 'Frase-com-Teste-longa-9' });
    assert.equal(withName.status, 400, 'senha com o nome é recusada');
    const same = await user.api('POST', '/api/auth/change-password', { currentPassword: account.temporaryPassword, newPassword: account.temporaryPassword });
    assert.equal(same.status, 400);

    const ok = await user.api('POST', '/api/auth/change-password', { currentPassword: account.temporaryPassword, newPassword: NEW_PASSWORD });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal((await json(ok)).user.mustChangePassword, false);
    const newCookie = ok.headers.get('set-cookie').split(';')[0];
    assert.notEqual(newCookie, oldCookie);
    assert.equal((await user.api('GET', '/api/auth/me', undefined, { cookie: oldCookie })).status, 401, 'token antigo não vale mais');

    const me = await user.api('GET', '/api/auth/me', undefined, { cookie: newCookie });
    assert.equal(me.status, 200);
    assert.equal((await json(me)).user.mustChangePassword, false);
    const list = await user.api('GET', '/api/conversations', undefined, { cookie: newCookie });
    assert.equal(list.status, 200, 'com a senha trocada, valem as caixas (PR 4)');
    assert.equal((await user.api('GET', '/api/health/details', undefined, { cookie: newCookie })).status, 403, 'diagnóstico segue só do administrador');

    await client(srv).login(account.email, account.temporaryPassword, 401);
    await client(srv).login(account.email, NEW_PASSWORD, 200);

    const owned = await owner.api('POST', '/api/auth/change-password', { currentPassword: TEST_OWNER.password, newPassword: NEW_PASSWORD });
    assert.equal(owned.status, 400, 'senha do proprietário é do ambiente');
    assert.equal((await owner.api('GET', '/api/conversations')).status, 200, 'login do usuário não derruba o proprietário');

    const audit = auditLines(srv.dataDir);
    const changes = audit.filter(e => e.action === 'auth.password_change');
    assert.ok(changes.some(e => e.phase === 'intent' && e.actor.id === account.id));
    assert.ok(changes.some(e => e.result === 'ok' && e.actor.id === account.id));
    assert.ok(changes.some(e => e.result === 'denied' && e.details?.code === 'wrong_password'));
    const raw = fs.readdirSync(path.join(srv.dataDir, 'audit')).map(f => fs.readFileSync(path.join(srv.dataDir, 'audit', f), 'utf8')).join('');
    assert.ok(!raw.includes(NEW_PASSWORD) && !raw.includes(account.temporaryPassword), 'senha nunca vai para a auditoria');
    assert.ok(!raw.includes(account.email), 'e-mail não vai para a auditoria');
  });

  test('uma sessão por conta: novo login encerra a anterior', async () => {
    const first = client(srv);
    await first.login(account.email, NEW_PASSWORD);
    const second = client(srv);
    await second.login(account.email, NEW_PASSWORD);
    assert.equal((await first.api('GET', '/api/auth/me')).status, 401);
    assert.equal((await second.api('GET', '/api/auth/me')).status, 200);
    const logins = auditLines(srv.dataDir).filter(e => e.action === 'auth.login' && e.actor.id === account.id && e.result === 'ok');
    assert.ok(logins.length >= 2, 'cada login fica registrado');
  });

  test('erro de login é igual para conta inexistente, senha errada e conta desativada', async () => {
    const other = await createAccount(owner, 'bruno@exemplo.test', 'Bruno Teste');
    assert.equal((await owner.api('POST', `/api/admin/users/${other.id}/deactivate`, {})).status, 200);
    const messages = [];
    for (const [email, password] of [['ninguem@exemplo.test', NEW_PASSWORD], [account.email, 'senha-errada-qualquer'], [other.email, other.temporaryPassword]]) {
      const res = await client(srv).login(email, password, 401);
      messages.push((await json(res)).error);
    }
    assert.equal(new Set(messages).size, 1, messages.join(' | '));
    assert.ok(auditLines(srv.dataDir).some(e => e.action === 'auth.login' && e.actor.id === other.id && e.result === 'denied' && e.details?.code === 'inactive'));
  });

  test('limite por conta: depois de 5 erros até a senha certa espera; vale também para e-mail sem conta; o adm desbloqueia', async () => {
    const target = await createAccount(owner, 'carla@exemplo.test', 'Carla Teste');
    for (let i = 0; i < 5; i++) await client(srv).login(target.email, 'senha-errada-' + i, 401);
    const locked = await client(srv).login(target.email, target.temporaryPassword, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0 && Number(locked.headers.get('retry-after')) <= 60);

    for (let i = 0; i < 5; i++) await client(srv).login('sem-conta@exemplo.test', 'senha-errada-' + i, 401);
    await client(srv).login('sem-conta@exemplo.test', 'senha-errada-x', 429);

    assert.equal((await owner.api('POST', `/api/admin/users/${target.id}/unlock`, {})).status, 401, 'desbloquear pede confirmação');
    const unlocked = await owner.api('POST', `/api/admin/users/${target.id}/unlock`, CONFIRM);
    assert.equal(unlocked.status, 200);
    assert.equal((await json(unlocked)).unlocked, true);
    await client(srv).login(target.email, target.temporaryPassword, 200);
    assert.ok(auditLines(srv.dataDir).some(e => e.action === 'accounts.unlock' && e.result === 'ok' && e.target.id === target.id));
  });

  test('desativar, redefinir senha, mudar permissões e encerrar sessões derrubam a sessão na hora', async () => {
    const target = await createAccount(owner, 'davi@exemplo.test', 'Davi Teste');
    const user = client(srv);
    await user.login(target.email, target.temporaryPassword);
    const change = await user.api('POST', '/api/auth/change-password', { currentPassword: target.temporaryPassword, newPassword: NEW_PASSWORD });
    user.cookie = change.headers.get('set-cookie').split(';')[0];
    const relogin = async () => { await user.login(target.email, NEW_PASSWORD); assert.equal((await user.api('GET', '/api/auth/me')).status, 200); };

    await relogin();
    const revoked = await owner.api('POST', `/api/admin/users/${target.id}/revoke-sessions`, {});
    assert.equal(revoked.status, 200);
    assert.equal((await json(revoked)).revoked, 1);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401, 'encerrar sessões');

    await relogin();
    assert.equal((await owner.api('PUT', `/api/admin/users/${target.id}/permissions`, { permissions: ['queue.view', 'queue.claim'], ...CONFIRM })).status, 200);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401, 'mudar permissões');

    await relogin();
    assert.equal((await owner.api('POST', `/api/admin/users/${target.id}/deactivate`, {})).status, 200);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401, 'desativar');
    await user.login(target.email, NEW_PASSWORD, 401);

    assert.equal((await owner.api('POST', `/api/admin/users/${target.id}/reactivate`, CONFIRM)).status, 200);
    await relogin();
    const reset = await owner.api('POST', `/api/admin/users/${target.id}/reset-password`, CONFIRM);
    assert.equal(reset.status, 200);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401, 'redefinir senha');
    await user.login(target.email, NEW_PASSWORD, 401);
    await user.login(target.email, (await json(reset)).temporaryPassword, 200);

    assert.equal((await owner.api('POST', '/api/admin/users/u_0000000000000000/revoke-sessions', {})).status, 404);
  });

  test('cadastro alterado fora do servidor (CLI): credentialVersion nova derruba a sessão', async () => {
    const target = await createAccount(owner, 'elisa@exemplo.test', 'Elisa Teste');
    const user = client(srv);
    await user.login(target.email, target.temporaryPassword);
    const file = path.join(srv.dataDir, 'users.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.users.find(u => u.id === target.id).credentialVersion += 1;
    fs.writeFileSync(file, JSON.stringify(data));
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401);
  });

  test('saída encerra a sessão e fica na auditoria', async () => {
    const target = await createAccount(owner, 'fabio@exemplo.test', 'Fabio Teste');
    const user = client(srv);
    await user.login(target.email, target.temporaryPassword);
    assert.equal((await user.api('POST', '/api/auth/logout', {})).status, 200);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401);
    assert.ok(auditLines(srv.dataDir).some(e => e.action === 'auth.logout' && e.actor.id === target.id));
  });
});

describe('sessão de usuário: inatividade e tempo máximo (valores encurtados só para o teste)', () => {
  let srv, owner, account;
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'test', CRM_TRUST_PROXY: '1', CRM_USER_SESSION_IDLE_MS: '1500', CRM_USER_SESSION_MAX_MS: '4000', ...NO_TOTP } });
    owner = client(srv);
    await owner.login(TEST_OWNER.email, TEST_OWNER.password);
    account = await createAccount(owner, 'gil@exemplo.test', 'Gil Teste');
  });
  after(async () => { await srv?.stop(); });

  test('sem atividade por mais que o limite, a sessão cai; com atividade, cai no tempo máximo', async () => {
    const user = client(srv);
    const res = await user.login(account.email, account.temporaryPassword);
    assert.match(res.headers.get('set-cookie'), /Max-Age=4(;|$)/, 'cookie acompanha o tempo máximo');
    await sleep(1800);
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401, 'inatividade');

    await user.login(account.email, account.temporaryPassword);
    const started = Date.now();
    while (Date.now() - started < 3600) {
      assert.equal((await user.api('GET', '/api/auth/me')).status, 200, 'atividade mantém a sessão');
      await sleep(700);
    }
    await sleep(Math.max(0, 4100 - (Date.now() - started)));
    assert.equal((await user.api('GET', '/api/auth/me')).status, 401, 'tempo máximo');
  });

  test('o ambiente não consegue alongar a sessão além do padrão do ADR', async () => {
    const longer = await startServer({ env: { NODE_ENV: 'test', CRM_USER_SESSION_MAX_MS: String(24 * 3600 * 1000), ...NO_TOTP } });
    try {
      const o = client(longer);
      await o.login(TEST_OWNER.email, TEST_OWNER.password);
      const acc = await createAccount(o, 'hugo@exemplo.test', 'Hugo Teste');
      const res = await client(longer).login(acc.email, acc.temporaryPassword);
      assert.ok(res.headers.get('set-cookie').includes('Max-Age=28800'));
    } finally { await longer.stop(); }
  });
});

describe('tela de login: código do autenticador nunca obrigatório na tela (revisão do #93)', () => {
  test('com TOTP do administrador ligado, o campo aparece como opcional', () => {
    for (const mode of ['on', 'unknown']) {
      const field = loginCodeField(mode);
      assert.equal(field.show, true, mode);
      assert.equal(field.required, false, mode);
      assert.ok(new RegExp(`^(?:${field.pattern})$`).test(''), 'vazio é aceito pelo pattern');
      assert.ok(new RegExp(`^(?:${field.pattern})$`).test('123456'));
    }
    assert.equal(loginCodeField('off').show, false);
  });

  test('o corpo do login só leva o código quando preenchido', () => {
    assert.deepEqual(loginRequestBody({ email: 'a@b.test', password: 'x', code: '' }), { email: 'a@b.test', password: 'x' });
    assert.deepEqual(loginRequestBody({ email: 'a@b.test', password: 'x', code: '123456' }), { email: 'a@b.test', password: 'x', code: '123456' });
  });

  test('App.tsx usa essas regras e não marca o código como obrigatório', () => {
    const source = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(source, /loginCodeField\(codeMode\)/);
    assert.match(source, /loginRequestBody\(\{ email, password, code \}\)/);
    assert.match(source, /required=\{codeField\.required\}/);
    assert.doesNotMatch(source, /required=\{codeMode/);
  });
});

describe('produção com TOTP do administrador: administrador exige código, usuário entra sem', () => {
  let srv, owner;
  before(async () => {
    srv = await startServer({ env: { NODE_ENV: 'production', CRM_TRUST_PROXY: '1', ...OWNER_ENV } });
    owner = client(srv);
  });
  after(async () => { await srv?.stop(); });

  test('mesmo corpo da tela (loginRequestBody) nos dois fluxos', async () => {
    const noCode = await owner.api('POST', '/api/auth/login', loginRequestBody({ email: TEST_OWNER.email, password: TEST_OWNER.password, code: '' }));
    assert.equal(noCode.status, 401, 'administrador sem código é recusado pelo servidor');
    const body = await ownerLoginBody(srv.base);
    const ok = await owner.api('POST', '/api/auth/login', loginRequestBody(body));
    assert.equal(ok.status, 200);
    owner.cookie = ok.headers.get('set-cookie').split(';')[0];

    const reauth = { confirmPassword: TEST_OWNER.password, confirmCode: (await ownerLoginBody(srv.base)).code };
    const created = await owner.api('POST', '/api/admin/users', { email: 'ines@exemplo.test', name: 'Ines Teste', permissions: ['queue.view'], ...reauth });
    assert.equal(created.status, 201);
    const { temporaryPassword } = await json(created);

    const user = client(srv);
    const res = await user.api('POST', '/api/auth/login', loginRequestBody({ email: 'ines@exemplo.test', password: temporaryPassword, code: '' }));
    assert.equal(res.status, 200, 'usuário entra sem código');
    assert.ok(res.headers.get('set-cookie').includes('Secure'));
    assert.equal((await json(res)).mustChangePassword, true);
  });
});
