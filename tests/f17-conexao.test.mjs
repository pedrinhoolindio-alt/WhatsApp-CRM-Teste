// F1.7 — ciclo de conexão do WhatsApp no servidor real, com o Baileys trocado por um dublê
// (tests/helpers/fake-baileys). Sem rede, sem conta e sem número de telefone.
// Primeira parte: registra o comportamento do ciclo de conexão. Segunda parte (reconexão
// automática após queda) no fim do arquivo.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';

const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

/** Sobe o servidor com o dublê; `paired` grava antes uma sessão pareada sintética. */
async function startWithFake({ paired = false, env: extraEnv = {} } = {}) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f17-'));
  const authDir = path.join(workDir, 'baileys');
  if (paired) {
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
  }
  const controlPort = await freePort();
  const controlToken = randomBytes(24).toString('hex');
  const srv = await startServer({
    workDir,
    env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true',
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort),
      FAKE_BAILEYS_CONTROL_TOKEN: controlToken,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim(),
      ...extraEnv
    }
  });
  const control = `http://127.0.0.1:${controlPort}`;
  const headers = { 'x-fake-token': controlToken };
  const fake = {
    state: async () => json(await fetch(control + '/state', { headers })),
    emit: (event, data, socket = 'last') => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket, event, data }) }).then(r => r.json()),
    end: (statusCode, socket = 'last') => fetch(control + '/end', { method: 'POST', headers, body: JSON.stringify({ socket, statusCode }) }).then(r => r.json()),
    /** Fecha o servidor de controle e confirma que a porta não aceita mais conexões. */
    closed: false,
    async shutdown() {
      if (fake.closed || !srv.alive) return;
      fake.closed = true;
      const res = await fetch(control + '/shutdown', { method: 'POST', headers });
      assert.deepEqual(await res.json(), { closed: true });
      await assert.rejects(fetch(control + '/state', { headers }), 'servidor de controle fechado');
    },
    auth: input => fetch(control + '/auth', { method: 'POST', headers, body: JSON.stringify(input) }).then(r => r.json()),
    withoutToken: () => fetch(control + '/state'),
    control
  };
  const status = async () => json(await fetch(srv.base + '/api/whatsapp/status'));
  const connect = () => fetch(srv.base + '/api/whatsapp/connect', { method: 'POST' }).then(json);
  const stop = async () => {
    try { await fake.shutdown(); } finally {
      await srv.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  };
  return { srv, fake, status, connect, stop, authDir };
}

/** Repete `check` até dar verdadeiro (eventos do Baileys são assíncronos). */
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

describe('F1.7 — ciclo de conexão do WhatsApp (dublê do Baileys)', () => {
  test('sem sessão pareada não conecta sozinho; conectar cria um socket e o QR fica só para o administrador', async () => {
    const env = await startWithFake();
    try {
      await sleep(300);
      assert.equal((await env.fake.state()).sockets.length, 0, 'sem sessão, nada é iniciado na partida');
      assert.deepEqual(await env.connect(), { status: 'Aguardando QR Code ou confirmação de sessão...' });
      assert.equal((await env.fake.state()).sockets.length, 1);
      await env.fake.emit('connection.update', { qr: 'qr-sintetico' });
      const withQr = await until(async () => { const s = await env.status(); return s.hasQr && s; });
      assert.equal(withQr.connected, false);
      assert.equal(withQr.connecting, false);
      // Pedir para conectar de novo devolve o QR atual, sem criar outro socket.
      assert.deepEqual(await env.connect(), { status: 'Leia o QR Code', qrGenerated: true });
      assert.equal((await env.fake.state()).sockets.length, 1);
    } finally { await env.stop(); }
  });

  test('servidor de controle do dublê: exige o segredo e fecha ao terminar o caso', async () => {
    const env = await startWithFake();
    try {
      assert.equal((await env.fake.withoutToken()).status, 403);
      assert.equal((await fetch(env.fake.control + '/state', { headers: { 'x-fake-token': 'errado' } })).status, 403);
      await env.fake.shutdown();
      // O CRM continua no ar: só o controle do dublê foi fechado.
      assert.equal((await fetch(env.srv.base + '/api/health')).status, 200);
    } finally { await env.stop(); }
  });

  test('dois pedidos de conexão ao mesmo tempo criam um único socket', async () => {
    const env = await startWithFake();
    try {
      const results = await Promise.all([env.connect(), env.connect(), env.connect()]);
      assert.equal((await env.fake.state()).sockets.length, 1);
      assert.equal(results.filter(r => r.status === 'Aguardando QR Code ou confirmação de sessão...').length, 1);
      assert.equal(results.filter(r => r.status === 'Conexão já iniciada.').length, 2);
    } finally { await env.stop(); }
  });

  test('conexão aberta: status conectado e QR apagado', async () => {
    const env = await startWithFake();
    try {
      await env.connect();
      await env.fake.emit('connection.update', { qr: 'qr-sintetico' });
      await until(async () => (await env.status()).hasQr);
      await env.fake.emit('connection.update', { connection: 'open' });
      const open = await until(async () => { const s = await env.status(); return s.connected && s; });
      assert.equal(open.hasQr, false);
      assert.equal(open.connecting, false);
      assert.equal(open.lastConnectionDiagnosis.connection, 'open');
    } finally { await env.stop(); }
  });

  test('515 (restartRequired) após o pareamento: encerra o socket antigo e cria um novo uma vez', async () => {
    const env = await startWithFake();
    try {
      await env.connect();
      await env.fake.emit('connection.update', { connection: 'open' });
      await until(async () => (await env.status()).connected);
      await env.fake.end(515);
      const state = await until(async () => { const s = await env.fake.state(); return s.sockets.length === 2 && s; });
      assert.equal(state.sockets[0].ended, true);
      assert.equal(state.sockets[0].listeners, 0, 'ouvintes do socket antigo removidos');
      assert.equal(state.sockets[1].ended, false);
      await sleep(800);
      assert.equal((await env.fake.state()).sockets.length, 2, 'só um novo socket');
      assert.ok(fs.existsSync(path.join(env.authDir, 'creds.json')), 'credenciais gravadas antes de recriar');
    } finally { await env.stop(); }
  });

  test('logout pelo WhatsApp (401): desconecta e apaga a sessão local', async () => {
    const env = await startWithFake({ paired: true });
    try {
      await until(async () => (await env.fake.state()).sockets.length === 1);
      await env.fake.emit('connection.update', { connection: 'open' });
      await until(async () => (await env.status()).connected);
      await env.fake.end(401);
      const closed = await until(async () => { const s = await env.status(); return !s.connected && s.lastConnectionDiagnosis?.statusCode === 401 && s; });
      assert.equal(closed.lastConnectionDiagnosis.disconnectReasonName, 'loggedOut');
      await until(() => !fs.existsSync(env.authDir));
      await sleep(600);
      assert.equal((await env.fake.state()).sockets.length, 1, 'não tenta reconectar sem sessão');
    } finally { await env.stop(); }
  });

  test('desconectar pelo CRM: chama logout, apaga a sessão e fica desconectado', async () => {
    const env = await startWithFake({ paired: true });
    try {
      await until(async () => (await env.fake.state()).sockets.length === 1);
      await env.fake.emit('connection.update', { connection: 'open' });
      await until(async () => (await env.status()).connected);
      const res = await fetch(env.srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
      assert.deepEqual(await json(res), { ok: true });
      const state = await env.fake.state();
      assert.equal(state.sockets[0].loggedOut, true);
      assert.equal(state.sockets[0].ended, true);
      await until(() => !fs.existsSync(env.authDir));
      const status = await env.status();
      assert.equal(status.connected, false);
      assert.equal(status.connecting, false);
    } finally { await env.stop(); }
  });

  test('partida com sessão pareada reconecta sozinha, sem pedido do administrador', async () => {
    const env = await startWithFake({ paired: true });
    try {
      const state = await until(async () => { const s = await env.fake.state(); return s.sockets.length === 1 && s; });
      assert.equal(state.sockets[0].paired, true);
    } finally { await env.stop(); }
  });

  test('o diagnóstico não expõe a mensagem crua do erro com número ou chave', async () => {
    const env = await startWithFake({ paired: true });
    try {
      await until(async () => (await env.fake.state()).sockets.length === 1);
      await env.fake.emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { message: 'Stream Errored 5585999990001@s.whatsapp.net key=AbCdEf0123456789AbCdEf0123456789', output: { statusCode: 428 } } }
      });
      const status = await until(async () => { const s = await env.status(); return s.lastConnectionDiagnosis?.statusCode === 428 && s; });
      const text = JSON.stringify(status);
      assert.doesNotMatch(text, /5585999990001/);
      assert.doesNotMatch(text, /AbCdEf0123456789AbCdEf0123456789/);
      assert.doesNotMatch(env.srv.output, /5585999990001/);
    } finally { await env.stop(); }
  });
});

// Esperas curtas para o teste; em produção o padrão é 2 s, 5 s, 15 s, 30 s e 60 s.
const FAST = { WHATSAPP_RECONNECT_DELAYS_MS: '100,200' };

async function openPaired(options) {
  const env = await startWithFake({ paired: true, ...options });
  await until(async () => (await env.fake.state()).sockets.length === 1);
  await env.fake.emit('connection.update', { connection: 'open' });
  await until(async () => (await env.status()).connected);
  return env;
}
const socketCount = async env => (await env.fake.state()).sockets.length;

describe('F1.7 — reconexão automática após queda', () => {
  test('queda (408) de sessão pareada: nova tentativa com espera; ao abrir, a contagem zera', async () => {
    const env = await openPaired({ env: FAST });
    try {
      await env.fake.end(408);
      const waiting = await until(async () => { const s = await env.status(); return s.reconnect?.attempt === 1 && s; });
      assert.equal(waiting.connected, false);
      assert.ok(Date.parse(waiting.reconnect.nextAt) > 0);
      await until(async () => (await socketCount(env)) === 2);
      const state = await env.fake.state();
      assert.equal(state.sockets[0].listeners, 0, 'socket antigo sem ouvintes');
      assert.equal(state.sockets[1].paired, true, 'reconecta com a mesma sessão');
      await env.fake.emit('connection.update', { connection: 'open' });
      const open = await until(async () => { const s = await env.status(); return s.connected && s; });
      assert.equal(open.reconnect, null);
    } finally { await env.stop(); }
  });

  test('quedas seguidas aumentam a tentativa; 428 também é recuperável', async () => {
    const env = await openPaired({ env: FAST });
    try {
      await env.fake.end(428);
      await until(async () => (await socketCount(env)) === 2);
      await env.fake.end(408);
      await until(async () => (await socketCount(env)) === 3);
      assert.equal((await env.status()).reconnect.attempt, 2);
    } finally { await env.stop(); }
  });

  test('depois de 10 tentativas sem conectar, para e informa o motivo', async () => {
    const env = await openPaired({ env: { WHATSAPP_RECONNECT_DELAYS_MS: '20' } });
    try {
      for (let count = 1; count <= 11; count++) {
        await until(async () => (await socketCount(env)) === count);
        await env.fake.end(408);
      }
      const stopped = await until(async () => { const s = await env.status(); return s.reconnect?.stopped && s; });
      assert.equal(stopped.reconnect.stopped, 'exhausted');
      await sleep(300);
      assert.equal(await socketCount(env), 11, 'uma conexão inicial + 10 tentativas');
      // O administrador ainda pode conectar à mão, e a contagem recomeça.
      await env.connect();
      assert.equal(await socketCount(env), 12);
    } finally { await env.stop(); }
  });

  for (const [code, reason] of [[401, 'logged_out'], [440, 'replaced'], [403, 'forbidden']]) {
    test(`código ${code}: não tenta de novo (${reason})`, async () => {
      const env = await openPaired({ env: FAST });
      try {
        await env.fake.end(code);
        const status = await until(async () => { const s = await env.status(); return s.reconnect?.stopped && s; });
        assert.equal(status.reconnect.stopped, reason);
        await sleep(500);
        assert.equal(await socketCount(env), 1);
      } finally { await env.stop(); }
    });
  }

  test('sem sessão pareada (tela de QR) não gera QR sem fim', async () => {
    const env = await startWithFake({ env: FAST });
    try {
      await env.connect();
      await env.fake.emit('connection.update', { qr: 'qr-sintetico' });
      await env.fake.end(408);
      const status = await until(async () => { const s = await env.status(); return s.reconnect?.stopped && s; });
      assert.equal(status.reconnect.stopped, 'not_paired');
      await sleep(500);
      assert.equal(await socketCount(env), 1);
    } finally { await env.stop(); }
  });

  test('desconectar pelo CRM durante a espera cancela a tentativa agendada', async () => {
    const env = await openPaired({ env: { WHATSAPP_RECONNECT_DELAYS_MS: '1500' } });
    try {
      await env.fake.end(408);
      await until(async () => (await env.status()).reconnect?.attempt === 1);
      await fetch(env.srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
      assert.deepEqual((await env.status()).reconnect, { stopped: 'manual' });
      await sleep(2000);
      assert.equal(await socketCount(env), 1);
    } finally { await env.stop(); }
  });

  test('conectar pelo CRM durante a espera conecta na hora e não cria socket a mais depois', async () => {
    const env = await openPaired({ env: { WHATSAPP_RECONNECT_DELAYS_MS: '1500' } });
    try {
      await env.fake.end(408);
      await until(async () => (await env.status()).reconnect?.attempt === 1);
      await env.connect();
      assert.equal(await socketCount(env), 2);
      await sleep(2000);
      assert.equal(await socketCount(env), 2, 'a tentativa agendada foi cancelada');
    } finally { await env.stop(); }
  });

  test('desconectar durante uma inicialização em andamento: nenhum socket é publicado depois', async () => {
    const env = await startWithFake({ paired: true, env: FAST });
    try {
      await until(async () => (await socketCount(env)) === 1);
      await env.fake.emit('connection.update', { connection: 'open' });
      await until(async () => (await env.status()).connected);
      // Segura a leitura das credenciais da próxima inicialização (queda → tentativa automática).
      await env.fake.auth({ hold: true });
      await env.fake.end(408);
      await until(async () => (await env.fake.state()).authHeld === 1);
      await fetch(env.srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
      await env.fake.auth({ hold: false });
      await sleep(600);
      assert.equal(await socketCount(env), 1, 'a inicialização cancelada não criou socket');
      const status = await env.status();
      assert.equal(status.connected, false);
      assert.equal(status.connecting, false);
      assert.deepEqual(status.reconnect, { stopped: 'manual' });
    } finally { await env.stop(); }
  });

  test('desconectar durante "Conectar" do administrador: o pedido termina como cancelado', async () => {
    const env = await startWithFake({ env: FAST });
    try {
      await env.fake.auth({ hold: true });
      const pending = env.connect();
      await until(async () => (await env.fake.state()).authHeld === 1);
      await fetch(env.srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
      await env.fake.auth({ hold: false });
      assert.deepEqual(await pending, { status: 'Conexão cancelada.' });
      await sleep(300);
      assert.equal(await socketCount(env), 0);
      assert.equal((await env.status()).connecting, false);
      // Um novo "Conectar" funciona normalmente.
      assert.equal((await env.connect()).status, 'Aguardando QR Code ou confirmação de sessão...');
      assert.equal(await socketCount(env), 1);
    } finally { await env.stop(); }
  });

  test('falhas ao iniciar antes de criar o socket contam no limite e param em 10', async () => {
    const env = await startWithFake({ paired: true, env: { WHATSAPP_RECONNECT_DELAYS_MS: '20' } });
    try {
      await until(async () => (await socketCount(env)) === 1);
      await env.fake.emit('connection.update', { connection: 'open' });
      await until(async () => (await env.status()).connected);
      const before = (await env.fake.state()).authStateCalls;
      await env.fake.auth({ fail: 1000 });
      await env.fake.end(408);
      const stopped = await until(async () => { const s = await env.status(); return s.reconnect?.stopped && s; });
      assert.equal(stopped.reconnect.stopped, 'exhausted');
      await sleep(300);
      const state = await env.fake.state();
      assert.equal(state.authStateCalls - before, 10, 'exatamente 10 tentativas');
      assert.equal(state.sockets.length, 1, 'nenhum socket órfão');
      assert.equal(stopped.connecting, false);
    } finally { await env.stop(); }
  });
});
