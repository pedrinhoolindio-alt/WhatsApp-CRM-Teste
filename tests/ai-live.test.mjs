import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveCopilot } from '../src/ai/live.ts';

const conversation = {
  id: 'chat-1',
  name: 'Cliente',
  phone: '5511999999999',
  lastMessage: 'Quero saber sobre matrícula',
  time: '10:00',
  unread: 1,
  messages: [
    { id: 'm1', fromMe: false, text: 'Quero saber sobre matrícula', time: '10:00' }
  ]
};

const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

test('emite sugestão somente para sockets com acesso completo', async () => {
  const fullSocket = { data: { crmUser: { id: 'agent-1', role: 'admin', active: true } }, events: [], emit(event, payload) { this.events.push({ event, payload }); } };
  const previewSocket = { data: { crmUser: { id: 'agent-2', role: 'agent', active: true } }, events: [], emit(event, payload) { this.events.push({ event, payload }); } };
  const sockets = [fullSocket, previewSocket];
  const seen = [];
  const live = createLiveCopilot({
    enabled: true,
    waitMs: 10,
    maxWaitMs: 30,
    conversations: new Map([[conversation.id, structuredClone(conversation)]]),
    access: { access: user => user.id === 'agent-1' ? 'full' : 'preview' },
    service: { suggest: async input => {
      seen.push(input);
      return { text: 'Explique as opções de matrícula.', provider: 'ollama', model: 'llama3.2:3b', createdAt: '2026-12-09T00:00:00.000Z' };
    } },
    sockets: () => sockets
  });
  try {
    live.push(conversation.id, 'Quero saber sobre matrícula');
    await wait();
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].messages, [{ role: 'user', content: 'Quero saber sobre matrícula' }]);
    assert.equal(fullSocket.events.length, 1);
    assert.equal(fullSocket.events[0].event, 'crm:copilot:suggestion');
    assert.equal(previewSocket.events.length, 0);
  } finally {
    live.dispose();
  }
});

test('não aciona provedor nem agenda trabalho quando o Copiloto está desativado', async () => {
  let calls = 0;
  const live = createLiveCopilot({
    enabled: false,
    waitMs: 10,
    maxWaitMs: 30,
    conversations: new Map([[conversation.id, structuredClone(conversation)]]),
    access: { access: () => 'full' },
    service: { suggest: async () => { calls += 1; throw new Error('não deveria chamar'); } },
    sockets: () => []
  });
  live.push(conversation.id, 'Olá');
  await wait(40);
  assert.equal(calls, 0);
  assert.equal(live.pendingCount(), 0);
  live.dispose();
});
