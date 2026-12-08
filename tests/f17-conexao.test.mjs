// F1.7 — ciclo de conexão do WhatsApp no servidor real, com o Baileys trocado por um dublê
// (tests/helpers/fake-baileys). Sem rede, sem conta e sem número de telefone.
// Primeira parte: registra o comportamento ATUAL (inclusive o que ainda falta, marcado como
// "comportamento atual" para ser mudado em PR próprio).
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
async function startWithFake({ paired = false } = {}) {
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
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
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

  test('comportamento atual: queda de conexão (408/428) deixa o CRM desconectado, sem nova tentativa automática', async () => {
    const env = await startWithFake({ paired: true });
    try {
      await until(async () => (await env.fake.state()).sockets.length === 1);
      await env.fake.emit('connection.update', { connection: 'open' });
      await until(async () => (await env.status()).connected);
      await env.fake.end(408);
      const closed = await until(async () => { const s = await env.status(); return !s.connected && s.lastConnectionDiagnosis?.statusCode === 408 && s; });
      assert.equal(closed.connecting, false);
      assert.ok(fs.existsSync(path.join(env.authDir, 'creds.json')), 'a sessão continua guardada');
      await sleep(1500);
      // Achado da F1.7: nenhuma reconexão automática; só volta com "Conectar" ou reiniciando o CRM.
      assert.equal((await env.fake.state()).sockets.length, 1);
      assert.equal((await env.connect()).status, 'Aguardando QR Code ou confirmação de sessão...');
      assert.equal((await env.fake.state()).sockets.length, 2);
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
