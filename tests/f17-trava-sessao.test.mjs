// F1.7 — uma sessão do WhatsApp por processo: trava ao lado da pasta da sessão.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireSessionLock, SessionLockedError } from '../src/whatsapp/session-lock.ts';
import { startServer, json } from './helpers/server.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-trava-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = () => true;
const dead = () => false;

describe('F1.7 — trava da sessão (unidade)', () => {
  test('cria a trava exclusiva; outro processo vivo no mesmo computador é recusado; o dono pode repetir', () => {
    const dir = tmp();
    try {
      const lockFile = path.join(dir, 'sessao.lock');
      const lock = acquireSessionLock({ lockFile, pid: 100, host: 'a' });
      assert.equal(fs.statSync(lockFile).mode & 0o777, 0o600);
      assert.deepEqual({ ...JSON.parse(fs.readFileSync(lockFile, 'utf8')), startedAt: undefined }, { pid: 100, host: 'a', startedAt: undefined });
      assert.throws(() => acquireSessionLock({ lockFile, pid: 200, host: 'a', isProcessAlive: alive }), SessionLockedError);
      assert.doesNotThrow(() => acquireSessionLock({ lockFile, pid: 100, host: 'a' }), 'reentrante (socket recriado após 515)');
      lock.release();
      assert.equal(fs.existsSync(lockFile), false, 'o dono libera');
      // Quem não é dono não apaga a trava de outro.
      acquireSessionLock({ lockFile, pid: 300, host: 'a' });
      lock.release();
      assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, 300);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('trava abandonada: processo morto no mesmo computador, ou sem renovação há mais de 2 minutos', () => {
    const dir = tmp();
    try {
      const lockFile = path.join(dir, 'sessao.lock');
      acquireSessionLock({ lockFile, pid: 100, host: 'a' });
      acquireSessionLock({ lockFile, pid: 200, host: 'a', isProcessAlive: dead });
      assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, 200);

      // Outro computador (ou contêiner): não dá para ver o processo; vale a renovação.
      assert.throws(() => acquireSessionLock({ lockFile, pid: 300, host: 'b', isProcessAlive: dead }), SessionLockedError);
      const old = new Date(Date.now() - 3 * 60_000);
      fs.utimesSync(lockFile, old, old);
      acquireSessionLock({ lockFile, pid: 300, host: 'b' });
      assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).host, 'b');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('a renovação mantém a trava viva; arquivo ilegível recente bloqueia, antigo é substituído', () => {
    const dir = tmp();
    try {
      const lockFile = path.join(dir, 'sessao.lock');
      const lock = acquireSessionLock({ lockFile, pid: 100, host: 'a' });
      const old = new Date(Date.now() - 3 * 60_000);
      fs.utimesSync(lockFile, old, old);
      lock.heartbeat();
      assert.ok(Date.now() - fs.statSync(lockFile).mtimeMs < 5_000);
      assert.throws(() => acquireSessionLock({ lockFile, pid: 200, host: 'b' }), SessionLockedError);

      fs.writeFileSync(lockFile, '{quebrado');
      assert.throws(() => acquireSessionLock({ lockFile, pid: 200, host: 'b' }), SessionLockedError);
      fs.utimesSync(lockFile, old, old);
      acquireSessionLock({ lockFile, pid: 200, host: 'b' });
      assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, 200);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

// Servidor real com o dublê do Baileys (tests/helpers/fake-baileys), dois processos na mesma sessão.
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function startCrm(authDir) {
  const workDir = tmp();
  const controlPort = await freePort();
  const token = randomBytes(24).toString('hex');
  const srv = await startServer({
    workDir,
    env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true', WHATSAPP_AUTH_DIR: authDir,
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
    }
  });
  const control = `http://127.0.0.1:${controlPort}`;
  const headers = { 'x-fake-token': token };
  return {
    srv,
    sockets: async () => (await json(await fetch(control + '/state', { headers }))).sockets.length,
    status: async () => json(await fetch(srv.base + '/api/whatsapp/status')),
    connect: () => fetch(srv.base + '/api/whatsapp/connect', { method: 'POST' }),
    async shutdownControl() {
      if (!srv.alive) return;
      await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => undefined);
    },
    async stop() { await this.shutdownControl(); await srv.stop(); fs.rmSync(workDir, { recursive: true, force: true }); }
  };
}

async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

describe('F1.7 — dois processos do CRM na mesma sessão', () => {
  test('o segundo não abre a sessão (409, diagnóstico claro); depois que o primeiro cai, o segundo assume', async () => {
    const shared = tmp();
    const authDir = path.join(shared, 'baileys');
    fs.mkdirSync(authDir);
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const first = await startCrm(authDir);
    let second;
    try {
      await until(async () => (await first.sockets()) === 1);
      assert.ok(fs.existsSync(authDir + '.lock'), 'trava ao lado da pasta da sessão');

      second = await startCrm(authDir);
      const locked = await until(async () => { const s = await second.status(); return s.lastConnectionDiagnosis?.error === 'session_locked' && s; });
      assert.equal(locked.connected, false);
      assert.doesNotMatch(JSON.stringify(locked), /"pid"|host/);
      const res = await second.connect();
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /Outra instância do CRM/);
      assert.equal(await second.sockets(), 0, 'o segundo nunca criou socket');

      // Queda do primeiro (kill -9): mesmo computador, processo morto → trava abandonada.
      await first.shutdownControl();
      await first.srv.crash();
      assert.equal((await second.connect()).status, 200);
      assert.equal(await second.sockets(), 1);
      assert.ok(fs.existsSync(authDir + '.lock'));
    } finally {
      await first.stop();
      if (second) await second.stop();
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });

  test('desconectar pelo CRM libera a trava para outra instância', async () => {
    const shared = tmp();
    const authDir = path.join(shared, 'baileys');
    fs.mkdirSync(authDir);
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const crm = await startCrm(authDir);
    try {
      await until(async () => (await crm.sockets()) === 1);
      assert.ok(fs.existsSync(authDir + '.lock'));
      await fetch(crm.srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
      assert.equal(fs.existsSync(authDir + '.lock'), false);
    } finally {
      await crm.stop();
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });
});
