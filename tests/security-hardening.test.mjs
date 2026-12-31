// Testes de endurecimento de segurança do CRM:
// 1. RBAC admin-only + auditoria nas rotas /api/apps/*
// 2. Rate limit por origem contra força bruta no webhook /api/apps/webhook/:appId
// 3. Bloqueio de renderização inline de SVG/conteúdo ativo + CSP sandbox em /api/media/:id
// 4. Limite de sessões em memória/disco e cooldown local de reenvio OTP no AppFlowEngine
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import { AppRegistry } from '../src/apps/registry.js';
import { createQuasarStudioConnector } from '../src/apps/quasar-studio.js';
import { AppFlowEngine } from '../src/apps/flow-engine.js';
import { AppReminderScheduler } from '../src/apps/reminder-scheduler.js';
import { appRoutes } from '../src/apps/routes.js';
import { mediaRoutes } from '../src/crm/routes/media.js';
import { AuditLog } from '../src/ops/audit-log.js';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockConnector() {
  return createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'chave-webhook-teste-forte',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.acao === 'crm_consultar') return { ok: true, status: 200, async json() { return { encontrado: false, ja_testou: false }; } };
      if (body.acao === 'crm_enviar_codigo') return { ok: true, status: 200, async json() { return { enviado: true, expira_em: '2026-12-31T23:59:59Z' }; } };
      if (body.acao === 'crm_link') return { ok: true, status: 200, async json() { return { id: 'c1', codigo_convite: 'xyz', link_acesso: 'https://studio.quasaria.com.br/entrar/#convite=xyz' }; } };
      if (body.acao === 'criar_pix') return { ok: true, status: 200, async json() { return { pagamento_id: 'p1', status: 'pending', valor_centavos: 4990, descricao: 'P2', pix_copia_cola: 'pix', qr_base64: null, ticket_url: null, expira_em: null }; } };
      if (body.acao === 'crm_avisos') return { ok: true, status: 200, async json() { return { clientes: [] }; } };
      return { ok: true, status: 200, async json() { return {}; } };
    }
  });
}

test('RBAC: atendente recebe 403 em /api/apps/* e recusa é registrada na auditoria; admin recebe 200', async () => {
  const dir = tempDir('crm-sec-apps-');
  const audit = new AuditLog(path.join(dir, 'audit'));
  const connector = makeMockConnector();
  const registry = new AppRegistry([connector]);
  const scheduler = new AppReminderScheduler({
    enabled: true,
    registry,
    stateFile: path.join(dir, 'reminders.json'),
    sendToPhone: async () => true
  });

  let activeUser = { id: 'u-agent', name: 'Atendente', email: 'agent@crm.test', role: 'agent', active: true, kind: 'user', permissions: [] };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.crmUser = activeUser;
    next();
  });
  app.use(appRoutes({
    registry,
    scheduler,
    autoFlowEnabled: () => true,
    remindersEnabled: () => true,
    sendToPhone: async () => true,
    audit
  }));

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    for (const [method, endpoint, body] of [
      ['GET', '/api/apps', null],
      ['GET', '/api/apps/quasar-studio/client?phone=85999998888', null],
      ['POST', '/api/apps/quasar-studio/pix', { clientId: 'c1', type: 'plano', plan: 'video' }],
      ['POST', '/api/apps/quasar-studio/link', { clientId: 'c1' }],
      ['POST', '/api/apps/quasar-studio/reminders/run', {}]
    ]) {
      const r = await fetch(base + endpoint, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      assert.equal(r.status, 403, `Atendente deveria receber 403 em ${method} ${endpoint}`);
    }

    const month = new Date().toISOString().slice(0, 7);
    const deniedEvents = audit.query({ month, result: 'denied' }).events;
    assert.ok(deniedEvents.length >= 5, 'Recusas em /api/apps/* devem aparecer na auditoria');

    // Agora como admin: rotas autorizadas funcionam normalmente
    activeUser = { id: 'owner', name: 'Admin', email: 'admin@crm.test', role: 'admin', active: true };
    const rList = await fetch(`${base}/api/apps`);
    assert.equal(rList.status, 200);
    const rClient = await fetch(`${base}/api/apps/quasar-studio/client?phone=85999998888`);
    assert.equal(rClient.status, 200);
    const rLink = await fetch(`${base}/api/apps/quasar-studio/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'c1' })
    });
    assert.equal(rLink.status, 200);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('Webhook /api/apps/webhook/:appId aplica rate limit 429 após 5 chaves inválidas da mesma origem', async () => {
  const dir = tempDir('crm-sec-wh-');
  const connector = makeMockConnector();
  const registry = new AppRegistry([connector]);
  const scheduler = new AppReminderScheduler({
    enabled: true,
    registry,
    stateFile: path.join(dir, 'reminders.json'),
    sendToPhone: async () => true
  });

  const app = express();
  app.use(express.json());
  app.use(appRoutes({
    registry,
    scheduler,
    autoFlowEnabled: () => true,
    remindersEnabled: () => true,
    sendToPhone: async () => true
  }));

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${srv.address().port}/api/apps/webhook/quasar-studio`;
  try {
    for (let i = 0; i < 5; i++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'errada' },
        body: JSON.stringify({ evento: 'pagamento_aprovado', pagamento_id: 'p1', tipo: 'plano' })
      });
      assert.equal(res.status, 401);
    }
    const blocked = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Quasar-Crm-Key': 'errada' },
      body: JSON.stringify({ evento: 'pagamento_aprovado', pagamento_id: 'p1', tipo: 'plano' })
    });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('Anexos SVG são baixados como attachment application/octet-stream com CSP sandbox; PNG segue inline seguro', async () => {
  const dir = tempDir('crm-sec-media-');
  const svgId = '11111111-1111-4111-8111-111111111111';
  const pngId = '22222222-2222-4222-8222-222222222222';
  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  fs.writeFileSync(path.join(dir, `${svgId}.svg`), svgBytes);
  fs.writeFileSync(path.join(dir, `${pngId}.png`), pngBytes);

  const mediaFiles = new Map([
    [svgId, {
      id: svgId, kind: 'image', originalName: 'evil.svg', mimetype: 'image/svg+xml',
      size: svgBytes.length, url: `/api/media/${svgId}`, createdAt: new Date().toISOString(),
      storageName: `${svgId}.svg`, sha256: crypto.createHash('sha256').update(svgBytes).digest('hex')
    }],
    [pngId, {
      id: pngId, kind: 'image', originalName: 'ok.png', mimetype: 'image/png',
      size: pngBytes.length, url: `/api/media/${pngId}`, createdAt: new Date().toISOString(),
      storageName: `${pngId}.png`, sha256: crypto.createHash('sha256').update(pngBytes).digest('hex')
    }]
  ]);

  const app = express();
  app.use((req, _res, next) => {
    req.crmUser = { id: 'owner', name: 'Admin', email: 'admin@crm.test', role: 'admin', active: true };
    next();
  });
  app.use(mediaRoutes({
    mediaDir: dir,
    mediaFiles,
    conversations: new Map(),
    canViewConversation: () => true
  }));

  const srv = http.createServer(app);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const svgRes = await fetch(`${base}/api/media/${svgId}`);
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('content-type'), 'application/octet-stream');
    assert.match(svgRes.headers.get('content-disposition') || '', /^attachment;/);
    assert.equal(svgRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');

    const pngRes = await fetch(`${base}/api/media/${pngId}`);
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get('content-type'), 'image/png');
    assert.match(pngRes.headers.get('content-disposition') || '', /^inline;/);
    assert.equal(pngRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('AppFlowEngine aplica cooldown de 60s no reenviar OTP e respeita teto maxSessions', async () => {
  const dir = tempDir('crm-sec-flow-');
  const stateFile = path.join(dir, 'flows.json');
  let otpCalls = 0;
  let clock = 1_700_000_000_000;
  const sent = [];

  const connector = createQuasarStudioConnector({
    supabaseUrl: 'https://fake.supabase.co',
    apiKey: 'segredo-crm-123',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.acao === 'crm_consultar') return { ok: true, status: 200, async json() { return { encontrado: false, ja_testou: false }; } };
      if (body.acao === 'crm_enviar_codigo') {
        otpCalls += 1;
        return { ok: true, status: 200, async json() { return { enviado: true, expira_em: '2026-12-31T23:59:59Z' }; } };
      }
      return { ok: true, status: 200, async json() { return {}; } };
    }
  });

  const engine = new AppFlowEngine({
    enabled: true,
    registry: new AppRegistry([connector]),
    stateFile,
    maxSessions: 3,
    otpResendCooldownMs: 60_000,
    now: () => clock,
    sendText: async (m) => { sent.push(m); return true; }
  });

  const chat = { conversationId: '5585999000001@s.whatsapp.net', phone: '5585999000001' };
  await engine.handleIncomingText({ ...chat, text: 'Quasar' });
  await engine.handleIncomingText({ ...chat, text: 'Maria Silva' });
  await engine.handleIncomingText({ ...chat, text: 'maria@exemplo.com' });
  assert.equal(otpCalls, 1);

  // Reenvio imediato (10s depois) é bloqueado localmente
  clock += 10_000;
  await engine.handleIncomingText({ ...chat, text: 'reenviar' });
  assert.equal(otpCalls, 1);
  assert.match(sent.at(-1).text, /Aguarde \*50 segundos\*/);

  // Após 60s o reenvio é liberado
  clock += 51_000;
  await engine.handleIncomingText({ ...chat, text: 'reenviar' });
  assert.equal(otpCalls, 2);

  // Flood de conversas nunca ultrapassa maxSessions (3) no disco
  for (let i = 2; i <= 6; i++) {
    clock += 1_000;
    await engine.handleIncomingText({
      conversationId: `558599900000${i}@s.whatsapp.net`,
      phone: `558599900000${i}`,
      text: 'Quasar'
    });
  }
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(Object.keys(saved).length, 3);
});
