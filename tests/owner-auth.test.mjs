// Acesso exclusivo do proprietário (Issue #51): credencial só no servidor, sessão com
// cookie HttpOnly, limite de tentativas e falha fechada em produção. Sem Firebase.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { startServer, json } from './helpers/server.mjs';
import { TEST_OWNER, OWNER_ENV } from './helpers/owner.mjs';
import { hashOwnerPassword, parseOwnerPasswordHash, verifyOwnerPassword } from '../src/owner-credentials.ts';

const post = (base, route, body, headers = {}) => fetch(base + route, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const cookieFrom = response => (response.headers.get('set-cookie') || '').split(';')[0];

describe('hash da senha do proprietário', () => {
  test('gera, lê e confere a senha; recusa senha curta e formato inválido', () => {
    const hash = hashOwnerPassword('uma-senha-bem-longa');
    assert.match(hash, /^scrypt:16384:8:1:[\w-]+:[\w-]+$/);
    const parsed = parseOwnerPasswordHash(hash);
    assert.ok(parsed);
    assert.equal(verifyOwnerPassword('uma-senha-bem-longa', parsed), true);
    assert.equal(verifyOwnerPassword('outra-senha-qualquer', parsed), false);
    assert.equal(verifyOwnerPassword('', parsed), false);
    assert.throws(() => hashOwnerPassword('curta'), /pelo menos 12/);
    for (const bad of ['', 'texto', 'scrypt:1024:8:1:abc:def', hash.replace('scrypt', 'md5'), hash.slice(0, -4)]) {
      assert.equal(parseOwnerPasswordHash(bad), null, bad);
    }
  });

  test('o hash não contém a senha', () => {
    assert.doesNotMatch(TEST_OWNER.hash, new RegExp(TEST_OWNER.password));
  });
});

describe('falha fechada', () => {
  test('produção não sobe sem a credencial do proprietário', async () => {
    await assert.rejects(() => startServer({ env: { NODE_ENV: 'production' } }), /Acesso do proprietário não configurado/);
  });

  test('produção não sobe com hash malformado', async () => {
    await assert.rejects(
      () => startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV, CRM_OWNER_PASSWORD_HASH: 'senha-em-texto-puro' } }),
      /formato inválido/
    );
  });

  test('desenvolvimento sem credencial sobe, mas o login responde 503 e nada fica aberto', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'development' } });
    try {
      const login = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password });
      assert.equal(login.status, 503);
      assert.equal((await fetch(srv.base + '/api/conversations')).status, 401);
      assert.ok(srv.alive, srv.output);
    } finally { await srv.stop(); }
  });
});

describe('login do proprietário em produção', () => {
  let srv;
  before(async () => { srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } }); });
  after(async () => { await srv?.stop(); });

  test('login certo cria sessão com cookie seguro e abre a tela administrativa', async () => {
    const login = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email.toUpperCase(), password: TEST_OWNER.password });
    assert.equal(login.status, 200);
    assert.deepEqual((await json(login)).user, { id: 'owner', name: TEST_OWNER.name, email: TEST_OWNER.email, role: 'admin', active: true });
    const setCookie = login.headers.get('set-cookie');
    for (const attribute of ['HttpOnly', 'SameSite=Strict', 'Secure', 'Path=/', 'Max-Age=43200']) assert.ok(setCookie.includes(attribute), attribute);
    const cookie = cookieFrom(login);

    const me = await fetch(srv.base + '/api/auth/me', { headers: { cookie } });
    assert.equal(me.status, 200);
    const users = await fetch(srv.base + '/api/users', { headers: { cookie } });
    assert.deepEqual(await json(users), { users: [] });
    const create = await post(srv.base, '/api/users', { name: 'X', email: 'x@y.z', password: 'senha-grande-demais', role: 'agent' }, { cookie });
    assert.equal(create.status, 410);
    assert.equal((await fetch(srv.base + '/api/conversations', { headers: { cookie } })).status, 200);

    const history = await new Promise((resolve, reject) => {
      const client = io(srv.base, { transports: ['websocket'], reconnection: false, extraHeaders: { cookie } });
      const timer = setTimeout(() => { client.close(); reject(new Error('timeout')); }, 10_000);
      client.on('whatsapp:history', payload => { clearTimeout(timer); client.close(); resolve(payload); });
      client.on('connect_error', error => { clearTimeout(timer); client.close(); reject(error); });
    });
    assert.ok(Array.isArray(history));

    const logout = await post(srv.base, '/api/auth/logout', {}, { cookie });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(srv.base + '/api/auth/me', { headers: { cookie } })).status, 401);
  });

  test('um login novo encerra a sessão anterior', async () => {
    const first = cookieFrom(await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password }));
    const second = cookieFrom(await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password }));
    assert.equal((await fetch(srv.base + '/api/auth/me', { headers: { cookie: first } })).status, 401);
    assert.equal((await fetch(srv.base + '/api/auth/me', { headers: { cookie: second } })).status, 200);
  });

  test('e-mail errado com a senha certa é recusado', async () => {
    const res = await post(srv.base, '/api/auth/login', { email: 'outra@pessoa.test', password: TEST_OWNER.password });
    assert.equal(res.status, 401);
    assert.equal((await json(res)).error, 'E-mail ou senha inválidos.');
  });
});

describe('limite de tentativas', () => {
  test('depois de 5 erros responde 429, mesmo com a senha certa, e o processo segue de pé', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
    try {
      for (let i = 0; i < 5; i++) {
        const res = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: 'senha-errada-' + i });
        assert.equal(res.status, 401, 'tentativa ' + (i + 1));
      }
      const blocked = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password });
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
      assert.ok(srv.alive, srv.output);
    } finally { await srv.stop(); }
  });
});
