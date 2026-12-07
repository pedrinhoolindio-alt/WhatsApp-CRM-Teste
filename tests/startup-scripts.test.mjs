import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(base, child, output) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Launcher encerrou antes de ficar pronto:\n' + output());
    try {
      const response = await fetch(base + '/api/health');
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Launcher não ficou pronto em 30 segundos:\n' + output());
}

test('npm run dev habilita preview somente com CRM_DEV_AUTH_BYPASS=true explícito', async () => {
  const port = await freePort();
  const workDir = mkdtempSync(path.join(tmpdir(), 'crm-dev-script-'));
  const child = spawn(process.execPath, ['scripts/run-server.mjs', 'dev'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      CRM_DEV_AUTH_BYPASS: 'true',
      PORT: String(port),
      CRM_DATA_DIR: path.join(workDir, 'data'),
      WHATSAPP_AUTH_DIR: path.join(workDir, 'baileys'),
      GOOGLE_APPLICATION_CREDENTIALS: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const base = 'http://127.0.0.1:' + port;
  try {
    await waitForHealth(base, child, () => logs);
    const response = await fetch(base + '/api/auth/me');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).user.id, 'ai-studio-preview');
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('npm start recusa CRM_DEV_AUTH_BYPASS=true em produção', async () => {
  const child = spawn(process.execPath, ['scripts/run-server.mjs', 'production'], {
    cwd: ROOT,
    env: { ...process.env, CRM_DEV_AUTH_BYPASS: 'true', NODE_ENV: 'development' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Launcher não recusou produção em tempo hábil')); }, 5000);
    child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(exitCode, 1);
  assert.match(logs, /CRM_DEV_AUTH_BYPASS=true não é permitido em produção/);
});

test('npm start serve build de produção com autenticação obrigatória', async () => {
  const port = await freePort();
  const workDir = mkdtempSync(path.join(tmpdir(), 'crm-prod-script-'));
  const env = { ...process.env, NODE_ENV: 'development', PORT: String(port),
    CRM_DATA_DIR: path.join(workDir, 'data'), WHATSAPP_AUTH_DIR: path.join(workDir, 'baileys'),
    GOOGLE_APPLICATION_CREDENTIALS: '' };
  delete env.CRM_DEV_AUTH_BYPASS;
  const child = spawn(process.execPath, ['scripts/run-server.mjs', 'production'], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const base = 'http://127.0.0.1:' + port;
  try {
    await waitForHealth(base, child, () => logs);
    const response = await fetch(base + '/api/auth/me');
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { user: null });
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
});
