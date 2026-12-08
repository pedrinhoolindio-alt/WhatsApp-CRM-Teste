// F1.6 — falha de gravação nunca aparece como sucesso (unidades e rotas de atendimento).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { persistOrRevert, publicErrorMessage, StoreUnavailableError } from '../src/crm/durable.ts';
import { conversationRoutes } from '../src/crm/routes/conversations.ts';

describe('persistOrRevert', () => {
  test('sucesso não desfaz nada', () => {
    let reverted = false;
    persistOrRevert(() => {}, () => { reverted = true; }, 't');
    assert.equal(reverted, false);
  });

  test('falha na gravação desfaz a memória e repassa o erro original', () => {
    const original = new Error('disco');
    let reverted = false; let unavailable = 0;
    assert.throws(() => persistOrRevert(() => { throw original; }, () => { reverted = true; }, 't', () => { unavailable++; }), e => e === original);
    assert.equal(reverted, true);
    assert.equal(unavailable, 0);
  });

  test('falha na gravação E ao desfazer: erro distinto e aviso para o servidor parar de atender', () => {
    const original = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    const revertError = new Error('arquivo ilegível');
    const seen = [];
    assert.throws(
      () => persistOrRevert(() => { throw original; }, () => { throw revertError; }, 'contacts', e => seen.push(e)),
      e => e instanceof StoreUnavailableError && e.store === 'contacts' && e.writeError === original && e.revertError === revertError
    );
    assert.equal(seen.length, 1);
    assert.ok(seen[0] instanceof StoreUnavailableError);
    // A mensagem é genérica e pode ir para o navegador.
    assert.doesNotMatch(publicErrorMessage(seen[0], 'x'), /ENOSPC|ilegível/);
  });
});

describe('publicErrorMessage', () => {
  test('erro do sistema (com code) vira mensagem genérica; erro de regra mantém o texto', () => {
    const fsError = Object.assign(new Error("EISDIR: open '/srv/data/contacts.json.tmp'"), { code: 'EISDIR' });
    assert.equal(publicErrorMessage(fsError, 'Genérica.'), 'Genérica.');
    assert.equal(publicErrorMessage(new Error('WhatsApp não está conectado.'), 'Genérica.'), 'WhatsApp não está conectado.');
    assert.equal(publicErrorMessage('texto', 'Genérica.'), 'Genérica.');
    assert.equal(publicErrorMessage(new Error(''), 'Genérica.'), 'Genérica.');
  });
});

describe('rotas de atendimento com falha de gravação', () => {
  test('assumir, transferir e mudar status respondem 500 sem emitir histórico; a memória volta ao estado salvo', async () => {
    const conversations = new Map([['c1', { id: 'c1', name: 'Um', phone: '', lastMessage: '', time: '', unread: 0, messages: [] }]]);
    const assignments = new Map();
    let durable = new Map();
    let emits = 0; let failNext = true;
    const saveAssignments = () => persistOrRevert(
      () => { if (failNext) throw Object.assign(new Error('ENOSPC: /data'), { code: 'ENOSPC' }); durable = new Map(assignments); },
      () => { assignments.clear(); for (const [k, v] of durable) assignments.set(k, v); },
      'assignments'
    );
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.crmUser = { id: 'admin', name: 'Admin', role: 'admin', active: true, email: '' }; next(); });
    app.use(conversationRoutes({
      conversations, assignments, saveAssignments,
      emitConversationHistory: () => { emits++; },
      withAssignment: c => ({ ...c, ...(assignments.get(c.id) || { status: 'queue' }) }),
      visibleConversations: () => [...conversations.values()],
      access: { resolve: id => conversations.get(id), access: () => 'full' },
      assignableUser: () => null
    }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (url, body) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    try {
      for (const [url, body] of [['/api/conversations/c1/claim'], ['/api/conversations/c1/assign', {}], ['/api/conversations/c1/status', { status: 'in_progress' }]]) {
        const res = await post(url, body);
        assert.equal(res.status, 500, url);
        assert.deepEqual(await res.json(), { error: 'Não foi possível salvar o atendimento. Tente novamente.' });
        assert.equal(assignments.size, 0, url);
      }
      assert.equal(emits, 0);
      failNext = false;
      assert.equal((await post('/api/conversations/c1/claim')).status, 200);
      assert.equal(emits, 1);
      assert.equal(durable.get('c1').status, 'in_progress');
    } finally { await new Promise(r => server.close(r)); }
  });
});
