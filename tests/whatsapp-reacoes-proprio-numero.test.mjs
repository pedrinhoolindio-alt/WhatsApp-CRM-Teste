// Reações do WhatsApp aparecem sobre a mensagem reagida (não como mensagem nova) e a conversa
// do número conectado com ele mesmo ("Mensagem para mim") nunca vira atendimento.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIncomingHandlers } from '../src/whatsapp/incoming.ts';
import { applyReaction, getReaction, isOwnChat } from '../src/whatsapp/messages.ts';
import { upsertContactIn } from '../src/crm/stores.ts';

const JID = '5585999990001@s.whatsapp.net';
const ME = { id: '5585988887777:14@s.whatsapp.net', lid: '123456789012345:14@lid' };
const now = () => Math.floor(Date.now() / 1000);

function makeEnv() {
  const conversations = new Map(); const contacts = new Map(); const events = []; const queue = []; const customer = [];
  const handlers = createIncomingHandlers({
    mediaDir: fs.mkdtempSync(path.join(os.tmpdir(), 'crm-reacao-')), maxIncomingMediaBytes: 1024, mediaFiles: new Map(), conversations,
    persistMediaIndex: () => {}, processingIncomingMessageIds: new Set(),
    upsertContact: input => upsertContactIn(contacts, input),
    emitConversationEvent: (event, payload) => events.push({ event, payload }),
    downloadMediaMessage: async () => { throw new Error('sem download'); }, baileysLogger: {},
    recordQueueEntry: id => queue.push(id), recordCustomerMessage: id => customer.push(id)
  });
  return { ...handlers, conversations, events, queue, customer };
}
const text = (id, body, fromMe = false, remoteJid = JID) => ({ key: { remoteJid, id, fromMe }, messageTimestamp: now(), message: { conversation: body } });
const reaction = (id, targetId, emoji, fromMe = false) => ({ key: { remoteJid: JID, id, fromMe }, messageTimestamp: now(), message: { reactionMessage: { key: { remoteJid: JID, id: targetId }, text: emoji } } });
const socket = { user: ME };

test('reação do cliente vai para a mensagem reagida, sem mensagem nova, não lida, fila ou SLA', async () => {
  const env = makeEnv();
  await env.processIncomingMessage(text('M1', 'Seu pedido saiu', true), 'notify', socket);
  const before = { queue: env.queue.length, customer: env.customer.length };
  await env.processIncomingMessage(reaction('R1', 'M1', '👍'), 'notify', socket);
  const conv = env.conversations.get(JID);
  assert.equal(conv.messages.length, 1);
  assert.equal(conv.unread, 0);
  assert.deepEqual(conv.messages[0].reactions, [{ fromMe: false, emoji: '👍' }]);
  assert.equal(env.queue.length, before.queue);
  assert.equal(env.customer.length, before.customer);
  const update = env.events.at(-1);
  assert.equal(update.event, 'whatsapp:message-updated');
  assert.deepEqual(update.payload, { chatId: JID, id: 'M1', reactions: [{ fromMe: false, emoji: '👍' }] });
});

test('trocar e remover a reação; reação de mensagem desconhecida é ignorada', async () => {
  const env = makeEnv();
  await env.processIncomingMessage(text('M1', 'oi'), 'notify', socket);
  await env.processIncomingMessage(reaction('R1', 'M1', '👍'), 'notify', socket);
  await env.processIncomingMessage(reaction('R2', 'M1', '❤️'), 'notify', socket);
  await env.processIncomingMessage(reaction('R3', 'M1', '😂', true), 'notify', socket);
  assert.deepEqual(env.conversations.get(JID).messages[0].reactions, [{ fromMe: false, emoji: '❤️' }, { fromMe: true, emoji: '😂' }]);
  await env.processIncomingMessage(reaction('R4', 'M1', ''), 'notify', socket);
  assert.deepEqual(env.conversations.get(JID).messages[0].reactions, [{ fromMe: true, emoji: '😂' }]);
  await env.processIncomingMessage(reaction('R5', 'NAO-EXISTE', '👍'), 'notify', socket);
  assert.equal(env.conversations.get(JID).messages.length, 1);
});

test('conversa com o próprio número (número ou LID, nos dois sentidos) não entra no CRM', async () => {
  const env = makeEnv();
  await env.processIncomingMessage(text('S1', 'lembrete', true, '5585988887777@s.whatsapp.net'), 'notify', socket);
  await env.processIncomingMessage(text('S2', 'nota', false, '123456789012345@lid'), 'notify', socket);
  assert.equal(env.conversations.size, 0);
  assert.equal(env.queue.length, 0);
  await env.processIncomingMessage(text('C1', 'cliente'), 'notify', socket);
  assert.equal(env.conversations.size, 1);
});

test('isOwnChat compara número com número e LID com LID', () => {
  assert.equal(isOwnChat(['5585988887777@s.whatsapp.net'], ME), true);
  assert.equal(isOwnChat(['5585988887777:3@s.whatsapp.net'], ME), true);
  assert.equal(isOwnChat(['123456789012345@lid'], ME), true);
  assert.equal(isOwnChat(['5585988887777@lid'], ME), false);
  assert.equal(isOwnChat([JID], ME), false);
  assert.equal(isOwnChat([JID], undefined), false);
});

test('getReaction e applyReaction', () => {
  assert.deepEqual(getReaction({ message: { reactionMessage: { key: { id: 'A' }, text: '🙏' } } }), { targetId: 'A', emoji: '🙏' });
  assert.equal(getReaction({ message: { conversation: 'oi' } }), null);
  assert.deepEqual(applyReaction(undefined, false, '👍'), [{ fromMe: false, emoji: '👍' }]);
  assert.deepEqual(applyReaction([{ fromMe: false, emoji: '👍' }], false, ''), []);
});
