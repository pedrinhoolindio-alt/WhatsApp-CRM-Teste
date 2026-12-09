import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveCopilot } from '../src/ai/live.ts';

const makeConversation = (id = 'chat-1') => ({
  id,
  name: 'Cliente',
  phone: '5511999999999',
  lastMessage: 'Quero saber sobre matrícula',
  time: '10:00',
  unread: 1,
  messages: [
    { id: 'm1', fromMe: false, text: 'Quero saber sobre matrícula', time: '10:00' }
  ]
});

const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
const suggestion = text => ({ text, provider: 'ollama', model: 'llama3.2:3b', createdAt: '2026-12-09T00:00:00.000Z' });
const fullSocket = () => ({
  data: { crmUser: { id: 'agent-1', role: 'admin', active: true } },
  events: [],
  emit(event, payload) { this.events.push({ event, payload }); }
});

test('emite sugestão somente para sockets com acesso completo', async () => {
  const full = fullSocket();
  const preview = { ...fullSocket(), data: { crmUser: { id: 'agent-2', role: 'agent', active: true } } };
  const sockets = [full, preview];
  const seen = [];
  const live = createLiveCopilot({
    enabled: true,
    waitMs: 10,
    maxWaitMs: 30,
    conversations: new Map([['chat-1', makeConversation()]]),
    access: { access: user => user.id === 'agent-1' ? 'full' : 'preview' },
    service: { suggest: async input => {
      seen.push(input);
      return suggestion('Explique as opções de matrícula.');
    } },
    sockets: () => sockets
  });
  try {
    live.push('chat-1', 'Quero saber sobre matrícula');
    await wait();
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].messages, [{ role: 'user', content: 'Quero saber sobre matrícula' }]);
    assert.equal(full.events.length, 1);
    assert.equal(full.events[0].event, 'crm:copilot:suggestion');
    assert.equal(preview.events.length, 0);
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
    conversations: new Map([['chat-1', makeConversation()]]),
    access: { access: () => 'full' },
    service: { suggest: async () => { calls += 1; throw new Error('não deveria chamar'); } },
    sockets: () => [fullSocket()]
  });
  live.push('chat-1', 'Olá');
  await wait(40);
  assert.equal(calls, 0);
  assert.equal(live.pendingCount(), 0);
  live.dispose();
});

test('processa mensagem recebida durante geração ativa sem perder a segunda sugestão', async () => {
  const chat = makeConversation();
  const sockets = [fullSocket()];
  const calls = [];
  let releaseFirst;
  const firstGeneration = new Promise(resolve => { releaseFirst = resolve; });
  const live = createLiveCopilot({
    enabled: true,
    waitMs: 10,
    maxWaitMs: 30,
    conversations: new Map([[chat.id, chat]]),
    access: { access: () => 'full' },
    service: { suggest: async input => {
      calls.push(input);
      if (calls.length === 1) return firstGeneration;
      return suggestion('Segunda resposta');
    } },
    sockets: () => sockets
  });
  try {
    live.push(chat.id, 'Primeira mensagem');
    await wait(30);
    assert.equal(calls.length, 1);

    chat.messages.push({ id: 'm2', fromMe: false, text: 'Também quero saber os documentos', time: '10:01' });
    live.push(chat.id, 'Também quero saber os documentos');
    await wait(30);
    assert.equal(calls.length, 1, 'a segunda geração deve aguardar a primeira');

    releaseFirst(suggestion('Primeira resposta'));
    await wait(50);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].messages, [
      { role: 'user', content: 'Quero saber sobre matrícula' },
      { role: 'user', content: 'Também quero saber os documentos' }
    ]);
    assert.equal(sockets[0].events.length, 2);
  } finally {
    live.dispose();
  }
});

test('enfileira conversas quando o limite global de gerações é atingido', async () => {
  const chats = [makeConversation('chat-1'), makeConversation('chat-2'), makeConversation('chat-3')];
  const conversations = new Map(chats.map(chat => [chat.id, chat]));
  const sockets = [fullSocket()];
  const releases = [];
  const calls = [];
  const live = createLiveCopilot({
    enabled: true,
    waitMs: 10,
    maxWaitMs: 30,
    conversations,
    access: { access: () => 'full' },
    service: { suggest: async input => {
      calls.push(input);
      return new Promise(resolve => releases.push(resolve));
    } },
    sockets: () => sockets
  });
  try {
    for (const chat of chats) live.push(chat.id, `Mensagem ${chat.id}`);
    await wait(40);
    assert.equal(calls.length, 2);
    releases.shift()(suggestion('Liberada'));
    await wait(30);
    assert.equal(calls.length, 3, 'a terceira conversa deve iniciar quando uma vaga liberar');
  } finally {
    live.dispose();
    for (const release of releases) release(suggestion('Encerrada'));
  }
});

test('aborta geração em andamento ao encerrar o Copiloto e não emite resultado', async () => {
  const socket = fullSocket();
  let receivedSignal;
  const live = createLiveCopilot({
    enabled: true,
    waitMs: 10,
    maxWaitMs: 30,
    conversations: new Map([['chat-1', makeConversation()]]),
    access: { access: () => 'full' },
    service: { suggest: (_input, signal) => {
      receivedSignal = signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    } },
    sockets: () => [socket]
  });
  live.push('chat-1', 'Olá');
  await wait(30);
  assert.ok(receivedSignal);
  live.dispose();
  await wait(10);
  assert.equal(receivedSignal.aborted, true);
  assert.equal(socket.events.length, 0);
});

test('aborta geração quando o último socket autorizado se desconecta', async () => {
  const socket = fullSocket();
  const sockets = [socket];
  let receivedSignal;
  const live = createLiveCopilot({
    enabled: true,
    waitMs: 10,
    maxWaitMs: 30,
    conversations: new Map([['chat-1', makeConversation()]]),
    access: { access: () => 'full' },
    service: { suggest: (_input, signal) => {
      receivedSignal = signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    } },
    sockets: () => sockets
  });
  live.push('chat-1', 'Olá');
  await wait(30);
  sockets.splice(0, 1);
  live.disconnect(socket);
  await wait(10);
  assert.equal(receivedSignal.aborted, true);
  live.dispose();
});
