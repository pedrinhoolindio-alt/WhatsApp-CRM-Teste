// F1.4 parte 3: rotas de conversas e de anexos extraídas do server.ts para src/crm/routes.
// Os routers são montados num app mínimo, com o usuário injetado como faz o requireAuth.
// Registra o comportamento que já existia. F1.8 (PR 4): as regras passaram a ser as do
// contrato de permissões (contas com caixas; fila em prévia; fora do alcance = 404).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { conversationRoutes } from '../src/crm/routes/conversations.ts';
import { mediaRoutes } from '../src/crm/routes/media.ts';
import { createConversationAccess } from '../src/crm/access.ts';

const ADMIN = { id: 'admin', name: 'Admin', email: 'a@x.test', role: 'admin', active: true };
const AGENT = { id: 'ag1', name: 'Ana', email: 'ag1@x.test', role: 'agent', active: true, kind: 'user', permissions: ['queue.view', 'queue.claim'] };
const OTHER = { id: 'ag2', name: 'Bia', email: 'ag2@x.test', role: 'agent', active: true, kind: 'user', permissions: ['queue.view', 'queue.claim'] };
const USERS = { admin: ADMIN, ag1: AGENT, ag2: OTHER };
const MEDIA_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function makeState() {
  const conversations = new Map([
    ['c1', { id: 'c1', name: 'Um', phone: '5585999990001', lastMessage: '', time: '', unread: 0, messages: [{ id: 'm1', fromMe: false, text: '', time: '', attachment: { id: MEDIA_ID } }] }],
    ['c2', { id: 'c2', name: 'Dois', phone: '5585999990002', lastMessage: '', time: '', unread: 0, messages: [] }]
  ]);
  const assignments = new Map();
  let saves = 0; let emits = 0;
  const withAssignment = c => { const a = assignments.get(c.id); return { ...c, assignedTo: a?.assignedTo ?? null, assignedName: a?.assignedName ?? null, assignedAt: a?.assignedAt ?? null, status: a?.status ?? 'queue', observations: a?.observations ?? '' }; };
  const access = createConversationAccess({ conversations, assignments, withAssignment });
  const canViewConversation = (user, c) => access.canView(user, c);
  const visibleConversations = user => access.visible(user);
  const assignableUser = id => USERS[id] ? { id, name: USERS[id].name } : null;
  return {
    conversations, assignments, withAssignment, canViewConversation, visibleConversations, access, assignableUser,
    saveAssignments: () => { saves++; }, emitConversationHistory: () => { emits++; },
    counts: () => ({ saves, emits })
  };
}

async function listen(state, mediaDir, mediaFiles) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.crmUser = USERS[req.headers['x-user']] || ADMIN; next(); });
  app.use(conversationRoutes(state));
  app.use(mediaRoutes({ mediaDir, mediaFiles, conversations: state.conversations, canViewConversation: state.canViewConversation }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}

const post = (base, url, user, body) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': user }, body: JSON.stringify(body ?? {}) });

describe('rotas de conversas', () => {
  let state, srv, dir;
  before(async () => { state = makeState(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-routes-')); srv = await listen(state, dir, new Map()); });
  after(() => srv.close());

  test('assumir: grava, emite histórico; para outro atendente a conversa some (404)', async () => {
    const res = await post(srv.base, '/api/conversations/c1/claim', 'ag1');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.conversation.assignedTo, 'ag1');
    assert.equal(body.conversation.status, 'in_progress');
    assert.deepEqual(state.counts(), { saves: 1, emits: 1 });
    assert.equal((await post(srv.base, '/api/conversations/c1/claim', 'ag2')).status, 404);
    assert.equal((await post(srv.base, '/api/conversations/nada/claim', 'ag1')).status, 404);
  });

  test('lista: atendente vê as suas por completo e a fila só em prévia; admin vê todas', async () => {
    const list = async user => (await (await fetch(srv.base + '/api/conversations', { headers: { 'x-user': user } })).json());
    const ag2 = await list('ag2');
    assert.equal(ag2.length, 1);
    assert.match(ag2[0].id, /^q_/);
    assert.deepEqual(Object.keys(ag2[0]).sort(), ['displayName', 'id', 'lastMessageType', 'status', 'time']);
    const ag1 = await list('ag1');
    assert.deepEqual(ag1.map(c => c.id.startsWith('q_') ? 'prévia' : c.id).sort(), ['c1', 'prévia']);
    assert.deepEqual((await list('admin')).map(c => c.id).sort(), ['c1', 'c2']);
  });

  test('status: só o responsável (ou quem distribui) muda; fora do alcance 404; valor inválido dá 400', async () => {
    assert.equal((await post(srv.base, '/api/conversations/c1/status', 'ag2', { status: 'closed' })).status, 404);
    assert.equal((await post(srv.base, '/api/conversations/c1/status', 'ag1', { status: 'xyz' })).status, 400);
    const res = await post(srv.base, '/api/conversations/c1/status', 'ag1', { status: 'waiting' });
    assert.equal(res.status, 200);
    assert.deepEqual(state.assignments.get('c1').status, 'waiting');
    assert.equal(state.assignments.get('c1').assignedTo, 'ag1');
  });

  test('transferir: sem a caixa de distribuir recebe 403; sem userId volta para a fila; alvo inválido dá 400', async () => {
    assert.equal((await post(srv.base, '/api/conversations/c1/assign', 'ag1', {})).status, 403);
    assert.equal((await post(srv.base, '/api/conversations/c1/assign', 'admin', { userId: 'ninguem' })).status, 400);
    const res = await post(srv.base, '/api/conversations/c1/assign', 'admin', {});
    assert.equal(res.status, 200);
    // ADR-002, seção 8: toda mudança sobe a versão do status e registra quando mudou.
    const { statusVersion, statusChangedAt, serviceEvents, ...rest } = state.assignments.get('c1');
    assert.deepEqual(rest, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' });
    assert.ok(Number.isSafeInteger(statusVersion) && statusVersion > 0);
    assert.ok(Date.parse(statusChangedAt) > 0);
    assert.deepEqual(serviceEvents.map(event => event.type), ['claimed', 'waiting_started', 'queue_entered']);
  });


  test('observações: salva para quem vê a conversa completa, oculta prévias e respeita o limite', async () => {
    state.assignments.set('c1', { assignedTo: 'ag1', assignedName: 'Ana', assignedAt: null, status: 'in_progress' });
    const before = state.counts();
    const save = async (id, user, observations) => fetch(srv.base + '/api/conversations/' + id + '/observations', {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-user': user }, body: JSON.stringify({ observations })
    });
    const saved = await save('c1', 'ag1', 'Retornar ao cliente amanhã.');
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.equal(body.conversation.observations, 'Retornar ao cliente amanhã.');
    assert.equal(state.assignments.get('c1').observations, 'Retornar ao cliente amanhã.');
    assert.equal((await save('c1', 'ag2', 'Não deve acessar.')).status, 404);
    assert.equal((await save('c2', 'ag1', 'Prévia não pode editar.')).status, 404);
    assert.equal((await save('c1', 'ag1', 'x'.repeat(2001))).status, 400);
    assert.equal((await save('c1', 'ag1', 123)).status, 400);
    assert.deepEqual(state.counts(), { saves: before.saves + 1, emits: before.emits + 1 });

    // Alterações posteriores de status e responsável devem preservar a nota já salva.
    const changedStatus = await post(srv.base, '/api/conversations/c1/status', 'ag1', { status: 'waiting' });
    assert.equal(changedStatus.status, 200);
    assert.equal(state.assignments.get('c1').observations, 'Retornar ao cliente amanhã.');
    const reassigned = await post(srv.base, '/api/conversations/c1/assign', 'admin', { userId: 'ag2' });
    assert.equal(reassigned.status, 200);
    assert.equal(state.assignments.get('c1').observations, 'Retornar ao cliente amanhã.');
  });

});

describe('rota de anexos', () => {
  let state, srv, dir, mediaFiles;
  before(async () => {
    state = makeState();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-media-'));
    fs.writeFileSync(path.join(dir, `${MEDIA_ID}.jpg`), 'abc');
    mediaFiles = new Map([[MEDIA_ID, { id: MEDIA_ID, kind: 'image', originalName: 'foto "1".jpg', mimetype: 'image/jpeg', size: 3, url: '', createdAt: '', storageName: `${MEDIA_ID}.jpg` }]]);
    srv = await listen(state, dir, mediaFiles);
  });
  after(() => srv.close());

  test('entrega o arquivo inline com cabeçalhos seguros', async () => {
    const res = await fetch(srv.base + '/api/media/' + MEDIA_ID, { headers: { 'x-user': 'admin' } });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'abc');
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.match(res.headers.get('content-disposition'), /^inline; filename="foto _1_.jpg"; filename\*=UTF-8''/);
  });

  test('id inválido 400, desconhecido 404, atendente sem acesso 404', async () => {
    assert.equal((await fetch(srv.base + '/api/media/abc')).status, 400);
    assert.equal((await fetch(srv.base + '/api/media/00000000-0000-0000-0000-000000000000')).status, 404);
    state.assignments.set('c1', { assignedTo: 'ag1', assignedName: 'Ana', assignedAt: null, status: 'in_progress' });
    assert.equal((await fetch(srv.base + '/api/media/' + MEDIA_ID, { headers: { 'x-user': 'ag2' } })).status, 404);
    assert.equal((await fetch(srv.base + '/api/media/' + MEDIA_ID, { headers: { 'x-user': 'ag1' } })).status, 200);
  });

  test('nome de arquivo fora da pasta de anexos dá 400; arquivo ausente dá 404', async () => {
    const other = '1f8fad5b-d9cb-469f-a165-70867728950e';
    mediaFiles.set(other, { ...mediaFiles.get(MEDIA_ID), id: other, storageName: '../fora.jpg' });
    assert.equal((await fetch(srv.base + '/api/media/' + other)).status, 400);
    mediaFiles.set(other, { ...mediaFiles.get(MEDIA_ID), id: other, storageName: `${other}.jpg` });
    assert.equal((await fetch(srv.base + '/api/media/' + other)).status, 404);
  });
});
