// F1.4 parte 5: recebimento de mensagens/anexos e resolução de destinatário extraídos do
// server.ts para src/whatsapp. Testados com Baileys falso. Registra o comportamento atual.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createIncomingHandlers } from '../src/whatsapp/incoming.ts';
import { createRecipientResolver } from '../src/whatsapp/recipient.ts';
import { upsertContactIn } from '../src/crm/stores.ts';

const JID = '5585999990001@s.whatsapp.net';
const now = () => Math.floor(Date.now() / 1000);

function makeEnv({ chunks = [Buffer.from('jpeg')], maxBytes = 1024, failPersist = false, failWrite = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-incoming-'));
  const conversations = new Map(); const contacts = new Map(); const mediaFiles = new Map();
  const events = []; let downloads = 0;
  const handlers = createIncomingHandlers({
    mediaDir: dir, maxIncomingMediaBytes: maxBytes, mediaFiles, conversations,
    persistMediaIndex: () => { if (failPersist) throw new Error('disco cheio'); },
    processingIncomingMessageIds: new Set(),
    upsertContact: input => upsertContactIn(contacts, input),
    emitConversationEvent: (event, payload) => events.push({ event, payload }),
    downloadMediaMessage: async () => { downloads++; if (failWrite) fs.rmSync(dir, { recursive: true, force: true }); return Readable.from(chunks); },
    baileysLogger: {}
  });
  return { ...handlers, dir, conversations, contacts, mediaFiles, events, downloads: () => downloads };
}

const textItem = (id, text, extra = {}) => ({ key: { remoteJid: JID, id, fromMe: false }, messageTimestamp: now(), message: { conversation: text }, ...extra });
const imageItem = (id, fileLength) => ({ key: { remoteJid: JID, id, fromMe: false }, messageTimestamp: now(), message: { imageMessage: { mimetype: 'image/jpeg', caption: 'foto', ...(fileLength === undefined ? {} : { fileLength }) } } });

describe('mensagens recebidas', () => {
  test('texto cria conversa, contato e emite whatsapp:message; repetição é ignorada', async () => {
    const env = makeEnv();
    await env.processIncomingMessage(textItem('M1', 'olá'), 'notify', {});
    await env.processIncomingMessage(textItem('M1', 'olá'), 'notify', {});
    const conv = env.conversations.get(JID);
    assert.equal(conv.messages.length, 1);
    assert.equal(conv.unread, 1);
    assert.equal(conv.lastMessage, 'olá');
    assert.equal(conv.phone, '5585999990001');
    assert.ok(env.contacts.has('5585999990001'));
    assert.deepEqual(env.events.map(e => e.event), ['whatsapp:message']);
  });

  test('ignora grupos, status, newsletter e append antigo', async () => {
    const env = makeEnv();
    for (const remoteJid of ['1@g.us', 'status@broadcast', '1@newsletter']) {
      await env.processIncomingMessage({ ...textItem('X', 'a'), key: { remoteJid, id: 'X' } }, 'notify', {});
    }
    await env.processIncomingMessage({ ...textItem('OLD', 'a'), messageTimestamp: now() - 600 }, 'append', {});
    assert.equal(env.conversations.size, 0);
  });

  test('imagem: registra [Imagem], baixa, salva no índice e emite atualização com anexo', async () => {
    const env = makeEnv();
    await env.processIncomingMessage(imageItem('IMG'), 'notify', {});
    const msg = env.conversations.get(JID).messages[0];
    assert.equal(env.conversations.get(JID).lastMessage, '[Imagem]');
    assert.equal(msg.attachment.kind, 'image');
    assert.equal(msg.attachment.storageName, undefined);
    assert.equal(env.mediaFiles.size, 1);
    assert.deepEqual(fs.readdirSync(env.dir).filter(f => f.endsWith('.part')), []);
    assert.deepEqual(env.events.map(e => e.event), ['whatsapp:message', 'whatsapp:message-updated']);
    await env.processIncomingMessage(imageItem('IMG'), 'notify', {});
    assert.equal(env.downloads(), 1);
  });

  test('fileLength declarado acima do limite é recusado antes de chamar o Baileys', async () => {
    const env = makeEnv({ maxBytes: 1000 });
    await env.processIncomingMessage(imageItem('BIGDECL', 2000), 'notify', {});
    await env.processIncomingMessage(imageItem('BIGDECL2', Number.MAX_SAFE_INTEGER * 100), 'notify', {});
    assert.equal(env.downloads(), 0);
    assert.equal(env.mediaFiles.size, 0);
    assert.deepEqual(fs.readdirSync(env.dir), []);
    assert.match(env.conversations.get(JID).messages[0].attachmentError, /Não foi possível baixar/);
  });

  test('anexo acima do limite: não salva arquivo e marca erro na mensagem', async () => {
    const env = makeEnv({ chunks: [Buffer.alloc(600), Buffer.alloc(600)], maxBytes: 1000 });
    await env.processIncomingMessage(imageItem('BIG'), 'notify', {});
    const msg = env.conversations.get(JID).messages[0];
    assert.equal(msg.attachment, undefined);
    assert.match(msg.attachmentError, /Não foi possível baixar/);
    assert.equal(env.mediaFiles.size, 0);
    assert.deepEqual(fs.readdirSync(env.dir), []);
  });

  test('falha de escrita no disco é propagada e não deixa anexo parcial', async () => {
    const env = makeEnv({ failWrite: true });
    await env.processIncomingMessage(imageItem('WRITEERR'), 'notify', {});
    assert.equal(env.downloads(), 1);
    assert.equal(env.mediaFiles.size, 0);
    assert.equal(fs.existsSync(env.dir), false);
    assert.match(env.conversations.get(JID).messages[0].attachmentError, /Não foi possível baixar/);
  });

  test('falha ao gravar o índice desfaz o anexo salvo', async () => {
    const env = makeEnv({ failPersist: true });
    await env.processIncomingMessage(imageItem('IDX'), 'notify', {});
    assert.equal(env.mediaFiles.size, 0);
    assert.deepEqual(fs.readdirSync(env.dir), []);
    assert.ok(env.conversations.get(JID).messages[0].attachmentError);
  });

  test('visualização única não é baixada', async () => {
    const env = makeEnv();
    await env.processIncomingMessage({ key: { remoteJid: JID, id: 'VO' }, messageTimestamp: now(), message: { viewOnceMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg' } } } } }, 'notify', {});
    assert.equal(env.downloads(), 0);
    assert.match(env.conversations.get(JID).messages[0].text, /visualização única/);
  });
});

describe('resolução de destinatário', () => {
  const socket = (exists, lid) => ({
    onWhatsApp: async jid => [{ exists, jid }],
    signalRepository: lid === undefined ? undefined : { lidMapping: { getLIDForPN: async () => lid } }
  });

  test('sem conexão ou telefone inválido lança erro', async () => {
    await assert.rejects(createRecipientResolver({ socket: () => null, connected: () => false })('5585999990001'), /não está conectado/);
    await assert.rejects(createRecipientResolver({ socket: () => socket(true), connected: () => true })('123'), /telefone válido/);
  });

  test('número inexistente devolve null; prefere LID quando há mapeamento; senão PN', async () => {
    assert.equal(await createRecipientResolver({ socket: () => socket(false), connected: () => true })('5585999990001'), null);
    assert.equal(await createRecipientResolver({ socket: () => socket(true, '999@lid'), connected: () => true })('+55 85 99999-0001'), '999@lid');
    assert.equal(await createRecipientResolver({ socket: () => socket(true, 'x@outro'), connected: () => true })('5585999990001'), JID);
    assert.equal(await createRecipientResolver({ socket: () => socket(true), connected: () => true })('5585999990001'), JID);
  });
});
