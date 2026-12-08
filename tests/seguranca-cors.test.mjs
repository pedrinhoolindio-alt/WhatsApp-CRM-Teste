// F1.3 (R9/S6, S9): CORS por lista de origens, origem conferida no Socket.IO e nas rotas que
// mudam dados, e cabeçalhos de segurança.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { startServer } from './helpers/server.mjs';
import { OWNER_ENV } from './helpers/owner.mjs';
import { readAllowedOrigins, isAllowedOrigin, CONTENT_SECURITY_POLICY } from '../src/security/http-security.ts';

const EVIL = 'https://pagina-de-terceiro.example';

function socketResult(base, origin) {
  return new Promise(resolve => {
    const client = io(base, { transports: ['websocket'], reconnection: false, extraHeaders: origin ? { Origin: origin } : {} });
    const timer = setTimeout(() => finish('timeout'), 10_000);
    const finish = value => { clearTimeout(timer); client.close(); resolve(value); };
    client.on('connect', () => finish('conectou'));
    client.on('connect_error', () => finish('recusado'));
  });
}

describe('regras de origem', () => {
  test('CRM_ALLOWED_ORIGINS: vazio, válido e inválido', () => {
    assert.equal(readAllowedOrigins({}).size, 0);
    assert.deepEqual([...readAllowedOrigins({ CRM_ALLOWED_ORIGINS: 'https://crm.exemplo.com.br, http://localhost:5173' })],
      ['https://crm.exemplo.com.br', 'http://localhost:5173']);
    assert.throws(() => readAllowedOrigins({ CRM_ALLOWED_ORIGINS: 'http://crm.exemplo.com.br' }), /https/);
    assert.throws(() => readAllowedOrigins({ CRM_ALLOWED_ORIGINS: 'https://crm.exemplo.com.br/app' }), /sem caminho/);
    assert.throws(() => readAllowedOrigins({ CRM_ALLOWED_ORIGINS: 'qualquer coisa' }), /não é uma origem válida/);
  });

  test('aceita a própria origem (Host ou X-Forwarded-Host) e a lista; recusa o resto', () => {
    const req = { headers: { host: 'localhost:3000', 'x-forwarded-host': 'meu-codespace-3000.app.github.dev' } };
    const allowed = new Set(['https://crm.exemplo.com.br']);
    assert.equal(isAllowedOrigin(undefined, req, allowed), true);
    assert.equal(isAllowedOrigin('http://localhost:3000', req, allowed), true);
    assert.equal(isAllowedOrigin('https://meu-codespace-3000.app.github.dev', req, allowed), true);
    assert.equal(isAllowedOrigin('https://crm.exemplo.com.br', req, allowed), true);
    assert.equal(isAllowedOrigin(EVIL, req, allowed), false);
    assert.equal(isAllowedOrigin('null', req, allowed), false);
    assert.equal(isAllowedOrigin('lixo', req, allowed), false);
  });
});

describe('servidor sem origens extras', () => {
  let srv;
  before(async () => { srv = await startServer({ env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' } }); });
  after(async () => { await srv?.stop(); });

  test('não devolve cabeçalhos CORS para origem de terceiro', async () => {
    const res = await fetch(srv.base + '/api/conversations', { headers: { Origin: EVIL } });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('access-control-allow-credentials'), null);
  });

  test('rota que muda dados recusa origem de terceiro e aceita a própria', async () => {
    const evil = await fetch(srv.base + '/api/whatsapp/disconnect', { method: 'POST', headers: { Origin: EVIL } });
    assert.equal(evil.status, 403);
    const own = await fetch(srv.base + '/api/whatsapp/disconnect', { method: 'POST', headers: { Origin: srv.base } });
    assert.equal(own.status, 200);
    const noOrigin = await fetch(srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
    assert.equal(noOrigin.status, 200);
  });

  test('Socket.IO recusa origem de terceiro e aceita a própria', async () => {
    assert.equal(await socketResult(srv.base, EVIL), 'recusado');
    assert.equal(await socketResult(srv.base, srv.base), 'conectou');
  });

  test('cabeçalhos de segurança presentes; CSP e bloqueio de moldura ficam fora do desenvolvimento', async () => {
    const res = await fetch(srv.base + '/api/health');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('x-frame-options'), null, 'a pré-visualização do Codespaces usa moldura');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('content-security-policy'), null);
  });
});

describe('servidor com origem extra liberada', () => {
  test('a origem da lista recebe CORS com credenciais e conecta no Socket.IO', async () => {
    const allowed = 'https://crm.exemplo.com.br';
    const srv = await startServer({ env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true', CRM_ALLOWED_ORIGINS: allowed } });
    try {
      const res = await fetch(srv.base + '/api/conversations', { headers: { Origin: allowed } });
      assert.equal(res.headers.get('access-control-allow-origin'), allowed);
      assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
      assert.equal(await socketResult(srv.base, allowed), 'conectou');
      assert.equal(await socketResult(srv.base, EVIL), 'recusado');
    } finally { await srv.stop(); }
  });

  test('CRM_ALLOWED_ORIGINS inválida impede a partida', async () => {
    await assert.rejects(() => startServer({ env: { NODE_ENV: 'development', CRM_ALLOWED_ORIGINS: 'http://inseguro.example' } }), /CRM_ALLOWED_ORIGINS/);
  });
});

describe('produção', () => {
  test('CSP e HSTS presentes, sem script inline nem moldura de terceiros', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
    try {
      const res = await fetch(srv.base + '/api/health');
      assert.equal(res.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY);
      assert.match(CONTENT_SECURITY_POLICY, /script-src 'self'(;|$)/);
      assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'none'/);
      // Fontes locais (sem Google Fonts): a política não libera nenhum servidor de terceiros.
      assert.doesNotMatch(CONTENT_SECURITY_POLICY, /https?:\/\//);
      assert.match(res.headers.get('strict-transport-security'), /max-age=\d+/);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
    } finally { await srv.stop(); }
  });
});

test('o frontend não carrega nada de servidores de terceiros (fontes locais)', async () => {
  const { readFileSync } = await import('node:fs');
  for (const file of ['src/index.css', 'src/main.tsx', 'index.html']) {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /fonts\.(googleapis|gstatic)\.com/, file);
  }
});
