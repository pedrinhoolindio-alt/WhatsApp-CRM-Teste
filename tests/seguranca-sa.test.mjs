// PR S-A da revisão pré-deploy: S1 (health público mínimo), S2/S8 (permissões de data/ e
// da sessão do WhatsApp) e S7 (logs e diagnóstico sem número nem prefixos de chaves).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, json } from './helpers/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = file => statSync(file).mode & 0o777;

describe('S1: health público mínimo e diagnóstico só para administrador', () => {
  test('sem sessão, /api/health devolve só { ok: true } e o diagnóstico exige login', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'test' } });
    try {
      const health = await fetch(srv.base + '/api/health');
      assert.deepEqual(await json(health), { ok: true });
      const status = await fetch(srv.base + '/api/whatsapp/status');
      assert.equal(status.status, 401);
    } finally { await srv.stop(); }
  });
});

describe('S2/S8: permissões das pastas de dados e da sessão', () => {
  test('pastas de dados, anexos e sessão nascem 0700', { skip: process.platform === 'win32' }, async () => {
    const srv = await startServer({ env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' } });
    try {
      const authDir = path.join(path.dirname(srv.dataDir), 'baileys');
      for (const dir of [srv.dataDir, path.join(srv.dataDir, 'media'), authDir]) assert.equal(mode(dir), 0o700, dir);
    } finally { await srv.stop(); }
  });

  test('pastas e arquivos que já existiam abertos são fechados na partida', { skip: process.platform === 'win32' }, async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'crm-perm-'));
    const dataDir = path.join(work, 'data');
    const authDir = path.join(work, 'auth');
    mkdirSync(dataDir, { recursive: true }); mkdirSync(authDir, { recursive: true });
    chmodSync(dataDir, 0o755); chmodSync(authDir, 0o755);
    writeFileSync(path.join(dataDir, 'contacts.json'), '[]', { mode: 0o644 });
    writeFileSync(path.join(authDir, 'creds.json'), '{}', { mode: 0o644 });
    const srv = await startServer({ env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true', CRM_DATA_DIR: dataDir, WHATSAPP_AUTH_DIR: authDir } });
    try {
      assert.equal(mode(dataDir), 0o700);
      assert.equal(mode(authDir), 0o700);
      assert.equal(mode(path.join(dataDir, 'contacts.json')), 0o600);
      assert.equal(mode(path.join(authDir, 'creds.json')), 0o600);
    } finally { await srv.stop(); rmSync(work, { recursive: true, force: true }); }
  });
});

describe('S7: logs e diagnóstico sem dados sensíveis', () => {
  test('server.ts não registra número do WhatsApp nem prefixos de chaves', () => {
    const source = readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
    assert.doesNotMatch(source, /meId\s*:/, 'meId em log');
    assert.doesNotMatch(source, /advSecretKey[^\n]*\.slice\(/, 'prefixo da advSecretKey');
    assert.doesNotMatch(source, /signedIdentityKey[^\n]*\.slice\(/, 'prefixo da chave de identidade');
    assert.doesNotMatch(source, /qr(Adv|Identity)\w*Fp/, 'prefixo de chave tirado do QR');
  });

  test('o QR Code só é enviado a administradores', () => {
    const source = readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
    assert.doesNotMatch(source, /io\.emit\(\s*'whatsapp:qr'/);
  });
});
