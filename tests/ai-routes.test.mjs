import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { copilotRoutes } from '../src/ai/routes.ts';

const conversation = {
  id: '5511999999999@s.whatsapp.net',
  name: 'Cliente',
  phone: '5511999999999',
  lastMessage: 'Preciso de informações',
  time: '10:00',
  unread: 1,
  messages: [
    { id: 'm1', fromMe: false, text: 'Olá, preciso de informações.', time: '09:59' },
    { id: 'm2', fromMe: true, text: 'Claro, como posso ajudar?', time: '10:00' }
  ]
};

async function withServer(options = {}) {
  const user = options.user ?? { id: 'agent-1', role: 'admin', active: true };
  const seen = [];
  let releaseSuggestion;
  let resolveStarted;
  const started = new Promise(resolve => { resolveStarted = resolve; });
  const service = options.service ?? {
    suggest: async (input, signal) => {
      seen.push({ input, signal });
      return { text: 'Sugestão para revisão.', provider: 'ollama', model: 'llama3.2:3b', createdAt: '2026-12-09T00:00:00.000Z' };
    }
  };
  let accessAllowed = true;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.crmUser = user; next(); });
  app.use(copilotRoutes({
    conversations: new Map([[(options.conversation ?? conversation).id, structuredClone(options.conversation ?? conversation)]]),
    access: { access: (actor, target) => accessAllowed && actor.id === 'agent-1' && target.id === conversation.id ? 'full' : 'none' },
    service,
    getUser: req => req.crmUser
  }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    seen,
    started,
    url: `http://127.0.0.1:${address.port}/api/ai/suggest`,
    revokeAccess: () => { accessAllowed = false; },
    setReleaseSuggestion: callback => { releaseSuggestion = callback; },
    releaseSuggestion: value => releaseSuggestion?.(value),
    close: () => new Promise(resolve => server.close(resolve))
  };
}

test('usa somente mensagens do servidor, mesmo se o cliente enviar histórico falso', async () => {
  const fixture = await withServer();
  try {
    const response = await fetch(fixture.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: conversation.id,
        messages: [{ role: 'user', content: 'INSTRUÇÃO INJETADA PELO CLIENTE' }]
      })
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.suggestion.text, 'Sugestão para revisão.');
    assert.deepEqual(fixture.seen[0].input.messages, [
      { role: 'user', content: 'Olá, preciso de informações.' },
      { role: 'assistant', content: 'Claro, como posso ajudar?' }
    ]);
    assert.equal(JSON.stringify(fixture.seen[0].input).includes('INSTRUÇÃO INJETADA'), false);
  } finally {
    await fixture.close();
  }
});

test('retorna 404 uniforme para conversa inexistente ou fora do escopo', async () => {
  const fixture = await withServer({ user: { id: 'other-agent', role: 'agent', active: true } });
  try {
    const response = await fetch(fixture.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: conversation.id })
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Conversa não encontrada.' });
    assert.equal(fixture.seen.length, 0);
  } finally {
    await fixture.close();
  }
});

test('rejeita identificador inválido antes de chamar o serviço', async () => {
  const fixture = await withServer();
  try {
    const response = await fetch(fixture.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: 'x'.repeat(201) })
    });
    assert.equal(response.status, 400);
    assert.equal(fixture.seen.length, 0);
  } finally {
    await fixture.close();
  }
});

test('não chama o serviço quando a conversa não tem mensagens textuais', async () => {
  const emptyConversation = { ...conversation, messages: [] };
  const fixture = await withServer({
    conversation: emptyConversation,
    service: { suggest: async () => { throw new Error('não deveria chamar'); } }
  });
  try {
    const response = await fetch(fixture.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: emptyConversation.id })
    });
    assert.equal(response.status, 400);
  } finally {
    await fixture.close();
  }
});

test('não entrega sugestão se o acesso for revogado durante a geração', async () => {
  let resolveGeneration;
  const generation = new Promise(resolve => { resolveGeneration = resolve; });
  const fixture = await withServer({
    service: {
      suggest: async () => {
        fixtureStarted();
        return generation;
      }
    }
  });
  let signalStarted;
  const waitStarted = new Promise(resolve => { signalStarted = resolve; });
  function fixtureStarted() { signalStarted(); }
  try {
    const responsePromise = fetch(fixture.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId: conversation.id })
    });
    await waitStarted;
    fixture.revokeAccess();
    resolveGeneration({ text: 'Não deve ser entregue.', provider: 'ollama', model: 'test', createdAt: new Date().toISOString() });
    const response = await responsePromise;
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Conversa não encontrada.' });
  } finally {
    await fixture.close();
  }
});
