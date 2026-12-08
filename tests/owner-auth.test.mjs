// Acesso exclusivo do proprietário (Issue #51): credencial só no servidor, sessão com
// cookie HttpOnly, limite de tentativas e falha fechada em produção. Sem Firebase.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { startServer, json } from './helpers/server.mjs';
import { TEST_OWNER, OWNER_ENV } from './helpers/owner.mjs';
import { hashOwnerPassword, parseOwnerPasswordHash, verifyOwnerPassword } from '../src/owner-credentials.ts';
import { originKey, MAX_TRACKED_ORIGINS, recordFailureForTests, retryAfterForTests, trackedOriginsForTests, resetAuthStateForTests } from '../src/auth.ts';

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

describe('limite por origem, sem bloqueio global (revisão do PR #52)', () => {
  const from = ip => ({ 'X-Forwarded-For': ip });
  let srv;
  before(async () => { srv = await startServer({ env: { NODE_ENV: 'production', CRM_TRUST_PROXY: '1', ...OWNER_ENV } }); });
  after(async () => { await srv?.stop(); });

  test('falhas distribuídas entre muitos IPs não impedem o login do proprietário', async () => {
    // 3 rodadas de 25 IPs diferentes, 5 falhas cada (todos ficam bloqueados).
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 25; i++) {
        const ip = `203.0.113.${round * 25 + i + 1}`;
        for (let attempt = 0; attempt < 5; attempt++) {
          const res = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: 'errada-' + attempt }, from(ip));
          assert.equal(res.status, 401);
        }
      }
      const owner = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password }, from('198.51.100.7'));
      assert.equal(owner.status, 200, 'rodada ' + (round + 1));
    }
    assert.ok(srv.alive, srv.output);
  });

  test('a origem que errou 5 vezes fica bloqueada; as outras não', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: 'errada-' + attempt }, from('192.0.2.50'));
    }
    const blocked = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password }, from('192.0.2.50'));
    assert.equal(blocked.status, 429);
    const other = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password }, from('192.0.2.51'));
    assert.equal(other.status, 200);
  });
});

describe('sem CRM_TRUST_PROXY o X-Forwarded-For é ignorado', () => {
  test('trocar o cabeçalho não escapa do limite da conexão real', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: 'errada' }, { 'X-Forwarded-For': '10.0.0.' + attempt });
      }
      const res = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password }, { 'X-Forwarded-For': '10.9.9.9' });
      assert.equal(res.status, 429);
    } finally { await srv.stop(); }
  });

  test('CRM_TRUST_PROXY inválido impede o servidor de subir', async () => {
    await assert.rejects(() => startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV, CRM_TRUST_PROXY: 'true' } }), /CRM_TRUST_PROXY/);
  });
});

describe('mapa de origens', () => {
  test('IPv6 é agrupado por /64 e IPv4 mapeado vira IPv4', () => {
    assert.equal(originKey('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
    assert.equal(originKey('2001:db8:1:2:bbbb:cccc:dddd:eeee'), '2001:db8:1:2::/64');
    assert.equal(originKey('2001:db8::1'), '2001:db8:0:0::/64');
    assert.equal(originKey('::ffff:192.0.2.1'), '192.0.2.1');
    assert.equal(originKey(undefined), 'desconhecido');
  });

  test('o mapa não cresce sem limite e inundar origens não apaga um bloqueio', () => {
    resetAuthStateForTests();
    const now = Date.now();
    for (let i = 0; i < 5; i++) recordFailureForTests('192.0.2.200', now);
    assert.ok(retryAfterForTests('192.0.2.200', now) > 0);
    for (let i = 0; i < MAX_TRACKED_ORIGINS + 500; i++) recordFailureForTests(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, now);
    assert.ok(trackedOriginsForTests() <= MAX_TRACKED_ORIGINS, String(trackedOriginsForTests()));
    assert.ok(retryAfterForTests('192.0.2.200', now) > 0, 'o bloqueio continua');
    resetAuthStateForTests();
  });

  test('teto rígido: origens todas bloqueadas também não passam do limite', () => {
    resetAuthStateForTests();
    const now = Date.now();
    const total = MAX_TRACKED_ORIGINS + 500;
    for (let i = 0; i < total; i++) {
      const ip = `172.${16 + ((i >> 16) & 15)}.${(i >> 8) & 255}.${i & 255}`;
      for (let attempt = 0; attempt < 5; attempt++) recordFailureForTests(ip, now);
      assert.ok(trackedOriginsForTests() <= MAX_TRACKED_ORIGINS, 'passou do teto na origem ' + i);
    }
    assert.equal(trackedOriginsForTests(), MAX_TRACKED_ORIGINS);
    // Com o mapa cheio de bloqueios, uma origem nova ainda chega ao bloqueio (não é descartada a cada erro).
    for (let attempt = 0; attempt < 5; attempt++) recordFailureForTests('198.18.0.1', now);
    assert.ok(retryAfterForTests('198.18.0.1', now) > 0, 'origem nova bloqueada');
    assert.equal(trackedOriginsForTests(), MAX_TRACKED_ORIGINS);
    // Comportamento definido para o bloqueio descartado: a origem mais antiga sai do mapa e
    // volta a ter 5 tentativas (sem 429 imediato); nenhuma outra origem é afetada.
    assert.equal(retryAfterForTests('172.16.0.0', now), 0, 'a origem mais antiga teve o bloqueio descartado');
    // As mais recentes continuam bloqueadas; só as mais antigas foram descartadas.
    const last = total - 1;
    assert.ok(retryAfterForTests(`172.${16 + ((last >> 16) & 15)}.${(last >> 8) & 255}.${last & 255}`, now) > 0);
    resetAuthStateForTests();
  });
});
