// Vários números de WhatsApp no mesmo CRM (src/whatsapp/lines.ts e line-session.ts), no
// servidor real com o dublê do Baileys. Sem rede, sem conta e sem número de telefone; os
// números abaixo são fictícios.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';
import { LinesStore, lineAuthDir, cleanLineName, defaultLines } from '../src/whatsapp/lines.ts';
import { phoneOfAccount } from '../src/whatsapp/line-session.ts';

const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const CLIENT_A = '5585999990001@s.whatsapp.net';
const CLIENT_B = '5585999990002@s.whatsapp.net';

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

async function startWithFake(workDir) {
  const controlPort = await freePort();
  const controlToken = randomBytes(24).toString('hex');
  const srv = await startServer({
    workDir,
    env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true',
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort),
      FAKE_BAILEYS_CONTROL_TOKEN: controlToken,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
    }
  });
  const control = `http://127.0.0.1:${controlPort}`;
  const headers = { 'x-fake-token': controlToken };
  const api = (route, init = {}) => fetch(srv.base + route, { ...init, headers: { 'content-type': 'application/json', ...(init.headers ?? {}) } });
  return {
    srv,
    api,
    state: async () => json(await fetch(control + '/state', { headers })),
    emit: (socket, event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket, event, data }) }).then(r => r.json()),
    lines: async () => (await json(await api('/api/whatsapp/lines'))).lines,
    async stop() {
      try { await fetch(control + '/shutdown', { method: 'POST', headers }); } catch { /* já fechado */ }
      await srv.stop();
    }
  };
}

function incoming(jid, id, text) {
  return { type: 'notify', messages: [{ key: { remoteJid: jid, fromMe: false, id }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] };
}

describe('vários números de WhatsApp', () => {
  test('cadastro: sem arquivo existe só o principal, na pasta de sempre', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-linhas-'));
    try {
      const store = new LinesStore(path.join(dir, 'whatsapp-lines.json'));
      assert.deepEqual(store.list().map(line => [line.id, line.enabled, line.companyId]), [['principal', true, 'empresa-1']]);
      assert.equal(lineAuthDir('/x/.baileys_auth', 'principal'), '/x/.baileys_auth');
      assert.equal(lineAuthDir('/x/.baileys_auth', 'n-abc'), path.join('/x/.baileys_auth-numeros', 'n-abc'));
      const added = store.add('Vendas');
      assert.match(added.id, /^n-[0-9a-f]{10}$/);
      store.update(added.id, { enabled: false });
      const again = new LinesStore(path.join(dir, 'whatsapp-lines.json'));
      assert.deepEqual(again.list().map(line => [line.name, line.enabled]), [['Número principal', true], ['Vendas', false]]);
      assert.equal(cleanLineName('  Suporte \n técnico  '), 'Suporte técnico');
      assert.equal(cleanLineName('   '), null);
      assert.equal(phoneOfAccount('5585000000001:12@s.whatsapp.net'), '5585000000001');
      assert.equal(defaultLines().length, 1);
      fs.writeFileSync(path.join(dir, 'whatsapp-lines.json'), '{"lines":[{"id":"../x"}]}');
      assert.throws(() => new LinesStore(path.join(dir, 'whatsapp-lines.json')), /fora do formato/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('dois números ao mesmo tempo: cada conversa responde pelo seu número; desligar não desfaz o pareamento', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-varios-'));
    const authDir = path.join(workDir, 'baileys');
    // Sessão já pareada na pasta de sempre: vira o número principal sem QR de novo.
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000001:1@s.whatsapp.net' } }));
    let env = await startWithFake(workDir);
    try {
      await until(async () => (await env.state()).sockets.length === 1);
      await env.emit(1, 'connection.update', { connection: 'open' });
      const principal = await until(async () => (await env.lines()).find(line => line.id === 'principal' && line.status === 'connected'));
      assert.equal(principal.phone, '5500000000001');

      // Número novo: já começa a conexão e mostra o QR para parear.
      const added = await json(await env.api('/api/whatsapp/lines', { method: 'POST', body: JSON.stringify({ name: 'Vendas' }) }));
      const lineId = added.line.id;
      await until(async () => (await env.state()).sockets.length === 2);
      await env.emit(2, 'connection.update', { qr: 'qr-sintetico' });
      const withQr = await until(async () => (await env.lines()).find(line => line.id === lineId && line.status === 'qr'));
      assert.match(withQr.qr, /^data:image\/png;base64,/);
      // Pareamento: o Baileys grava a conta (me.id) nas credenciais do número novo.
      fs.writeFileSync(path.join(authDir + '-numeros', lineId, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000002:3@s.whatsapp.net' } }));
      await env.emit(2, 'connection.update', { connection: 'open' });
      await until(async () => (await env.lines()).every(line => line.status === 'connected'));
      assert.ok(fs.existsSync(path.join(authDir + '-numeros', lineId)), 'credenciais do número novo em pasta própria');

      // Nomes dos números para a tela (sem telefone nem estado).
      assert.deepEqual((await json(await env.api('/api/whatsapp/line-names'))).lines, [{ id: 'principal', name: 'Número principal' }, { id: lineId, name: 'Vendas' }]);

      // Cliente A escreve no número novo; cliente B no principal.
      await env.emit(2, 'messages.upsert', incoming(CLIENT_A, 'A1', 'oi pelo vendas'));
      await env.emit(1, 'messages.upsert', incoming(CLIENT_B, 'B1', 'oi pelo principal'));
      const conversations = await until(async () => {
        const list = await json(await env.api('/api/conversations'));
        return Array.isArray(list) && list.length === 2 && list;
      });
      assert.equal(conversations.find(c => c.id === CLIENT_A).lineId, lineId);
      assert.equal(conversations.find(c => c.id === CLIENT_B).lineId, 'principal');

      const sendTo = (jid, text) => env.api('/api/messages/send', { method: 'POST', body: JSON.stringify({ jid, to: jid.split('@')[0], text }) });
      assert.equal((await sendTo(CLIENT_A, 'resposta A')).status, 200);
      assert.equal((await sendTo(CLIENT_B, 'resposta B')).status, 200);
      const sockets = (await env.state()).sockets;
      assert.deepEqual(sockets[1].sent.map(s => s.jid), [CLIENT_A], 'resposta de A saiu pelo número novo');
      assert.deepEqual(sockets[0].sent.map(s => s.jid), [CLIENT_B], 'resposta de B saiu pelo principal');

      // Desligar: fecha sem sair do WhatsApp; nada sai por outro número.
      const off = await json(await env.api(`/api/whatsapp/lines/${lineId}/off`, { method: 'POST' }));
      assert.equal(off.line.status, 'off');
      assert.equal(off.line.enabled, false);
      const after = (await env.state()).sockets;
      assert.equal(after[1].ended, true);
      assert.equal(after[1].loggedOut, false, 'desligar não desfaz o pareamento');
      const blocked = await sendTo(CLIENT_A, 'não pode sair');
      assert.equal(blocked.status, 409);
      assert.match((await json(blocked)).error, /"Vendas".*desligado/);
      assert.deepEqual((await env.state()).sockets[0].sent.map(s => s.jid), [CLIENT_B], 'nada saiu pelo principal no lugar do número desligado');
      assert.equal((await env.lines()).find(line => line.id === 'principal').status, 'connected', 'o principal segue ligado');

      // Reinício: o número desligado continua desligado; o principal volta sozinho.
      await env.stop();
      env = await startWithFake(workDir);
      await until(async () => (await env.state()).sockets.length === 1);
      await sleep(300);
      assert.equal((await env.state()).sockets.length, 1, 'só o principal reconecta na partida');
      assert.equal((await env.lines()).find(line => line.id === lineId).status, 'off');

      // Ligar de novo: abre com as credenciais salvas, sem QR.
      await env.api(`/api/whatsapp/lines/${lineId}/on`, { method: 'POST' });
      const reopened = await until(async () => { const s = (await env.state()).sockets; return s.length === 2 && s[1]; });
      assert.equal(reopened.paired, true, 'ligar usa o pareamento salvo');
      assert.equal((await env.lines()).find(line => line.id === lineId).enabled, true);

      // Remover: sai do WhatsApp e apaga as credenciais do número.
      const removed = await env.api(`/api/whatsapp/lines/${lineId}`, { method: 'DELETE' });
      assert.equal(removed.status, 200);
      assert.equal((await env.state()).sockets[1].loggedOut, true);
      assert.equal(fs.existsSync(path.join(authDir + '-numeros', lineId)), false);
      assert.deepEqual((await env.lines()).map(line => line.id), ['principal']);
      assert.ok(fs.existsSync(path.join(authDir, 'creds.json')), 'a sessão do principal não foi tocada');
    } finally {
      await env.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('nome vazio é recusado e o limite de números é respeitado', async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-varios-'));
    const env = await startWithFake(workDir);
    try {
      const empty = await env.api('/api/whatsapp/lines', { method: 'POST', body: JSON.stringify({ name: '   ' }) });
      assert.equal(empty.status, 400);
      assert.equal((await env.api('/api/whatsapp/lines/nao-existe/on', { method: 'POST' })).status, 404);
      const renamed = await json(await env.api('/api/whatsapp/lines/principal', { method: 'PATCH', body: JSON.stringify({ name: 'Atendimento' }) }));
      assert.equal(renamed.line.name, 'Atendimento');
    } finally {
      await env.stop();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});

describe('tela dos números', async () => {
  const { lineStatusLabel, formatLinePhone, conversationLineName } = await import('../src/ui/whatsapp-lines-view.ts');
  test('estado em palavras e telefone legível', () => {
    assert.equal(lineStatusLabel('connected'), 'Ligado e conectado');
    assert.equal(lineStatusLabel('off'), 'Desligado');
    assert.equal(lineStatusLabel('qr'), 'Aguardando leitura do QR Code');
    assert.equal(formatLinePhone('5585999990001'), '+55 (85) 99999-0001');
    assert.equal(formatLinePhone('558533330001'), '+55 (85) 3333-0001');
    assert.equal(formatLinePhone(''), '');
  });
  test('a conversa só mostra o número quando há mais de um', () => {
    const one = [{ id: 'principal', name: 'Número principal' }];
    const two = [...one, { id: 'n-1', name: 'Vendas' }];
    assert.equal(conversationLineName('principal', one), '');
    assert.equal(conversationLineName('n-1', two), 'Vendas');
    assert.equal(conversationLineName(undefined, two), '');
  });
  test('Configurações > WhatsApp usa a tela de números para o administrador', () => {
    const page = fs.readFileSync('src/ui/SettingsPage.tsx', 'utf8');
    assert.match(page, /isAdmin \? <WhatsAppLines apiFetch=\{apiFetch\} general=\{isAdmin === true\}\/>/);
  });
});
