// F1.7 — anexos: eco do próprio envio sem segunda cópia, permissões da pasta de anexos e
// contagem de anexos do índice sem mensagem. Dados sintéticos; sem rede nem conta.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import express from 'express';
import { createOutgoingMediaRegistry, newOutgoingMessageId } from '../src/crm/outgoing-media.ts';
import { auditMediaStore, unreferencedMedia, ensureMediaDirPrivate, MediaDirUnsafeError, MEDIA_FILE_MODE } from '../src/crm/media-integrity.ts';
import { createIncomingHandlers } from '../src/whatsapp/incoming.ts';
import { messageRoutes } from '../src/crm/routes/messages.ts';
import { upsertContactIn } from '../src/crm/stores.ts';
import { DurableSendLedger } from '../src/crm/durable-send-ledger.ts';
import { startServer, json } from './helpers/server.mjs';

const JID = '5585999990001@s.whatsapp.net';
const ID_A = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ID_B = '1f8fad5b-d9cb-469f-a165-70867728950e';
const ID_C = '2f8fad5b-d9cb-469f-a165-70867728950e';
const DAY = 24 * 60 * 60 * 1000;
const sha = data => createHash('sha256').update(data).digest('hex');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f17-anexos-'));
const modeOf = file => fs.lstatSync(file).mode & 0o777;
const entry = (id, data, extra = {}) => ({
  id, kind: 'image', originalName: 'foto.jpg', mimetype: 'image/jpeg', size: Buffer.byteLength(data),
  url: '/api/media/' + id, createdAt: '2026-12-01T00:00:00.000Z', storageName: id + '.jpg', sha256: sha(data), ...extra
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('F1.7 — registro de anexos enviados', () => {
  test('registra, entrega uma vez, desfaz e expira', () => {
    let now = 1_000;
    const registry = createOutgoingMediaRegistry({ ttlMs: 100, now: () => now });
    const media = entry(ID_A, 'abc');
    registry.register('M1', media);
    assert.equal(registry.take('M1'), media);
    assert.equal(registry.take('M1'), undefined, 'o eco usa o registro uma vez só');

    const undo = registry.register('M2', media);
    undo();
    assert.equal(registry.take('M2'), undefined);

    registry.register('M3', media);
    const undoOld = registry.register('M3', entry(ID_B, 'x'));
    registry.register('M3', media);
    undoOld();
    assert.equal(registry.take('M3'), media, 'desfazer um registro antigo não apaga o novo');

    registry.register('M4', media);
    now += 100;
    assert.equal(registry.take('M4'), undefined, 'expira');
    assert.equal(registry.size(), 0);
  });

  test('id no formato do Baileys e sempre diferente', () => {
    const a = newOutgoingMessageId();
    assert.match(a, /^3EB0[0-9A-F]{36}$/);
    assert.notEqual(a, newOutgoingMessageId());
  });
});

function incomingEnv(outgoingMedia, sendLedger) {
  const dir = tmp();
  const conversations = new Map(); const contacts = new Map(); const mediaFiles = new Map();
  const events = []; let downloads = 0;
  const handlers = createIncomingHandlers({
    mediaDir: path.join(dir, 'media'), maxIncomingMediaBytes: 1024, mediaFiles, conversations,
    persistMediaIndex: () => {},
    processingIncomingMessageIds: new Set(),
    upsertContact: input => upsertContactIn(contacts, input),
    emitConversationEvent: (event, payload) => events.push({ event, payload }),
    downloadMediaMessage: async () => { downloads++; return Readable.from([Buffer.from('jpeg')]); },
    baileysLogger: {},
    outgoingMedia,
    sendLedger
  });
  return { ...handlers, dir, conversations, mediaFiles, events, downloads: () => downloads };
}
const ownImage = (id, fromMe = true) => ({ key: { remoteJid: JID, id, fromMe }, messageTimestamp: Math.floor(Date.now() / 1000), message: { imageMessage: { mimetype: 'image/jpeg' } } });

describe('F1.7 — eco do próprio envio no recebimento', () => {
  test('eco registrado: liga a mensagem ao anexo já salvo, sem baixar', async () => {
    const registry = createOutgoingMediaRegistry();
    const env = incomingEnv(registry);
    try {
      const sent = entry(ID_A, 'abc');
      env.mediaFiles.set(ID_A, sent);
      registry.register('3EB0AA', sent);
      await env.processIncomingMessage(ownImage('3EB0AA'), 'append', {});
      assert.equal(env.downloads(), 0);
      assert.equal(env.mediaFiles.size, 1, 'nenhuma segunda cópia no índice');
      const message = env.conversations.get(JID).messages[0];
      assert.equal(message.attachment.id, ID_A);
      assert.equal(message.fromMe, true);
      assert.ok(env.events.some(e => e.event === 'whatsapp:message-updated' && e.payload.attachment.id === ID_A));
      assert.equal(fs.existsSync(path.join(env.dir, 'media')), false, 'nada foi gravado no disco');
    } finally { fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('sem registro, mensagem de outra pessoa ou anexo já removido do índice: baixa como antes', async () => {
    const registry = createOutgoingMediaRegistry();
    const env = incomingEnv(registry);
    try {
      await env.processIncomingMessage(ownImage('SEMREGISTRO'), 'append', {});
      assert.equal(env.downloads(), 1);

      // Mesmo id registrado, mas a mensagem não é nossa: o registro não é usado.
      const sent = entry(ID_A, 'abc');
      env.mediaFiles.set(ID_A, sent);
      registry.register('DELES', sent);
      await env.processIncomingMessage(ownImage('DELES', false), 'notify', {});
      assert.equal(env.downloads(), 2);

      // Envio desfeito depois do registro (o arquivo saiu do índice): baixa.
      const gone = entry(ID_B, 'x');
      registry.register('3EB0BB', gone);
      await env.processIncomingMessage(ownImage('3EB0BB'), 'append', {});
      assert.equal(env.downloads(), 3);
      for (const file of fs.readdirSync(path.join(env.dir, 'media'))) assert.equal(modeOf(path.join(env.dir, 'media', file)), MEDIA_FILE_MODE);
      assert.equal(modeOf(path.join(env.dir, 'media')), 0o700);
    } finally { fs.rmSync(env.dir, { recursive: true, force: true }); }
  });
});

describe('PR #141 (R-2/R-5) — eco tardio de um envio incerto', () => {
  test('o eco conclui a intenção pendente e reaproveita o anexo preservado, mesmo sem o vínculo em memória', async () => {
    const registry = createOutgoingMediaRegistry(); // vazio: o vínculo de 10 min já expirou
    const ledgerDir = tmp();
    const ledger = new DurableSendLedger(path.join(ledgerDir, 'send-ledger.json'));
    const env = incomingEnv(registry, ledger);
    try {
      const key = 'send-media\u0000ana\u0000chave-eco-tardio';
      await ledger.begin(key, 'fp', { owner: 'ana', messageId: '3EB0CC' });
      await ledger.attachMedia(key, 'fp', ID_A);
      env.mediaFiles.set(ID_A, entry(ID_A, 'abc'));
      await env.processIncomingMessage(ownImage('3EB0CC'), 'notify', {});
      assert.equal(env.downloads(), 0, 'não baixa uma segunda cópia');
      assert.equal(env.conversations.get(JID).messages[0].attachment.id, ID_A, 'a mensagem usa o anexo preservado');
      for (let i = 0; i < 50 && ledger.stats().pending; i++) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(ledger.stats().pending, 0, 'a intenção pendente foi concluída pelo eco');
      const replay = await new DurableSendLedger(path.join(ledgerDir, 'send-ledger.json')).begin(key, 'fp');
      assert.equal(replay.kind, 'completed', 'a conclusão é durável: a mesma chave não reenvia');
    } finally { fs.rmSync(env.dir, { recursive: true, force: true }); fs.rmSync(ledgerDir, { recursive: true, force: true }); }
  });
});

describe('F1.7 — rota de envio de arquivo', () => {
  async function listen({ fail = false } = {}) {
    const dir = tmp();
    const mediaFiles = new Map();
    const conversations = new Map([[JID, { id: JID, name: 'Contato', phone: '5585999990001', lastMessage: '', time: '', unread: 0, messages: [] }]]);
    const calls = [];
    const registry = createOutgoingMediaRegistry();
    const socket = {
      async sendMessage(jid, content, options) {
        calls.push({ jid, options, registered: registry.size() });
        if (fail) throw new Error('falha simulada');
        return { key: { id: options.messageId, remoteJid: jid, fromMe: true } };
      }
    };
    const app = express();
    app.use((req, _res, next) => { req.crmUser = { id: 'owner', role: 'admin', name: 'Dono' }; next(); });
    app.use(messageRoutes({
      whatsapp: { socket: () => socket, connected: () => true }, mediaDir: path.join(dir, 'media'), mediaFiles, conversations,
      persistMediaIndex: () => {}, resolveRecipientJidFromPhone: async () => null, replyAccess: () => 'ok', outgoingMedia: registry
    }));
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const send = () => fetch(base + '/api/messages/send-media?jid=' + encodeURIComponent(JID), { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': 'foto.png' }, body: Buffer.from('png-sintetico') });
    return { dir, mediaFiles, calls, registry, send, close: () => new Promise(r => server.close(r)) };
  }

  test('escolhe o id da mensagem, registra o anexo antes de enviar e grava com permissão restrita', async () => {
    const env = await listen();
    try {
      const res = await env.send();
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(env.calls.length, 1);
      assert.match(env.calls[0].options.messageId, /^3EB0[0-9A-F]{36}$/);
      assert.equal(body.id, env.calls[0].options.messageId);
      assert.equal(env.calls[0].registered, 1, 'registrado antes do envio');
      assert.equal(env.registry.take(body.id)?.id, body.attachment.id);
      const media = env.mediaFiles.get(body.attachment.id);
      assert.equal(modeOf(path.join(env.dir, 'media', media.storageName)), MEDIA_FILE_MODE);
      assert.equal(modeOf(path.join(env.dir, 'media')), 0o700);
    } finally { await env.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });

  test('falha após iniciar o envio preserva o registro, o índice e o arquivo para reconciliação', async () => {
    const env = await listen({ fail: true });
    try {
      assert.equal((await env.send()).status, 502);
      assert.equal(env.registry.size(), 1, 'o eco tardio ainda pode reconciliar o anexo');
      assert.equal(env.mediaFiles.size, 1, 'o anexo potencialmente entregue continua indexado');
      assert.equal(fs.readdirSync(path.join(env.dir, 'media')).length, 1, 'o arquivo não é apagado em resultado ambíguo');
    } finally { await env.close(); fs.rmSync(env.dir, { recursive: true, force: true }); }
  });
});

describe('F1.7 — auditoria: permissões e anexos sem mensagem', () => {
  test('auditoria restringe arquivos antigos a 0600; link simbólico não é seguido', async () => {
    const dir = tmp();
    const outside = tmp();
    try {
      const media = path.join(dir, 'media');
      fs.mkdirSync(media, { mode: 0o700 });
      fs.writeFileSync(path.join(media, ID_A + '.jpg'), 'abc');
      fs.chmodSync(path.join(media, ID_A + '.jpg'), 0o644);
      fs.writeFileSync(path.join(media, 'sobra.bin'), 'x');
      fs.chmodSync(path.join(media, 'sobra.bin'), 0o666);
      fs.writeFileSync(path.join(outside, 'alvo.txt'), 'fora');
      fs.chmodSync(path.join(outside, 'alvo.txt'), 0o644);
      fs.symlinkSync(path.join(outside, 'alvo.txt'), path.join(media, 'link.jpg'));

      const { report } = await auditMediaStore(media, new Map([[ID_A, entry(ID_A, 'abc')]]));
      assert.equal(report.permissionsFixed, 2, 'anexo + arquivo sem índice');
      assert.equal(report.permissionErrors, 0);
      assert.equal(modeOf(path.join(media, ID_A + '.jpg')), 0o600);
      assert.equal(modeOf(path.join(media, 'sobra.bin')), 0o600);
      assert.equal(modeOf(path.join(outside, 'alvo.txt')), 0o644, 'o alvo do link não muda');
      assert.equal(report.ok, 1);

      const again = await auditMediaStore(media, new Map([[ID_A, entry(ID_A, 'abc')]]));
      assert.equal(again.report.permissionsFixed, 0, 'já restrito: nada a corrigir');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });

  test('conta entradas sem mensagem só com histórico completo e fora da carência; nada é apagado', () => {
    const now = Date.parse('2026-12-08T12:00:00.000Z');
    const mediaFiles = new Map([
      [ID_A, entry(ID_A, 'a')],
      [ID_B, entry(ID_B, 'b')],
      [ID_C, entry(ID_C, 'c', { createdAt: new Date(now - DAY / 2).toISOString() })]
    ]);
    const conversations = [{ id: JID, messages: [{ id: 'm1', fromMe: false, text: '', time: '', attachment: { id: ID_A } }, { id: 'm2', fromMe: true, text: 'oi', time: '' }] }];

    const unknown = unreferencedMedia(mediaFiles, conversations, { historyComplete: false, now });
    assert.deepEqual({ known: unknown.known, reason: unknown.reason, count: unknown.count, ids: unknown.ids }, { known: false, reason: 'historico_incompleto', count: 0, ids: [] });

    const known = unreferencedMedia(mediaFiles, conversations, { historyComplete: true, now });
    assert.equal(known.known, true);
    assert.deepEqual(known.ids, [ID_B], 'usado por mensagem e recente (carência de 24 h) ficam de fora');
    assert.equal(known.graceHours, 24);
    assert.equal(mediaFiles.size, 3);
  });

  test('a lista de ids no status tem no máximo 100; a contagem é a total', () => {
    const mediaFiles = new Map();
    for (let i = 0; i < 150; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      mediaFiles.set(id, entry(id, 'x'));
    }
    const report = unreferencedMedia(mediaFiles, [], { historyComplete: true, now: Date.parse('2026-12-08T00:00:00Z') });
    assert.equal(report.count, 150);
    assert.equal(report.ids.length, 100);
  });
});

describe('F1.7 — pasta de anexos só do usuário do processo (0700), sem sucesso silencioso', () => {
  test('cria a pasta que falta e restringe pasta aberta; já restrita não muda', () => {
    const dir = tmp();
    try {
      const media = path.join(dir, 'media');
      assert.equal(ensureMediaDirPrivate(media), false, 'criada já com 0700');
      assert.equal(modeOf(media), 0o700);
      fs.chmodSync(media, 0o755);
      assert.equal(ensureMediaDirPrivate(media), true);
      assert.equal(modeOf(media), 0o700);
      assert.equal(ensureMediaDirPrivate(media), false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('link simbólico ou arquivo no lugar da pasta: recusa e não mexe no alvo', () => {
    const dir = tmp();
    const outside = tmp();
    try {
      fs.chmodSync(outside, 0o755);
      fs.symlinkSync(outside, path.join(dir, 'link'));
      assert.throws(() => ensureMediaDirPrivate(path.join(dir, 'link')), error => error instanceof MediaDirUnsafeError && /link simbólico/.test(error.message));
      assert.equal(modeOf(outside), 0o755, 'o alvo do link não muda');
      fs.writeFileSync(path.join(dir, 'arquivo'), 'x');
      assert.throws(() => ensureMediaDirPrivate(path.join(dir, 'arquivo')), error => error instanceof MediaDirUnsafeError);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });

  test('falha de acesso, de E/S ou de alteração da permissão não passa como sucesso', () => {
    const dir = tmp();
    try {
      const media = path.join(dir, 'media');
      fs.mkdirSync(media);
      fs.chmodSync(media, 0o755);
      const errno = code => Object.assign(new Error(code), { code });
      const failing = overrides => ({ mkdirSync: fs.mkdirSync, openSync: fs.openSync, fstatSync: fs.fstatSync, fchmodSync: fs.fchmodSync, closeSync: fs.closeSync, lstatSync: fs.lstatSync, ...overrides });

      assert.throws(() => ensureMediaDirPrivate(media, failing({ fchmodSync: () => { throw errno('EPERM'); } })), error => error instanceof MediaDirUnsafeError && /0700 \(EPERM\)/.test(error.message));
      assert.throws(() => ensureMediaDirPrivate(media, failing({ fchmodSync: () => {} })), /continua aberta/);
      assert.throws(() => ensureMediaDirPrivate(media, failing({ openSync: () => { throw errno('EACCES'); } })), /abrir \(EACCES\)/);
      assert.throws(() => ensureMediaDirPrivate(media, failing({ fstatSync: () => { throw errno('EIO'); } })), /EIO/);
      assert.throws(() => ensureMediaDirPrivate(media, failing({ mkdirSync: () => { throw errno('EROFS'); } })), /criar \(EROFS\)/);
      assert.equal(modeOf(media), 0o755, 'nada mudou com as falhas simuladas');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('servidor real: CRM_MEDIA_DIR apontando para link simbólico impede a partida', async () => {
    const workDir = tmp();
    const outside = tmp();
    try {
      fs.chmodSync(outside, 0o755);
      fs.symlinkSync(outside, path.join(workDir, 'media-link'));
      await assert.rejects(
        startServer({ workDir, env: { NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true', CRM_MEDIA_DIR: path.join(workDir, 'media-link') } }),
        error => /Pasta de anexos \(CRM_MEDIA_DIR\) insegura: é um link simbólico/.test(error.message)
      );
      assert.equal(modeOf(outside), 0o755);
    } finally { fs.rmSync(workDir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

// Servidor real com o dublê do Baileys, que repete cada envio como messages.upsert 'append'
// (emitOwnEvents do Baileys) e conta os downloads de mídia.
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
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

describe('F1.7 — servidor real: arquivo enviado pelo CRM', () => {
  test('o eco do envio usa o arquivo salvo: uma cópia no disco, nenhum download, mensagem com o anexo', async () => {
    const workDir = tmp();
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
    const fakeState = async () => json(await fetch(control + '/state', { headers }));
    const emit = (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json());
    try {
      await until(async () => (await fakeState()).sockets.length === 1);
      await emit('connection.update', { connection: 'open' });
      await until(async () => (await json(await fetch(srv.base + '/api/whatsapp/status'))).connected);
      await emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: JID, id: 'IN1', fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'olá' } }] });
      await until(async () => (await json(await fetch(srv.base + '/api/conversations'))).some(c => c.id === JID));

      const res = await fetch(srv.base + '/api/messages/send-media?jid=' + encodeURIComponent(JID), { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': 'foto.png' }, body: Buffer.from('png-sintetico') });
      assert.equal(res.status, 200);
      const body = await res.json();

      const message = await until(async () => {
        const conversation = (await json(await fetch(srv.base + '/api/conversations'))).find(c => c.id === JID);
        const found = conversation?.messages.find(m => m.id === body.id);
        return found?.attachment && found;
      });
      assert.equal(message.fromMe, true);
      assert.equal(message.attachment.id, body.attachment.id, 'a mensagem usa o arquivo do envio');
      const state = await fakeState();
      assert.equal(state.mediaDownloads, 0, 'o eco não baixou o arquivo de novo');
      assert.deepEqual(state.sockets[0].sent.map(s => s.id), [body.id]);

      const mediaDir = path.join(workDir, 'data', 'media');
      const files = fs.readdirSync(mediaDir);
      assert.equal(files.length, 1, 'uma cópia só');
      assert.equal(modeOf(mediaDir), 0o700);
      assert.equal(modeOf(path.join(mediaDir, files[0])), 0o600);
      const index = JSON.parse(fs.readFileSync(path.join(workDir, 'data', 'media-index.json'), 'utf8'));
      assert.equal(index.length, 1);

      const download = await fetch(srv.base + body.attachment.url);
      assert.equal(download.status, 200);
      assert.equal(Buffer.from(await download.arrayBuffer()).toString(), 'png-sintetico');

      // Sem planilhas o histórico após reinício não é completo: a contagem fica desconhecida.
      const storage = await json(await fetch(srv.base + '/api/storage/status'));
      assert.equal(storage.media.unreferenced.known, false);
      assert.equal(storage.media.unreferenced.reason, 'historico_incompleto');
    } finally {
      await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
      await srv.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
