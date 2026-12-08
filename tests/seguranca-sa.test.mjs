// PR S-A da revisão pré-deploy: S1 (health público mínimo), S2/S8 (permissões de data/ e
// da sessão do WhatsApp) e S7 (logs e diagnóstico sem número nem prefixos de chaves).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync as mkdir2, symlinkSync } from 'node:fs';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { restrictTree, whatsappStatusHandler, emitToAdmins, sanitizeExternalError } from '../src/whatsapp/hardening.ts';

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

function fakeRes() {
  return { statusCode: 200, body: undefined, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

describe('S1: autorização da rota de diagnóstico por papel', () => {
  const status = { connected: false, connecting: false, hasQr: false, socketAvailable: true, lastConnectionDiagnosis: null };
  for (const [role, expected] of [['admin', 200], ['supervisor', 403], ['agent', 403]]) {
    test(`${role} recebe ${expected}`, () => {
      const res = fakeRes();
      whatsappStatusHandler(() => status, () => ({ role }))({}, res);
      assert.equal(res.statusCode, expected);
      if (expected === 200) assert.deepEqual(res.body, status);
      else assert.equal(res.body.connected, undefined, 'nada do diagnóstico vaza no 403');
    });
  }
  test('sem usuário recebe 401', () => {
    const res = fakeRes();
    whatsappStatusHandler(() => status, () => undefined)({}, res);
    assert.equal(res.statusCode, 401);
  });

  test('com o login real do proprietário (produção) a rota responde 200', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
    try {
      const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: TEST_OWNER.email, password: TEST_OWNER.password }) });
      assert.equal(login.status, 200);
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
      const res = await fetch(srv.base + '/api/whatsapp/status', { headers: { cookie } });
      assert.equal(res.status, 200);
      const body = await json(res);
      assert.equal(body.connected, false);
      assert.equal(body.lastConnectionDiagnosis, null);
    } finally { await srv.stop(); }
  });
});

describe('S7: QR só para administradores e erros externos sanitizados', () => {
  test('emitToAdmins alcança só sockets de administrador', () => {
    const received = [];
    const socket = role => ({ data: { crmUser: role ? { role } : undefined }, emit: (event, payload) => received.push([role, event, payload]) });
    emitToAdmins([socket('admin'), socket('supervisor'), socket('agent'), socket(null), socket('admin')], 'whatsapp:qr', 'data:image/png;base64,xyz');
    assert.deepEqual(received.map(([role]) => role), ['admin', 'admin']);
  });

  test('sanitizeExternalError remove números e jids e limita o tamanho', () => {
    assert.equal(sanitizeExternalError('Stream Errored (conflict) 5585999990000@s.whatsapp.net'), 'Stream Errored (conflict) [jid]');
    assert.equal(sanitizeExternalError('falha para 5585999990000'), 'falha para [número]');
    assert.equal(sanitizeExternalError('x'.repeat(500)).length, 200);
    assert.equal(sanitizeExternalError(''), null);
    assert.equal(sanitizeExternalError(undefined), null);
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

describe('S2/S8: árvore inteira, sem seguir links', () => {
  test('subpastas e arquivos internos são fechados; link simbólico para fora não é seguido', { skip: process.platform === 'win32' }, () => {
    const work = mkdtempSync(path.join(tmpdir(), 'crm-tree-'));
    try {
      const root = path.join(work, 'data');
      const sub = path.join(root, 'media', 'antigos');
      mkdir2(sub, { recursive: true });
      chmodSync(root, 0o755); chmodSync(path.join(root, 'media'), 0o755); chmodSync(sub, 0o755);
      writeFileSync(path.join(sub, 'foto.jpg'), 'x', { mode: 0o644 });
      const outside = path.join(work, 'fora.txt');
      writeFileSync(outside, 'x', { mode: 0o644 });
      symlinkSync(outside, path.join(root, 'link-para-fora'));
      restrictTree(root);
      assert.equal(mode(root), 0o700);
      assert.equal(mode(path.join(root, 'media')), 0o700);
      assert.equal(mode(sub), 0o700);
      assert.equal(mode(path.join(sub, 'foto.jpg')), 0o600);
      assert.equal(mode(outside), 0o644, 'o alvo do link (fora da pasta) não foi alterado');
    } finally { rmSync(work, { recursive: true, force: true }); }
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
