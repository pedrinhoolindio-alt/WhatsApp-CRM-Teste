// F1.4 parte 4: rotas de contatos e de envio extraídas do server.ts para src/crm/routes.
// Montadas num app mínimo com um socket do WhatsApp falso. Registra o comportamento atual.
// F1.8 (PR 4): regras do contrato de permissões (contas com caixas; fora do alcance = 404).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { contactRoutes } from '../src/crm/routes/contacts.ts';
import { messageRoutes } from '../src/crm/routes/messages.ts';
import { upsertContactIn } from '../src/crm/stores.ts';
import { createConversationAccess } from '../src/crm/access.ts';

const ADMIN = { id: 'admin', name: 'Admin', email: 'a@x.test', role: 'admin', active: true };
const BOXES = ['queue.view', 'queue.claim', 'contacts.edit'];
const AGENT = { id: 'ag1', name: 'Ana', email: 'ag1@x.test', role: 'agent', active: true, kind: 'user', permissions: BOXES };
const OTHER = { id: 'ag2', name: 'Bia', email: 'ag2@x.test', role: 'agent', active: true, kind: 'user', permissions: BOXES };
const USERS = { admin: ADMIN, ag1: AGENT, ag2: OTHER };
const PHONE = '5585999990001';
const JID = PHONE + '@s.whatsapp.net';

function makeEnv() {
  const conversations = new Map([[JID, { id: JID, name: 'Um', phone: PHONE, lastMessage: '', time: '', unread: 0, messages: [] }]]);
  const assignments = new Map([[JID, { assignedTo: 'ag1' }]]);
  const contacts = new Map();
  const mediaFiles = new Map();
  const sent = []; const events = [];
  let connected = true; let failSend = false;
  const socket = { sendMessage: async (jid, payload) => { if (failSend) throw new Error('falhou'); sent.push({ jid, payload }); return { key: { id: 'MSG' + sent.length } }; } };
  const access = createConversationAccess({ conversations, assignments, withAssignment: c => c });
  const canViewConversation = (user, c) => access.canView(user, c);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-wa-routes-'));
  const deps = {
    whatsapp: { socket: () => (connected ? socket : null), connected: () => connected },
    contacts, conversations, mediaFiles, mediaDir: dir,
    upsertContact: input => upsertContactIn(contacts, input),
    persistContacts: () => {}, persistMediaIndex: () => {},
    resolveRecipientJidFromPhone: async phone => (phone.startsWith('55859') ? phone + '@s.whatsapp.net' : null),
    canViewConversation,
    replyAccess: access.replyAccess,
    visibleConversations: user => access.visible(user),
    emitConversationHistory: () => events.push('history'),
    emitConversationEvent: (event, payload, chatId) => events.push(event + ':' + chatId)
  };
  return { deps, conversations, contacts, mediaFiles, sent, events, dir, setConnected: v => { connected = v; }, setFailSend: v => { failSend = v; } };
}

async function listen(env) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.crmUser = USERS[req.headers['x-user']] || ADMIN; next(); });
  app.use(contactRoutes(env.deps));
  app.use(messageRoutes(env.deps));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}
const send = (base, method, url, user, body) => fetch(base + url, { method, headers: { 'content-type': 'application/json', 'x-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });

describe('rotas de contatos', () => {
  let env, srv;
  before(async () => { env = makeEnv(); srv = await listen(env); });
  after(() => srv.close());

  test('iniciar conversa: valida telefone, número inexistente 422, cria conversa e cadastro', async () => {
    assert.equal((await send(srv.base, 'POST', '/api/contacts/start', 'admin', { phone: '123' })).status, 400);
    assert.equal((await send(srv.base, 'POST', '/api/contacts/start', 'admin', { phone: '5511999990000' })).status, 422);
    const res = await send(srv.base, 'POST', '/api/contacts/start', 'admin', { phone: '+55 85 99999-0002', name: 'Novo' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, jid: '5585999990002@s.whatsapp.net', phone: '5585999990002', name: 'Novo', whatsappName: '' });
    assert.equal(env.conversations.get('5585999990002@s.whatsapp.net').lastMessage, 'Conversa iniciada pelo CRM');
    assert.equal(env.contacts.get('5585999990002').crmName, 'Novo');
  });

  test('listar: atendente só vê contatos das conversas que vê por completo (fila em prévia não conta)', async () => {
    env.contacts.set(PHONE, { id: PHONE, jid: JID, phone: PHONE, whatsappName: '', crmName: 'Um', updatedAt: '' });
    const ids = async user => (await (await send(srv.base, 'GET', '/api/contacts', user)).json()).map(c => c.id).sort();
    assert.deepEqual(await ids('admin'), [PHONE, '5585999990002']);
    assert.deepEqual(await ids('ag1'), [PHONE]);
    assert.deepEqual(await ids('ag2'), []);
  });

  test('editar: atendente sem acesso 404; telefone inválido 400; renomeia conversa e emite evento', async () => {
    assert.equal((await send(srv.base, 'PUT', '/api/contacts/' + PHONE, 'ag2', { crmName: 'X' })).status, 404);
    assert.equal((await send(srv.base, 'PUT', '/api/contacts/' + PHONE, 'admin', { phone: '12' })).status, 400);
    const res = await send(srv.base, 'PUT', '/api/contacts/' + PHONE, 'ag1', { crmName: 'Cliente Um' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).name, 'Cliente Um');
    assert.equal(env.conversations.get(JID).name, 'Cliente Um');
    assert.ok(env.events.includes('whatsapp:contact-updated:' + JID));
  });

  test('editar por jid sem cadastro: telefone sai do jid @s.whatsapp.net', async () => {
    const jid = '5585999990007@s.whatsapp.net';
    const res = await send(srv.base, 'PUT', '/api/contacts/' + encodeURIComponent(jid), 'admin', { crmName: 'Sete' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.contact.phone, '5585999990007');
    assert.equal(body.contact.id, '5585999990007');
  });

  test('sem WhatsApp conectado: iniciar 409 e trocar telefone 409', async () => {
    env.setConnected(false);
    try {
      assert.equal((await send(srv.base, 'POST', '/api/contacts/start', 'admin', { phone: '5585999990003' })).status, 409);
      assert.equal((await send(srv.base, 'PUT', '/api/contacts/' + PHONE, 'admin', { phone: '5585999990009' })).status, 409);
    } finally { env.setConnected(true); }
  });
});

describe('rotas de envio', () => {
  let env, srv;
  before(async () => { env = makeEnv(); srv = await listen(env); });
  after(() => srv.close());

  test('texto: valida, resolve pelo telefone, checa acesso e devolve o id', async () => {
    assert.equal((await send(srv.base, 'POST', '/api/messages/send', 'admin', { jid: JID, text: '  ' })).status, 400);
    assert.equal((await send(srv.base, 'POST', '/api/messages/send', 'admin', { jid: 'grupo@g.us', text: 'oi' })).status, 422);
    assert.equal((await send(srv.base, 'POST', '/api/messages/send', 'ag2', { jid: JID, to: PHONE, text: 'oi' })).status, 404);
    const res = await send(srv.base, 'POST', '/api/messages/send', 'ag1', { jid: JID, to: PHONE, text: ' oi ' });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, id: 'MSG1', jid: JID, status: 'sent_to_whatsapp' });
    assert.deepEqual(env.sent.at(-1), { jid: JID, payload: { text: 'oi' } });
  });

  test('arquivo: grava, indexa e envia; falha no envio desfaz arquivo e índice', async () => {
    const url = '/api/messages/send-media?jid=' + encodeURIComponent(JID);
    const headers = { 'content-type': 'image/png', 'x-file-name': encodeURIComponent('foto.png'), 'x-caption': encodeURIComponent('legenda') };
    assert.equal((await fetch(srv.base + url, { method: 'POST', headers, body: Buffer.alloc(0) })).status, 400);
    const res = await fetch(srv.base + url, { method: 'POST', headers, body: Buffer.from('png') });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.attachment.kind, 'image');
    assert.equal(body.attachment.storageName, undefined);
    assert.equal(env.sent.at(-1).payload.caption, 'legenda');
    assert.equal(env.mediaFiles.size, 1);
    assert.equal(fs.readdirSync(env.dir).length, 1);

    env.setFailSend(true);
    try {
      const failed = await fetch(srv.base + url, { method: 'POST', headers, body: Buffer.from('png') });
      assert.equal(failed.status, 502);
      assert.equal(env.mediaFiles.size, 1);
      assert.equal(fs.readdirSync(env.dir).length, 1);
    } finally { env.setFailSend(false); }
  });

  test('sem WhatsApp conectado: 409 nas duas rotas', async () => {
    env.setConnected(false);
    try {
      assert.equal((await send(srv.base, 'POST', '/api/messages/send', 'admin', { jid: JID, text: 'oi' })).status, 409);
      assert.equal((await fetch(srv.base + '/api/messages/send-media?jid=' + encodeURIComponent(JID), { method: 'POST', body: Buffer.from('x') })).status, 409);
    } finally { env.setConnected(true); }
  });
});

describe('foto de perfil (GET /api/contacts/:id/avatar)', () => {
  let env, srv, calls, denied, picture;
  before(async () => {
    env = makeEnv();
    calls = []; denied = []; picture = 'https://pps.whatsapp.net/v/foto.jpg';
    const socket = { profilePictureUrl: async (jid, kind) => { calls.push([jid, kind]); if (picture instanceof Error) throw picture; return picture; } };
    env.deps.whatsapp = { socket: () => socket, connected: () => true };
    env.deps.audit = { denied: entry => denied.push(entry) };
    srv = await listen(env);
  });
  after(() => srv.close());
  const avatar = (id, user) => send(srv.base, 'GET', '/api/contacts/' + encodeURIComponent(id) + '/avatar', user);

  test('quem vê a conversa recebe a URL https, com cache privado, e nada é gravado', async () => {
    const res = await avatar(JID, 'ag1');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { url: 'https://pps.whatsapp.net/v/foto.jpg' });
    assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
    assert.deepEqual(calls.at(-1), [JID, 'image']);
    assert.equal(env.contacts.size, 0);
    assert.equal(JSON.stringify([...env.conversations.values()]).includes('pps.whatsapp.net'), false);
  });

  test('atendente sem acesso: 404, WhatsApp não é consultado e a recusa vai para a auditoria', async () => {
    const before = calls.length;
    assert.equal((await avatar(JID, 'ag2')).status, 404);
    assert.equal(calls.length, before);
    assert.equal(denied.length, 1);
    assert.equal(denied[0].details.route, 'contacts.avatar');
    assert.deepEqual(denied[0].target, { type: 'conversation', id: JID });
  });

  test('id desconhecido: 404 sem auditoria e sem consulta', async () => {
    const before = calls.length; const deniedBefore = denied.length;
    assert.equal((await avatar('5500000000000@s.whatsapp.net', 'admin')).status, 404);
    assert.equal(calls.length, before);
    assert.equal(denied.length, deniedBefore);
  });

  test('sem foto, URL não https ou erro do WhatsApp: 404 (o App mostra as iniciais)', async () => {
    try {
      picture = undefined; assert.equal((await avatar(JID, 'admin')).status, 404);
      picture = 'http://inseguro.test/x.jpg'; assert.equal((await avatar(JID, 'admin')).status, 404);
      picture = new Error('item-not-found'); assert.equal((await avatar(JID, 'admin')).status, 404);
    } finally { picture = 'https://pps.whatsapp.net/v/foto.jpg'; }
  });
});
