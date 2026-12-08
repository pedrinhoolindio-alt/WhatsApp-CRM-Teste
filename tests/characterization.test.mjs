// Testes de caracterização (Fase 0).
//
// Eles registram o comportamento ATUAL do sistema em 07/12/2026, commit 5a0742f,
// sem julgar se é o comportamento desejado. Quando uma etapa futura mudar algo de
// propósito, o teste correspondente deve ser atualizado no mesmo PR, com a mudança
// explicada. Itens marcados "COMPORTAMENTO ATUAL" que parecem falhas estão listados em
// docs/auditoria/comportamento-atual.md e NÃO foram corrigidos nesta etapa.
//
// Os testes não usam credenciais, não conectam o WhatsApp e não enviam mensagens.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { io } from 'socket.io-client';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV } from './helpers/owner.mjs';

const PREVIEW_USER = { id: 'ai-studio-preview', name: 'Administrador (preview)', email: 'preview@local.test', role: 'admin', active: true };

describe('modo desenvolvimento com bypass explicitamente habilitado', () => {
  let srv;
  before(async () => { srv = await startServer({ env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true' } }); });
  after(async () => { await srv?.stop(); });

  test('GET /api/health é público e só informa que o processo está vivo (S1)', async () => {
    const res = await fetch(srv.base + '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { ok: true });
  });

  test('GET /api/whatsapp/status (admin) informa WhatsApp desconectado', async () => {
    const res = await fetch(srv.base + '/api/whatsapp/status');
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.connected, false);
    assert.equal(body.connecting, false);
    assert.equal(body.hasQr, false);
    assert.equal(body.socketAvailable, true);
  });

  test('bypass explícito: /api/auth/me devolve o administrador de preview', async () => {
    const res = await fetch(srv.base + '/api/auth/me');
    assert.equal(res.status, 200);
    assert.deepEqual((await json(res)).user, PREVIEW_USER);
  });

  test('GET /api/conversations começa vazio (conversas ficam só em memória)', async () => {
    const res = await fetch(srv.base + '/api/conversations');
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), []);
  });

  test('GET /api/contacts começa vazio', async () => {
    const res = await fetch(srv.base + '/api/contacts');
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), []);
  });

  test('envio de texto com WhatsApp desconectado responde 409', async () => {
    const res = await fetch(srv.base + '/api/messages/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'teste', to: '5585999990000' })
    });
    assert.equal(res.status, 409);
    assert.equal((await json(res)).error, 'WhatsApp não está conectado.');
  });

  test('envio de anexo com WhatsApp desconectado responde 409', async () => {
    const res = await fetch(srv.base + '/api/messages/send-media?to=5585999990000', {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'arquivo ficticio'
    });
    assert.equal(res.status, 409);
  });

  test('iniciar conversa com WhatsApp desconectado responde 409', async () => {
    const res = await fetch(srv.base + '/api/contacts/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '5585999990000' })
    });
    assert.equal(res.status, 409);
  });

  test('editar contato sem trocar telefone grava em data/contacts.json', async () => {
    const res = await fetch(srv.base + '/api/contacts/' + encodeURIComponent('5585999990001@s.whatsapp.net'), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crmName: 'Contato Ficticio' })
    });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.ok, true);
    assert.equal(body.name, 'Contato Ficticio');
    assert.equal(body.contact.phone, '5585999990001');
    assert.equal(body.contact.id, '5585999990001');

    const file = path.join(srv.dataDir, 'contacts.json');
    assert.ok(existsSync(file), 'contacts.json deveria existir');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].crmName, 'Contato Ficticio');

    const list = await json(await fetch(srv.base + '/api/contacts'));
    assert.equal(list.length, 1);
  });

  test('editar contato com telefone inválido responde 400', async () => {
    const res = await fetch(srv.base + '/api/contacts/abc', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ crmName: 'X', phone: '123' })
    });
    assert.equal(res.status, 400);
  });

  test('assumir, transferir e mudar status de conversa inexistente responde 404', async () => {
    for (const action of ['claim', 'assign', 'status']) {
      const res = await fetch(srv.base + '/api/conversations/inexistente/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      assert.equal(res.status, 404, action);
    }
  });

  test('anexo com id inválido responde 400 e id desconhecido responde 404', async () => {
    assert.equal((await fetch(srv.base + '/api/media/abc')).status, 400);
    assert.equal((await fetch(srv.base + '/api/media/00000000-0000-0000-0000-000000000000')).status, 404);
  });

  test('COMPORTAMENTO ATUAL: rotas de campanhas não estão ligadas ao servidor', async () => {
    const res = await fetch(srv.base + '/api/campaigns', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 404);
  });

  test('desconectar sem sessão ativa responde ok', async () => {
    const res = await fetch(srv.base + '/api/whatsapp/disconnect', { method: 'POST' });
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { ok: true });
  });

  test('rotas desconhecidas fora de /api devolvem a página do app (SPA)', async () => {
    const res = await fetch(srv.base + '/qualquer-rota');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<div id="root">/);
  });

  test('bypass explícito: Socket.IO aceita preview e envia status e histórico', async () => {
    const events = await new Promise((resolve, reject) => {
      const seen = {};
      const client = io(srv.base, { transports: ['websocket'], reconnection: false });
      const timer = setTimeout(() => finish(reject, new Error('sem eventos em 10s')), 10_000);
      const finish = (fn, value) => { clearTimeout(timer); client.close(); fn(value); };
      client.on('whatsapp:status', payload => { seen.status = payload; });
      client.on('whatsapp:history', payload => { seen.history = payload; finish(resolve, seen); });
      client.on('connect_error', error => finish(reject, error));
    });
    assert.deepEqual(events.status, { connected: false, connecting: false, status: 'disconnected' });
    assert.deepEqual(events.history, []);
  });

  test('tela administrativa: /api/users responde sem Firebase e o processo continua de pé', async () => {
    const res = await fetch(srv.base + '/api/users');
    assert.equal(res.status, 200);
    assert.deepEqual(await json(res), { users: [] });
    const create = await fetch(srv.base + '/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(create.status, 410);
    assert.ok(srv.alive, srv.output);
  });

  test('o servidor continua de pé depois de todas as chamadas acima', () => {
    assert.ok(srv.alive, srv.output);
  });
});

describe('modo produção (NODE_ENV=production), sem Firebase e com acesso do proprietário configurado', () => {
  let srv;
  before(async () => { srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } }); });
  after(async () => { await srv?.stop(); });

  test('GET /api/health continua público', async () => {
    const res = await fetch(srv.base + '/api/health');
    assert.equal(res.status, 200);
  });

  test('/api/auth/me sem cookie responde 401', async () => {
    const res = await fetch(srv.base + '/api/auth/me');
    assert.equal(res.status, 401);
    assert.deepEqual(await json(res), { user: null });
  });

  test('rotas protegidas sem cookie respondem 401', async () => {
    for (const route of ['/api/conversations', '/api/contacts']) {
      const res = await fetch(srv.base + route);
      assert.equal(res.status, 401, route);
      assert.equal((await json(res)).error, 'Sessão expirada. Entre novamente.');
    }
  });

  test('Socket.IO sem cookie é recusado', async () => {
    const error = await new Promise(resolve => {
      const client = io(srv.base, { transports: ['websocket'], reconnection: false });
      const timer = setTimeout(() => finish(new Error('timeout')), 10_000);
      const finish = value => { clearTimeout(timer); client.close(); resolve(value); };
      client.on('connect', () => finish(null));
      client.on('connect_error', err => finish(err));
    });
    assert.ok(error, 'deveria recusar a conexão');
    assert.equal(error.message, 'Não autenticado');
  });

  test('o servidor continua de pé depois das chamadas sem cookie', () => {
    assert.ok(srv.alive, srv.output);
  });

  // R2 eliminado (Issue #51): sem Firebase não há mais consulta externa que derrube o processo.
  test('R2: login errado, cookie inventado e /api/users não derrubam o processo', async () => {
    const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'x@y.z', password: 'qualquer-coisa-123' }) });
    assert.equal(login.status, 401);
    for (const route of ['/api/auth/me', '/api/users', '/api/conversations']) {
      const res = await fetch(srv.base + route, { headers: { cookie: 'conversacrm_session=inventado' } });
      assert.equal(res.status, 401, route);
    }
    const health = await fetch(srv.base + '/api/health');
    assert.equal(health.status, 200);
    assert.ok(srv.alive, srv.output);
  });
});


describe('autenticação obrigatória sem bypass explícito', () => {
  for (const nodeEnv of ['development', 'test']) {
    test(`HTTP e Socket.IO exigem sessão com NODE_ENV=${nodeEnv}`, async () => {
      const srv = await startServer({ env: { NODE_ENV: nodeEnv, CRM_DEV_AUTH_BYPASS: '' } });
      try {
        const me = await fetch(srv.base + '/api/auth/me');
        assert.equal(me.status, 401);
        assert.deepEqual(await json(me), { user: null });

        const protectedRoute = await fetch(srv.base + '/api/conversations');
        assert.equal(protectedRoute.status, 401);

        const socketError = await new Promise(resolve => {
          const client = io(srv.base, { transports: ['websocket'], reconnection: false });
          const timer = setTimeout(() => finish(new Error('timeout')), 10_000);
          const finish = value => { clearTimeout(timer); client.close(); resolve(value); };
          client.on('connect', () => finish(null));
          client.on('connect_error', finish);
        });
        assert.ok(socketError, 'Socket.IO deveria recusar conexão sem sessão');
        assert.equal(socketError.message, 'Não autenticado');
        assert.ok(srv.alive, srv.output);
      } finally {
        await srv.stop();
      }
    });
  }


  test('flag não habilita bypass quando NODE_ENV não é development', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'test', CRM_DEV_AUTH_BYPASS: 'true' } });
    try {
      const response = await fetch(srv.base + '/api/auth/me');
      assert.equal(response.status, 401);
      assert.deepEqual(await json(response), { user: null });
    } finally {
      await srv.stop();
    }
  });

  test('produção recusa iniciar quando CRM_DEV_AUTH_BYPASS=true', async () => {
    await assert.rejects(
      () => startServer({ env: { NODE_ENV: 'production', CRM_DEV_AUTH_BYPASS: 'true' } }),
      /CRM_DEV_AUTH_BYPASS=true não é permitido/
    );
  });
});
