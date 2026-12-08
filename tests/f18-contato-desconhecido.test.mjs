// F1.8 — correção da divergência D2 (docs/f18/inventario-autorizacao.md): PUT
// /api/contacts/:id com qualquer id criava um contato. Agora um id que não é contato, conversa
// nem endereço do WhatsApp (PN/LID) responde 404 sem gravar. Conversa sem cadastro interno e
// endereço PN/LID seguem editáveis (comportamento caracterizado na Fase 0). Dados fictícios.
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

describe('F1.8 D2 — edição só de contato ou conversa existente', () => {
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
  const contactsFile = () => {
    const file = path.join(workDir, 'data', 'contacts.json');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };
  const put = (id, body) => api('PUT', '/api/contacts/' + encodeURIComponent(id), { body });

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-d2-'));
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


  test('id desconhecido: 404 e nada é gravado', async () => {
    const before = contactsFile();
    const contactsBefore = await json(await api('GET', '/api/contacts'));
    for (const id of ['contato-inexistente', '5585999990099', 'abc@exemplo.com', '../contacts']) {
      const res = await put(id, { crmName: 'Não deveria existir', phone: '5585999990099' });
      assert.equal(res.status, 404, id);
      assert.match((await json(res)).error, /não encontrado/);
    }
    assert.equal(contactsFile(), before);
    assert.deepEqual(await json(await api('GET', '/api/contacts')), contactsBefore);
    assert.equal((await fake.state()).sockets[0].sent.length, 0);
  });

  test('conversa sem cadastro interno continua editável pelo id da conversa', async () => {
    const res = await put(PN, { crmName: 'Cliente A', phone: PHONE_A, phoneUnchanged: true });
    assert.equal(res.status, 200);
    const data = await json(res);
    assert.equal(data.contact.crmName, 'Cliente A');
    const conversation = (await json(await api('GET', '/api/conversations'))).find(c => c.id === PN);
    assert.equal(conversation.name, 'Cliente A');
  });

  test('contato já cadastrado é editado pelo próprio id e pelo telefone', async () => {
    const created = (await json(await api('GET', '/api/contacts'))).find(c => c.phone === PHONE_A);
    assert.ok(created, 'contato criado no teste anterior');
    assert.equal((await put(created.id, { crmName: 'Cliente A2', phone: PHONE_A, phoneUnchanged: true })).status, 200);
    assert.equal((await put(PHONE_A, { crmName: 'Cliente A3', phone: PHONE_A, phoneUnchanged: true })).status, 200);
    assert.equal((await json(await api('GET', '/api/contacts'))).find(c => c.id === created.id).crmName, 'Cliente A3');
  });
});
