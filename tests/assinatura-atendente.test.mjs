// Nome do atendente nas mensagens ao cliente (14/12): "*Ana:*" na primeira linha do texto e
// da legenda; a tela do CRM separa a assinatura para mostrar o nome como rótulo.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { agentFirstName, signWithAgentName, splitAgentSignature } from '../src/crm/agent-signature.ts';
import { messageRoutes } from '../src/crm/routes/messages.ts';
import { createConversationAccess } from '../src/crm/access.ts';

describe('assinatura do atendente', () => {
  test('usa o primeiro nome em negrito e quebra de linha', () => {
    assert.equal(signWithAgentName('Olá!', 'Ana Souza'), '*Ana:*\nOlá!');
    assert.equal(agentFirstName('  *Pedro_* Henrique '), 'Pedro');
  });
  test('sem nome, ou já assinado, não muda o texto', () => {
    assert.equal(signWithAgentName('Olá!', ''), 'Olá!');
    assert.equal(signWithAgentName('*Ana:*\nOlá!', 'Bia'), '*Ana:*\nOlá!');
  });
  test('separa a assinatura para exibir no CRM', () => {
    assert.deepEqual(splitAgentSignature('*Ana:*\nOlá!\nTudo bem?'), { agent: 'Ana', body: 'Olá!\nTudo bem?' });
    assert.deepEqual(splitAgentSignature('*promoção* hoje'), { agent: null, body: '*promoção* hoje' });
  });
});

describe('rota de envio com assinatura ligada', () => {
  const PHONE = '5585999990001'; const JID = PHONE + '@s.whatsapp.net';
  const AGENT = { id: 'ag1', name: 'Ana Souza', email: 'ag1@x.test', role: 'agent', active: true, kind: 'user', permissions: ['queue.view', 'queue.claim'] };
  const sent = []; const stored = [];
  let srv, dir;
  before(async () => {
    const conversations = new Map([[JID, { id: JID, name: 'Um', phone: PHONE, lastMessage: '', time: '', unread: 0, messages: [] }]]);
    const assignments = new Map([[JID, { assignedTo: 'ag1' }]]);
    const access = createConversationAccess({ conversations, assignments, withAssignment: c => c });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-assinatura-'));
    const socket = { sendMessage: async (jid, payload) => { sent.push({ jid, payload }); return { key: { id: 'MSG' + sent.length } }; } };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.crmUser = AGENT; next(); });
    app.use(messageRoutes({
      whatsapp: { socket: () => socket, connected: () => true }, conversations, mediaFiles: new Map(), mediaDir: dir,
      persistMediaIndex: () => {}, resolveRecipientJidFromPhone: async phone => phone + '@s.whatsapp.net',
      replyAccess: access.replyAccess, onSent: (id, messageId, text) => stored.push(text), signAgentName: true
    }));
    srv = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  });
  after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = () => `http://127.0.0.1:${srv.address().port}`;

  test('texto sai e fica gravado com o nome do atendente', async () => {
    const res = await fetch(base() + '/api/messages/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jid: JID, to: PHONE, text: ' Oi! ' }) });
    assert.equal(res.status, 200);
    assert.deepEqual(sent.at(-1).payload, { text: '*Ana:*\nOi!' });
    assert.equal(stored.at(-1), '*Ana:*\nOi!');
  });
  test('legenda de arquivo leva o nome; arquivo sem legenda não ganha legenda', async () => {
    const url = base() + '/api/messages/send-media?jid=' + encodeURIComponent(JID);
    const withCaption = await fetch(url, { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': 'foto.png', 'x-caption': encodeURIComponent('veja') }, body: Buffer.from('png') });
    assert.equal(withCaption.status, 200);
    assert.equal(sent.at(-1).payload.caption, '*Ana:*\nveja');
    const noCaption = await fetch(url, { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': 'foto2.png' }, body: Buffer.from('png2') });
    assert.equal(noCaption.status, 200);
    assert.equal(sent.at(-1).payload.caption, undefined);
  });
});
