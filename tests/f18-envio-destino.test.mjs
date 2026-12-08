// F1.8 — correção da divergência D3 (docs/f18/inventario-autorizacao.md): `jid` de uma
// conversa e `to` de outro número registravam o envio numa conversa e entregavam em outra.
// Agora o servidor recusa (409) sem enviar nada. Dados fictícios; dublê do Baileys.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, ownerLoginBody } from './helpers/owner.mjs';

const PHONE_A = '5585999990001';
const PHONE_B = '5585999990002';
const PN = PHONE_A + '@s.whatsapp.net';
const PN_B = PHONE_B + '@s.whatsapp.net';
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

describe('F1.8 D3 — envio só para o telefone da própria conversa', () => {
  let srv, workDir, cookie, control, headers;
  const fake = {
    state: async () => json(await fetch(control + '/state', { headers })),
    emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json())
  };
  const api = (method, route, { body, auth = true, extra = {} } = {}) => fetch(srv.base + route, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { cookie } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const sentJids = async () => (await fake.state()).sockets[0].sent.map(s => s.jid);
  const conversationsSnapshot = async () => (await json(await api('GET', '/api/conversations'))).map(c => ({ id: c.id, messages: c.messages.length, lastMessage: c.lastMessage }));
  const mediaFiles = () => {
    const dir = path.join(workDir, 'data', 'media');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name !== 'index.json') : [];
  };

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-d3-'));
    fs.mkdirSync(path.join(workDir, 'data'), { recursive: true });
    // Mesmo preparo do helper para TOTP: registro do último código aceito numa partida anterior.
    fs.writeFileSync(path.join(workDir, 'data', 'owner-totp.json'), JSON.stringify({ lastStep: Math.floor(Date.now() / 30_000) - 10 }));
    const authDir = path.join(workDir, 'baileys');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({
      workDir,
      env: {
        NODE_ENV: 'production', ...OWNER_ENV,
        FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
        NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
      }
    });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    const login = await fetch(srv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await ownerLoginBody(srv.base)) });
    assert.equal(login.status, 200);
    cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await until(async () => (await json(await api('GET', '/api/whatsapp/status'))).connected);
    await fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN, id: 'IN1', fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'olá' } }] });
    await fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN_B, id: 'IN2', fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'oi' } }] });
    await until(async () => (await json(await api('GET', '/api/conversations'))).length === 2);
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });


  test('texto: jid da conversa A com telefone de B dá 409 e nada é enviado nem registrado', async () => {
    const before = await conversationsSnapshot();
    const res = await api('POST', '/api/messages/send', { body: { jid: PN, to: PHONE_B, text: 'não deveria sair' } });
    assert.equal(res.status, 409);
    assert.match((await json(res)).error, /não pertence a esta conversa/);
    assert.deepEqual(await sentJids(), []);
    assert.deepEqual(await conversationsSnapshot(), before);
  });

  test('arquivo: jid da conversa A com telefone de B dá 409, sem envio e sem arquivo gravado', async () => {
    const before = mediaFiles();
    const query = new URLSearchParams({ jid: PN, to: PHONE_B });
    const res = await fetch(srv.base + '/api/messages/send-media?' + query, {
      method: 'POST', headers: { cookie, 'content-type': 'text/plain', 'x-file-name': 'teste.txt' }, body: 'conteúdo fictício'
    });
    assert.equal(res.status, 409);
    assert.deepEqual(await sentJids(), []);
    assert.deepEqual(mediaFiles(), before);
  });

  test('jid com o telefone da própria conversa, ou sem telefone, segue enviando para ela', async () => {
    assert.equal((await api('POST', '/api/messages/send', { body: { jid: PN, to: PHONE_A, text: 'resposta A' } })).status, 200);
    assert.equal((await api('POST', '/api/messages/send', { body: { jid: PN, text: 'resposta A sem telefone' } })).status, 200);
    assert.equal((await api('POST', '/api/messages/send', { body: { jid: PN, to: '+55 (85) 99999-0001', text: 'telefone formatado' } })).status, 200);
    assert.deepEqual(await sentJids(), [PN, PN, PN]);
  });

  test('a conversa B, com o próprio telefone, continua recebendo normalmente', async () => {
    const res = await api('POST', '/api/messages/send', { body: { jid: PN_B, to: PHONE_B, text: 'resposta B' } });
    assert.equal(res.status, 200);
    assert.equal((await sentJids()).at(-1), PN_B);
  });
});
