// F1.6 — recuperação de conversas e mensagens: horário real, ordem, duplicidade e
// mensagens chegando durante a restauração. Dublê do fluxo; sem rede e sem conta real.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createFakeFlow, FAKE_FLOW_URL } from './helpers/fake-flow.mjs';
import { PowerAutomateClient, FlowTableTransport, FlowFileTransport } from '../src/storage/onedrive/power-automate.ts';
import { createOneDriveRepositories } from '../src/storage/onedrive/repositories.ts';
import { SpreadsheetMirror } from '../src/storage/spreadsheet-mirror.ts';
import { readHistoryFromSpreadsheets, mergeRestoredHistory, sortByTime } from '../src/storage/spreadsheet-restore.ts';
import { messageTimestampMs } from '../src/whatsapp/messages.ts';
import Long from 'long';
import { createIncomingHandlers } from '../src/whatsapp/incoming.ts';
import { upsertContactIn } from '../src/crm/stores.ts';

const ORG = 'org-f16';
const ctx = { organizationId: ORG, actor: { id: 'teste', role: 'admin' } };
const JID = '5585999990001@s.whatsapp.net';
const T = minute => `2026-12-08T10:${String(minute).padStart(2, '0')}:00.000Z`;

function repositoriesFor(fake) {
  const client = new PowerAutomateClient({ url: FAKE_FLOW_URL, fetch: fake.fetch, sleep: async () => {} });
  return createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) });
}
const conversationRow = (id, lastActivityAt) => ({
  id, channel: 'whatsapp', contactId: null, phone: id.split('@')[0], name: 'Contato', assignedTo: null, assignedName: null,
  assignedAt: null, status: 'queue', pipelineStage: null, lastMessagePreview: '', lastActivityAt
});
const messageRow = (id, createdAt) => ({
  id, conversationId: JID, externalId: id, direction: 'inbound', text: 'texto ' + id, attachmentId: null, status: 'received', createdAt
});
// Igual ao servidor: mensagem em memória com `at`.
const toMessage = m => ({ id: m.id, fromMe: m.fromMe, text: m.text, time: '', ...(Number.isFinite(Date.parse(m.createdAt)) ? { at: new Date(m.createdAt).toISOString() } : {}) });
const toConversation = (c, messages) => ({ id: c.id, name: c.name, phone: c.phone, lastMessage: c.lastMessage, time: '', unread: 0, messages });

describe('ordem por horário', () => {
  test('ordena de forma estável pelo horário', () => {
    const items = [{ id: 'b', at: T(2) }, { id: 'a', at: T(1) }, { id: 'c', at: T(2) }];
    assert.deepEqual(sortByTime(items, i => i.at).map(i => i.id), ['a', 'b', 'c']);
  });

  test('sem horário não trava a ordem: fica logo depois da anterior; sem anterior, no início', () => {
    const items = [{ id: 'x0' }, { id: 'b', at: T(2) }, { id: 'x', at: 'ontem' }, { id: 'a', at: T(1) }, { id: 'c', at: T(3) }];
    assert.deepEqual(sortByTime(items, i => i.at).map(i => i.id), ['x0', 'a', 'b', 'x', 'c']);
    // Determinístico: ordenar de novo não muda nada.
    const once = sortByTime(items, i => i.at);
    assert.deepEqual(sortByTime(once, i => i.at).map(i => i.id), once.map(i => i.id));
  });
});

describe('horário do WhatsApp (messageTimestamp)', () => {
  test('número, Long do protobuf, texto e bigint; zero é válido; ausente ou inválido dá null', () => {
    const seconds = 1_765_200_000;
    assert.equal(messageTimestampMs(seconds), seconds * 1000);
    assert.equal(messageTimestampMs(Long.fromNumber(seconds, true)), seconds * 1000);
    assert.equal(messageTimestampMs(Long.fromNumber(seconds)), seconds * 1000);
    assert.equal(messageTimestampMs(String(seconds)), seconds * 1000);
    assert.equal(messageTimestampMs(BigInt(seconds)), seconds * 1000);
    assert.equal(messageTimestampMs(0), 0);
    assert.equal(messageTimestampMs(Long.UZERO), 0);
    for (const bad of [undefined, null, '', 'ontem', -1, 1.5, NaN, Infinity, Long.fromNumber(-5), {}, 9e15]) {
      assert.equal(messageTimestampMs(bad), null, String(bad));
    }
  });

  test('recebimento: Long vira o horário certo; zero vira 1970; ausente usa a chegada', async () => {
    const conversations = new Map();
    const { processIncomingMessage } = createIncomingHandlers({
      mediaDir: fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f16-ts-')), maxIncomingMediaBytes: 1024, mediaFiles: new Map(),
      persistMediaIndex: () => {}, conversations, processingIncomingMessageIds: new Set(),
      upsertContact: input => upsertContactIn(new Map(), input), emitConversationEvent: () => {},
      downloadMediaMessage: async () => Readable.from([]), baileysLogger: {}
    });
    const sentAt = Math.floor(Date.now() / 1000) - 30;
    const item = (id, messageTimestamp) => ({ key: { remoteJid: JID, id, fromMe: false }, messageTimestamp, message: { conversation: id } });
    await processIncomingMessage(item('LONG', Long.fromNumber(sentAt, true)), 'notify', {});
    await processIncomingMessage(item('ZERO', 0), 'notify', {});
    const before = Date.now();
    await processIncomingMessage(item('SEM', undefined), 'notify', {});
    const byId = Object.fromEntries(conversations.get(JID).messages.map(m => [m.id, m]));
    assert.equal(byId.LONG.at, new Date(sentAt * 1000).toISOString());
    assert.equal(byId.ZERO.at, '1970-01-01T00:00:00.000Z');
    assert.ok(Date.parse(byId.SEM.at) >= before);
    // 'append' antigo (inclusive zero) continua ignorado, como antes.
    await processIncomingMessage(item('APPEND0', 0), 'append', {});
    await processIncomingMessage(item('APPENDLONG', Long.fromNumber(Math.floor(Date.now() / 1000), true)), 'append', {});
    const ids = conversations.get(JID).messages.map(m => m.id);
    assert.equal(ids.includes('APPEND0'), false);
    assert.equal(ids.includes('APPENDLONG'), true);
  });
});

describe('leitura das planilhas', () => {
  test('mensagens gravadas fora de ordem voltam ordenadas pelo horário; linha repetida entra uma vez', async () => {
    const fake = createFakeFlow();
    const repos = repositoriesFor(fake);
    await repos.conversations.save(ctx, conversationRow(JID, T(9)));
    for (const [id, minute] of [['m3', 3], ['m1', 1], ['m2', 2]]) await repos.messages.append(ctx, messageRow(id, T(minute)));
    fake.tables.get('Mensagens').push({ ...fake.tables.get('Mensagens')[0] });
    const result = await readHistoryFromSpreadsheets(repos, ORG);
    assert.deepEqual(result.conversations[0].messages.map(m => m.id), ['m1', 'm2', 'm3']);
  });
});

describe('restauração com mensagens chegando ao mesmo tempo', () => {
  test('mensagem recebida durante a leitura fica no lugar do seu horário e não duplica', () => {
    const current = new Map([[JID, { id: JID, name: 'Contato', phone: '5585999990001', lastMessage: 'm2', time: '', unread: 1, messages: [
      { id: 'm2', fromMe: false, text: 'nova', time: '', at: T(2) },
      { id: 'm4', fromMe: false, text: 'mais nova', time: '', at: T(4) }
    ] }]]);
    const restored = [{ id: JID, name: 'Contato', phone: '5585999990001', lastMessage: 'm3', lastActivityAt: T(3), status: 'queue',
      assignedTo: null, assignedName: null, assignedAt: null,
      messages: [1, 2, 3].map(n => ({ id: 'm' + n, fromMe: false, text: 'planilha m' + n, createdAt: T(n), attachmentId: null })) }];
    const applied = mergeRestoredHistory(current, restored, toConversation, toMessage, m => m.at);
    assert.deepEqual(applied, { conversationsAdded: 0, messagesAdded: 2 });
    const messages = current.get(JID).messages;
    assert.deepEqual(messages.map(m => m.id), ['m1', 'm2', 'm3', 'm4']);
    // A versão em memória vence: o texto de m2 não é trocado pelo da planilha.
    assert.equal(messages[1].text, 'nova');
    // Rodar de novo não acrescenta nada.
    assert.deepEqual(mergeRestoredHistory(current, restored, toConversation, toMessage, m => m.at), { conversationsAdded: 0, messagesAdded: 0 });
  });

  test('sem horário em memória (versão antiga), mantém a regra anterior: planilha antes', () => {
    const current = new Map([[JID, { id: JID, name: 'C', phone: '', lastMessage: '', time: '', unread: 0, messages: [{ id: 'm9', fromMe: false, text: '', time: '' }] }]]);
    const restored = [{ id: JID, name: 'C', phone: '', lastMessage: '', lastActivityAt: T(1), status: 'queue', assignedTo: null, assignedName: null, assignedAt: null,
      messages: [{ id: 'm1', fromMe: false, text: '', createdAt: T(1), attachmentId: null }] }];
    mergeRestoredHistory(current, restored, toConversation, toMessage, m => m.at);
    assert.deepEqual(current.get(JID).messages.map(m => m.id), ['m1', 'm9']);
  });
});

describe('restauração com histórico antigo misturado', () => {
  test('legado sem horário + recuperada da planilha + chegada durante a leitura: todas no lugar, sem duplicar', () => {
    const current = new Map([[JID, { id: JID, name: 'C', phone: '', lastMessage: '', time: '', unread: 0, messages: [
      { id: 'L', fromMe: false, text: 'antiga sem horário', time: '' },
      { id: 'n5', fromMe: false, text: 'chegou durante a leitura', time: '', at: T(5) }
    ] }]]);
    const restored = [{ id: JID, name: 'C', phone: '', lastMessage: '', lastActivityAt: T(6), status: 'queue', assignedTo: null, assignedName: null, assignedAt: null,
      messages: [
        { id: 'r1', fromMe: false, text: '', createdAt: T(1), attachmentId: null },
        { id: 'r6', fromMe: false, text: '', createdAt: T(6), attachmentId: null },
        { id: 'n5', fromMe: false, text: 'versão da planilha', createdAt: T(5), attachmentId: null }
      ] }];
    assert.deepEqual(mergeRestoredHistory(current, restored, toConversation, toMessage, m => m.at), { conversationsAdded: 0, messagesAdded: 2 });
    // r1 e r6 entram pelo horário; n5 fica entre eles; L (sem horário) segue a anterior a ela (r6, vinda da planilha antes).
    const ids = current.get(JID).messages.map(m => m.id);
    assert.deepEqual(ids, ['r1', 'n5', 'r6', 'L']);
    assert.equal(current.get(JID).messages[1].text, 'chegou durante a leitura');
    assert.deepEqual(mergeRestoredHistory(current, restored, toConversation, toMessage, m => m.at), { conversationsAdded: 0, messagesAdded: 0 });
  });
});

describe('horário real da mensagem até a planilha e de volta', () => {
  test('recebimento grava o horário do WhatsApp; espelho copia esse horário; restauração devolve o mesmo', async () => {
    const conversations = new Map();
    const { processIncomingMessage } = createIncomingHandlers({
      mediaDir: fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f16-conv-')), maxIncomingMediaBytes: 1024, mediaFiles: new Map(),
      persistMediaIndex: () => {}, conversations, processingIncomingMessageIds: new Set(),
      upsertContact: input => upsertContactIn(new Map(), input), emitConversationEvent: () => {},
      downloadMediaMessage: async () => Readable.from([]), baileysLogger: {}
    });
    const sentAt = Math.floor(Date.now() / 1000) - 30;
    await processIncomingMessage({ key: { remoteJid: JID, id: 'WA1', fromMe: false }, messageTimestamp: sentAt, message: { conversation: 'oi' } }, 'notify', {});
    const stored = conversations.get(JID).messages[0];
    assert.equal(stored.at, new Date(sentAt * 1000).toISOString());

    const fake = createFakeFlow();
    const repos = repositoriesFor(fake);
    const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f16-mirror-')), 'espelho.json');
    // O espelho copia uma hora depois: o horário gravado continua sendo o da mensagem.
    const mirror = new SpreadsheetMirror({
      repositories: repos, organizationId: ORG, stateFile, log: () => {}, now: () => new Date(Date.now() + 3_600_000),
      snapshot: () => ({ contacts: [], attachments: [], conversations: [{ id: JID, name: 'C', phone: '5585999990001', lastMessage: 'oi', status: 'queue',
        assignedTo: null, assignedName: null, assignedAt: null,
        messages: [
          { id: stored.id, fromMe: false, text: stored.text, attachmentId: null, at: stored.at },
          { id: 'SEM-HORA', fromMe: false, text: 'versão antiga', attachmentId: null, at: 'texto livre' }
        ] }] })
    });
    await mirror.runOnce();
    const rows = fake.tables.get('Mensagens');
    const byId = id => rows.find(r => JSON.stringify(r).includes(id));
    assert.match(JSON.stringify(byId('WA1')), new RegExp(stored.at.replace(/[.]/g, '\\.')));
    assert.doesNotMatch(JSON.stringify(byId('SEM-HORA')), /texto livre/);

    const result = await readHistoryFromSpreadsheets(repos, ORG);
    const restoredWa1 = result.conversations[0].messages.find(m => m.id === 'WA1');
    assert.equal(restoredWa1.createdAt, stored.at);
  });
});
