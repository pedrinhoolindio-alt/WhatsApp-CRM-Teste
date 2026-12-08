// F1.7 — uma sessão do WhatsApp por processo: trava ao lado da pasta da sessão.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { acquireSessionLock, SessionLockedError } from '../src/whatsapp/session-lock.ts';
import { startServer, json } from './helpers/server.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-trava-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = () => true;
const dead = () => false;

const current = dir => {
  const gens = fs.readdirSync(dir).map(n => /^(\d+)\.json$/.exec(n)).filter(Boolean).map(m => Number(m[1]));
  const gen = Math.max(...gens);
  return { gen, file: path.join(dir, `${gen}.json`), record: JSON.parse(fs.readFileSync(path.join(dir, `${gen}.json`), 'utf8')) };
};
const age = (file, ms) => { const old = new Date(Date.now() - ms); fs.utimesSync(file, old, old); };

describe('F1.7 — trava da sessão (unidade)', () => {
  test('aquisição exclusiva com token; outro processo vivo é recusado; só a própria aquisição libera', () => {
    const dir = tmp();
    try {
      const lockFile = path.join(dir, 'sessao.lock');
      const lock = acquireSessionLock({ lockFile, pid: 100, host: 'a', isProcessAlive: alive });
      assert.equal(fs.statSync(lockFile).mode & 0o777, 0o700);
      const first = current(lockFile);
      assert.equal(fs.statSync(first.file).mode & 0o777, 0o600);
      assert.equal(first.record.pid, 100);
      assert.equal(first.record.token, lock.token);
      assert.ok(lock.owned());
      assert.throws(() => acquireSessionLock({ lockFile, pid: 200, host: 'a', isProcessAlive: alive }), SessionLockedError);
      // Mesmo pid e computador NÃO bastam (pid reutilizado): a reentrância é pela aquisição (token).
      assert.throws(() => acquireSessionLock({ lockFile, pid: 100, host: 'a', isProcessAlive: alive }), SessionLockedError);

      lock.release();
      assert.equal(lock.owned(), false);
      assert.equal(current(lockFile).record.released, true, 'o dono libera');
      const next = acquireSessionLock({ lockFile, pid: 100, host: 'a', isProcessAlive: alive });
      // Aquisição antiga do mesmo pid/computador não renova nem apaga a trava nova.
      assert.equal(lock.heartbeat(), false);
      lock.release();
      assert.equal(current(lockFile).record.token, next.token);
      assert.ok(next.owned());
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('trava abandonada: processo morto no mesmo computador, ou sem renovação há mais de 2 minutos', () => {
    const dir = tmp();
    try {
      const lockFile = path.join(dir, 'sessao.lock');
      const a = acquireSessionLock({ lockFile, pid: 100, host: 'a' });
      const b = acquireSessionLock({ lockFile, pid: 200, host: 'a', isProcessAlive: dead });
      assert.equal(current(lockFile).record.pid, 200);
      assert.equal(a.owned(), false);

      // Outro computador (ou contêiner): não dá para ver o processo; vale a renovação.
      assert.throws(() => acquireSessionLock({ lockFile, pid: 300, host: 'b', isProcessAlive: dead }), SessionLockedError);
      age(current(lockFile).file, 3 * 60_000);
      const c = acquireSessionLock({ lockFile, pid: 300, host: 'b' });
      assert.equal(current(lockFile).record.host, 'b');
      // O dono antigo, que estava pausado, não renova nem libera a trava do novo dono.
      assert.equal(b.heartbeat(), false);
      b.release();
      assert.equal(current(lockFile).record.token, c.token);
      assert.ok(c.owned());
      // Gerações antigas são limpas; ficam no máximo a atual e a anterior.
      assert.ok(fs.readdirSync(lockFile).filter(n => n.endsWith('.json')).length <= 2);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('a renovação mantém a trava viva; registro ilegível recente bloqueia, antigo é substituído', () => {
    const dir = tmp();
    try {
      const lockFile = path.join(dir, 'sessao.lock');
      const lock = acquireSessionLock({ lockFile, pid: 100, host: 'a' });
      age(current(lockFile).file, 3 * 60_000);
      assert.equal(lock.heartbeat(), true);
      assert.ok(Date.now() - fs.statSync(current(lockFile).file).mtimeMs < 5_000);
      assert.throws(() => acquireSessionLock({ lockFile, pid: 200, host: 'b' }), SessionLockedError);

      const { file } = current(lockFile);
      fs.writeFileSync(file, '{quebrado');
      assert.throws(() => acquireSessionLock({ lockFile, pid: 200, host: 'b' }), SessionLockedError);
      age(file, 3 * 60_000);
      acquireSessionLock({ lockFile, pid: 200, host: 'b' });
      assert.equal(current(lockFile).record.pid, 200);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('recuperador atrasado: decidiu com a trava antiga, mas outro tomou antes; ele não derruba o novo dono', () => {
    for (const scenario of ['dono morto no mesmo computador', 'renovação vencida em outro computador']) {
      const dir = tmp();
      try {
        const lockFile = path.join(dir, 'sessao.lock');
        acquireSessionLock({ lockFile, pid: 100, host: 'a' });
        if (scenario.startsWith('renovação')) age(current(lockFile).file, 3 * 60_000);
        const opts = scenario.startsWith('dono') ? { host: 'a', isProcessAlive: pid => pid !== 100 } : { host: 'b', isProcessAlive: alive };
        let winner;
        // B decide que a trava está abandonada; antes de publicar, A (outro recuperador) toma a trava.
        assert.throws(() => acquireSessionLock({
          lockFile, pid: 300, ...opts,
          beforeClaim: () => { winner ??= acquireSessionLock({ lockFile, pid: 200, ...opts }); }
        }), SessionLockedError, scenario);
        assert.ok(winner.owned(), scenario);
        assert.equal(current(lockFile).record.token, winner.token, scenario);
        assert.equal(winner.heartbeat(), true, scenario);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });

  test('aquisições simultâneas de processos isolados sobre trava abandonada: exatamente um vence', async () => {
    const moduleUrl = pathToFileURL(path.resolve('src/whatsapp/session-lock.ts')).href;
    for (const scenario of ['morto', 'vencida']) {
      const dir = tmp();
      try {
        const lockFile = path.join(dir, 'sessao.lock');
        // Dono antigo: pid que não existe no mesmo computador, ou registro de outro computador sem renovação.
        acquireSessionLock({ lockFile, pid: 2 ** 22 + 7, host: scenario === 'morto' ? os.hostname() : 'outro', isProcessAlive: alive });
        if (scenario === 'vencida') age(current(lockFile).file, 3 * 60_000);
        const startAt = Date.now() + 1500;
        const code = `
          const { acquireSessionLock, SessionLockedError } = await import(${JSON.stringify(moduleUrl)});
          while (Date.now() < ${startAt}) {}
          try { const l = acquireSessionLock({ lockFile: ${JSON.stringify(lockFile)} }); console.log('WON ' + l.token); setTimeout(() => {}, 1500); }
          catch (e) { console.log(e instanceof SessionLockedError ? 'LOCKED' : 'ERR ' + e.message); }`;
        const runs = Array.from({ length: 8 }, () => new Promise((resolve, reject) => {
          const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
          let out = '';
          child.stdout.on('data', d => { out += d; });
          child.on('error', reject);
          child.on('exit', () => resolve(out.trim()));
        }));
        const results = await Promise.all(runs);
        const won = results.filter(r => r.startsWith('WON '));
        assert.equal(won.length, 1, `${scenario}: ${results.join(' | ')}`);
        assert.equal(results.filter(r => r === 'LOCKED').length, 7, `${scenario}: ${results.join(' | ')}`);
        assert.equal(current(lockFile).record.token, won[0].slice(4), 'a trava final é do vencedor');
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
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

async function startCrm(authDir, extraEnv = {}) {
  const workDir = tmp();
  const controlPort = await freePort();
  const token = randomBytes(24).toString('hex');
  const srv = await startServer({
    workDir,
    env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true', WHATSAPP_AUTH_DIR: authDir,
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim(),
      ...extraEnv
    }
  });
  const control = `http://127.0.0.1:${controlPort}`;
  const headers = { 'x-fake-token': token };
  return {
    srv,
    sockets: async () => (await json(await fetch(control + '/state', { headers }))).sockets.length,
    end: statusCode => fetch(control + '/end', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', statusCode }) }).then(r => r.json()),
    fakeSockets: async () => (await json(await fetch(control + '/state', { headers }))).sockets,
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
      assert.equal(current(authDir + '.lock').record.released, true);
      // Outra instância (aqui, o próprio teste) adquire na hora, sem esperar 2 minutos.
      assert.doesNotThrow(() => acquireSessionLock({ lockFile: authDir + '.lock', isProcessAlive: alive }));
    } finally {
      await crm.stop();
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });

  test('perder a trava para outra instância encerra o socket, sem logout e sem reconexão automática', async () => {
    for (const scenario of ['trava tomada enquanto o processo roda', 'processo suspenso além do prazo e retomado']) {
      const shared = tmp();
      const authDir = path.join(shared, 'baileys');
      fs.mkdirSync(authDir);
      fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
      const crm = await startCrm(authDir, { WHATSAPP_SESSION_LOCK_HEARTBEAT_MS: '100', WHATSAPP_RECONNECT_DELAYS_MS: '20' });
      const lockDir = authDir + '.lock';
      try {
        await until(async () => (await crm.sockets()) === 1);
        await until(async () => (await crm.status()).connected === true || (await crm.fakeSockets())[0]);
        let thief;
        if (scenario.startsWith('trava tomada')) {
          // Outra instância publica a geração seguinte (como se tivesse vencido a disputa).
          const { gen } = current(lockDir);
          fs.writeFileSync(path.join(lockDir, `${gen + 1}.json`), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'outra-instancia', startedAt: new Date().toISOString() }));
        } else {
          // Processo antigo pausado; o novo (outro computador) vê a renovação vencida e assume.
          crm.srv.pause();
          try {
            await sleep(300);
            thief = acquireSessionLock({ lockFile: lockDir, host: 'outro-computador', staleMs: 200, isProcessAlive: alive });
          } finally { crm.srv.resume(); }
        }

        const stopped = await until(async () => { const s = await crm.status(); return s.reconnect?.stopped === 'lock_lost' && s; });
        assert.equal(stopped.connected, false, scenario);
        assert.equal(stopped.lastConnectionDiagnosis?.error, 'session_lock_lost', scenario);
        const [old] = await crm.fakeSockets();
        assert.equal(old.ended, true, `${scenario}: socket antigo encerrado`);
        assert.equal(old.loggedOut, false, `${scenario}: sem logout`);
        assert.ok(fs.existsSync(path.join(authDir, 'creds.json')), `${scenario}: credenciais mantidas`);

        // Nenhuma reconexão automática nem renovação da trava alheia.
        await sleep(500);
        assert.equal(await crm.sockets(), 1, `${scenario}: nenhum socket novo`);
        assert.equal((await crm.status()).reconnect?.stopped, 'lock_lost');
        const owner = current(lockDir).record;
        assert.equal(owner.token, thief ? thief.token : 'outra-instancia', `${scenario}: a nova aquisição continua dona`);
        if (thief) assert.ok(thief.owned());

        // "Conectar" precisa adquirir a trava de novo: com a outra instância viva, 409.
        assert.equal((await crm.connect()).status, 409, scenario);
        assert.equal(await crm.sockets(), 1, scenario);
      } finally {
        await crm.stop();
        fs.rmSync(shared, { recursive: true, force: true });
      }
    }
  });

  test('perder a trava com a recriação do 515 pendente: não recria o socket, mesmo se a trava for liberada logo depois', async () => {
    const shared = tmp();
    const authDir = path.join(shared, 'baileys');
    fs.mkdirSync(authDir);
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const crm = await startCrm(authDir, { WHATSAPP_SESSION_LOCK_HEARTBEAT_MS: '50', WHATSAPP_RECONNECT_DELAYS_MS: '20' });
    const lockDir = authDir + '.lock';
    try {
      await until(async () => (await crm.sockets()) === 1);
      // 515: o servidor agenda a recriação do socket para daqui a 500 ms...
      await crm.end(515);
      // ...e, antes disso, outra instância toma a trava.
      const { gen } = current(lockDir);
      fs.writeFileSync(path.join(lockDir, `${gen + 1}.json`), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'outra-instancia', startedAt: new Date().toISOString() }));
      await until(async () => (await crm.status()).reconnect?.stopped === 'lock_lost', 400);
      // A outra instância libera em seguida: a trava fica livre antes do timer do 515 vencer.
      fs.writeFileSync(path.join(lockDir, `${gen + 2}.json`), JSON.stringify({ token: 'outra-instancia', released: true }));

      await sleep(1200);
      assert.equal(await crm.sockets(), 1, 'nenhum socket novo depois do 515');
      const status = await crm.status();
      assert.equal(status.connected, false);
      assert.equal(status.reconnect?.stopped, 'lock_lost');
      assert.equal(current(lockDir).record.released, true, 'a instância antiga não readquiriu a trava sozinha');

      // "Conectar" explícito volta a funcionar, adquirindo a trava livre.
      assert.equal((await crm.connect()).status, 200);
      await until(async () => (await crm.sockets()) === 2);
    } finally {
      await crm.stop();
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });
});
