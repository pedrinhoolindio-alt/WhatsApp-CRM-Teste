// F1.7 — mesmo contato por número (PN, @s.whatsapp.net) e por LID (@lid): uma conversa só.
// Servidor real com o dublê do Baileys, que repete os próprios envios como messages.upsert
// 'append' (como o Baileys) e resolve número -> LID quando o teste liga (/config).
// Números e ids sintéticos.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';

const PHONE = '5585999990001';
const PN = PHONE + '@s.whatsapp.net';
const LID = '123456789012345@lid';
const OTHER_LID = '987654321098765@lid';
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const nowSec = () => Math.floor(Date.now() / 1000);

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

async function startConnected() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f17-lid-'));
  const authDir = path.join(workDir, 'baileys');
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
  const controlPort = await freePort();
  const controlToken = randomBytes(24).toString('hex');
  const srv = await startServer({
    workDir,
    env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true',
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: controlToken,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
    }
  });
  const control = `http://127.0.0.1:${controlPort}`;
  const headers = { 'x-fake-token': controlToken };
  const call = (url, body) => fetch(control + url, { method: 'POST', headers, body: JSON.stringify(body) }).then(r => r.json());
  const fake = {
    state: async () => json(await fetch(control + '/state', { headers })),
    emit: (event, data) => call('/emit', { socket: 'last', event, data }),
    config: input => call('/config', input)
  };
  await until(async () => (await fake.state()).sockets.length === 1);
  await fake.emit('connection.update', { connection: 'open' });
  await until(async () => (await json(await fetch(srv.base + '/api/whatsapp/status'))).connected);
  const conversations = async () => json(await fetch(srv.base + '/api/conversations'));
  const post = (url, body) => fetch(srv.base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const incoming = (key, text) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { fromMe: false, ...key }, messageTimestamp: nowSec(), pushName: 'Contato', message: { conversation: text } }] });
  const stop = async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  };
  return { srv, fake, conversations, post, incoming, stop };
}

describe('F1.7 — mesmo contato por número e por LID', () => {
  test('resposta pelo CRM enviada ao LID entra na conversa que começou pelo número', async () => {
    const env = await startConnected();
    try {
      await env.fake.config({ lidForPn: { [PN]: LID } });
      await env.incoming({ remoteJid: PN, id: 'IN1' }, 'olá');
      await until(async () => (await env.conversations()).length === 1);

      const res = await env.post('/api/messages/send', { jid: PN, to: PHONE, text: 'resposta do CRM' });
      assert.equal(res.status, 200);
      const sent = await res.json();
      assert.equal(sent.jid, LID, 'o envio foi resolvido para o LID');

      const conversation = await until(async () => {
        const list = await env.conversations();
        const found = list.flatMap(c => c.messages.map(m => ({ c, m }))).find(({ m }) => m.id === sent.id);
        return found && list;
      });
      assert.equal(conversation.length, 1, 'nenhuma conversa nova para o LID');
      assert.equal(conversation[0].id, PN);
      assert.deepEqual(conversation[0].messages.map(m => [m.id, m.fromMe]), [['IN1', false], [sent.id, true]]);
      assert.equal(conversation[0].phone, PHONE);

      // Depois da resposta, o contato escreve pelo LID (sem o número junto): mesma conversa.
      await env.incoming({ remoteJid: LID, id: 'IN2' }, 'de novo');
      const after = await until(async () => { const list = await env.conversations(); return list[0]?.messages.length === 3 && list; });
      assert.equal(after.length, 1);
      assert.equal(after[0].unread, 2);
    } finally { await env.stop(); }
  });

  test('conversa que começou pelo LID (com o número junto) recebe mensagem que chega pelo número', async () => {
    const env = await startConnected();
    try {
      await env.incoming({ remoteJid: LID, remoteJidAlt: PN, id: 'IN1' }, 'olá pelo LID');
      await until(async () => (await env.conversations()).length === 1);
      await env.incoming({ remoteJid: PN, id: 'IN2' }, 'agora pelo número');
      const list = await until(async () => { const l = await env.conversations(); return l.flatMap(c => c.messages).length === 2 && l; });
      assert.equal(list.length, 1);
      assert.equal(list[0].id, LID);
      assert.deepEqual(list[0].messages.map(m => m.id), ['IN1', 'IN2']);
    } finally { await env.stop(); }
  });

  test('iniciar conversa pelo número de um contato que já tem conversa não cria outra', async () => {
    const env = await startConnected();
    try {
      await env.incoming({ remoteJid: PN, id: 'IN1' }, 'olá');
      await until(async () => (await env.conversations()).length === 1);
      await env.fake.config({ lidForPn: { [PN]: LID } });
      const res = await env.post('/api/contacts/start', { phone: PHONE, name: 'Cliente' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.jid, PN, 'devolve a conversa existente');
      const list = await env.conversations();
      assert.equal(list.length, 1);
      assert.equal(list[0].name, 'Cliente');
    } finally { await env.stop(); }
  });

  test('LID sem número e sem envio anterior continua sendo outra conversa (não junta contatos diferentes)', async () => {
    const env = await startConnected();
    try {
      await env.incoming({ remoteJid: PN, id: 'IN1' }, 'olá');
      await env.incoming({ remoteJid: OTHER_LID, id: 'IN2' }, 'outra pessoa');
      const list = await until(async () => { const l = await env.conversations(); return l.length === 2 && l; });
      assert.deepEqual(list.map(c => c.id).sort(), [OTHER_LID, PN].sort());
    } finally { await env.stop(); }
  });
});

describe('F1.7 — regra de identidade da conversa', async () => {
  const { createConversationAliases, resolveConversationId, conversationByPhone } = await import('../src/whatsapp/conversation-identity.ts');
  const conv = (id, phone = '') => [id, { id, name: id, phone, lastMessage: '', time: '', unread: 0, messages: [] }];

  test('ordem: id, apelido, endereço alternativo, telefone único; sem vínculo abre conversa própria', () => {
    const aliases = createConversationAliases();
    const conversations = new Map([conv(PN, PHONE)]);
    assert.equal(resolveConversationId({ jid: PN }, conversations, aliases), PN);
    assert.equal(resolveConversationId({ jid: LID }, conversations, aliases), LID, 'sem vínculo');
    assert.equal(resolveConversationId({ jid: LID, alternateJid: PN }, conversations, aliases), PN);
    assert.equal(resolveConversationId({ jid: LID, phone: PHONE }, conversations, aliases), PN);
    aliases.link(LID, PN);
    assert.equal(resolveConversationId({ jid: LID }, conversations, aliases), PN);
    assert.equal(resolveConversationId({ jid: OTHER_LID, alternateJid: LID }, conversations, aliases), PN, 'apelido do endereço alternativo');
  });

  test('telefone repetido em duas conversas não junta nada; apelido para conversa que sumiu é ignorado', () => {
    const aliases = createConversationAliases();
    const conversations = new Map([conv(PN, PHONE), conv(OTHER_LID, '+55 (85) 99999-0001')]);
    assert.equal(conversationByPhone(conversations, PHONE), undefined);
    assert.equal(resolveConversationId({ jid: LID, phone: PHONE }, conversations, aliases), LID);
    aliases.link(LID, 'sumiu@lid');
    assert.equal(resolveConversationId({ jid: LID }, conversations, aliases), LID);
    assert.equal(conversationByPhone(conversations, '123'), undefined, 'número curto não serve');
  });

  test('apelidos têm limite e ignoram vínculo consigo mesmo', () => {
    const aliases = createConversationAliases(3);
    aliases.link(PN, PN);
    assert.equal(aliases.size(), 0);
    for (let i = 0; i < 5; i++) aliases.link(`${i}@lid`, PN);
    assert.equal(aliases.size(), 3);
    assert.equal(aliases.get('0@lid'), undefined, 'o mais antigo sai');
    assert.equal(aliases.get('4@lid'), PN);
  });
});
