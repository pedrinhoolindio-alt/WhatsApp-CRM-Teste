// F1.7 — logs seguros: nenhum número, JID, e-mail ou segredo nos logs do servidor.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Writable } from 'node:stream';
import { redactLogText, formatSafe, installSafeConsole, installSafeStream } from '../src/ops/safe-log.ts';
import { startServer, json } from './helpers/server.mjs';

const PHONE = '5585999990001';
const JID = PHONE + '@s.whatsapp.net';

describe('F1.7 — filtro de logs', () => {
  test('troca JIDs, telefones, e-mails e segredos; preserva datas, horas, ids e números pequenos', () => {
    const out = redactLogText([
      `jid ${JID} lid 123456789012345:12@lid grupo 120363000000000000@g.us`,
      'tel +55 (85) 99999-0001 | 85 99999-0001 | 5585999990001',
      'e-mail pedro.x@example.com',
      'Authorization: Bearer abc.def token=XYZ123 "password":"p4ss"',
      'chave AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHH1234=='
    ].join('\n'));
    for (const leaked of ['99999', PHONE, '123456789012345', '120363', 'pedro.x', 'abc.def', 'XYZ123', 'p4ss', 'AAAABBBB']) {
      assert.ok(!out.includes(leaked), `vazou ${leaked}: ${out}`);
    }
    const kept = '2026-12-08T14:20:41.062Z delayMs: 2000 size 1048576 id 6b179b8f-9314-83e9-9298-534e2c5deaa5 statusCode 428';
    assert.equal(redactLogText(kept), kept);
  });

  test('telefones em vários formatos, inclusive internacionais', () => {
    for (const phone of ['+55 (85) 9 9999-0001', '+55 85 99999-0001', '(085) 99999.0001', '+55 85 999990001', '5585999990001', '+1 415-555-0123', '+44 20 7946 0958', '+351 912 345 678']) {
      const out = redactLogText(`contato ${phone} fim`);
      assert.equal(out, 'contato [número] fim', phone);
    }
    assert.equal(redactLogText('tel:+5585999990001'), 'tel:[número]');
  });

  test('segredos com pontuação, entre aspas, Authorization e Cookie inteiros', () => {
    const cases = {
      'token=abc.def-ghi/jkl': 'token=[segredo]',
      '"token": "abc def.ghi"': '"token": "[segredo]"',
      "password='p@ss w0rd'": "password='[segredo]'",
      '{"senha":"a\\"b c"}': '{"senha":"[segredo]"}',
      'api_key=XYZ': 'api_key=[segredo]',
      'Authorization: Basic dXNlcjpwYXNz': 'Authorization: [segredo]',
      'Cookie: crm_session=abc; outro=def': 'Cookie: [segredo]',
      'Bearer eyJhbGciOi.payload.sig': 'Bearer [segredo]'
    };
    for (const [input, expected] of Object.entries(cases)) assert.equal(redactLogText(input), expected, input);
  });

  test('números que não são telefone ficam legíveis (curtos); ids numéricos longos são tratados como sensíveis', () => {
    const kept = 'statusCode 428 port 3000 size 1048576 attempt 10 [2000,5000,15000] ids 12345 e 1234567 ip 127.0.0.1 em 2026-12-08 14:20';
    assert.equal(redactLogText(kept), kept);
    // Regra conservadora: 8+ dígitos podem ser telefone; o filtro não tenta adivinhar.
    assert.equal(redactLogText('messageTimestamp 1733650000'), 'messageTimestamp [número]');
  });

  test('erros (mensagem e stack) e objetos passam pelo filtro; linha muito longa é cortada', () => {
    const error = new Error(`falha ao enviar para ${JID}`);
    const text = formatSafe(['[x]', error, { to: PHONE, nested: { jid: JID } }]);
    assert.ok(!text.includes(PHONE) && !text.includes('99999'), text);
    assert.match(text, /falha ao enviar para \[jid\]/);
    assert.ok(formatSafe(['a'.repeat(10_000)]).length < 4_100);
  });

  test('installSafeConsole filtra log/info/warn/error/debug e não instala duas vezes', () => {
    const lines = [];
    const fake = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(m => [m, (...args) => lines.push([m, ...args])]));
    installSafeConsole(fake);
    installSafeConsole(fake);
    for (const m of ['log', 'info', 'warn', 'error', 'debug']) fake[m]('contato', JID, { phone: PHONE });
    assert.equal(lines.length, 5);
    for (const [, line, ...rest] of lines) {
      assert.equal(rest.length, 0, 'uma única string já filtrada');
      assert.ok(!line.includes(PHONE) && !line.includes('99999'), line);
    }
  });

  test('escritas diretas em stdout/stderr (string e Buffer) também passam pelo filtro', () => {
    const written = [];
    const stream = { write: (chunk, ...rest) => { written.push([chunk, ...rest]); return true; } };
    installSafeStream(stream);
    installSafeStream(stream);
    stream.write(`direto ${JID}\n`);
    stream.write(Buffer.from(`buffer +55 85 99999-0001\n`), () => {});
    stream.write(`com encoding ${PHONE}\n`, 'utf8');
    assert.deepEqual(written.map(w => w[0]), ['direto [jid]\n', 'buffer [número]\n', 'com encoding [número]\n']);
    assert.equal(written[1][1], 'utf8', 'Buffer filtrado é escrito como texto UTF-8');
    assert.equal(typeof written[1][2], 'function', 'callback preservado');
    assert.equal(written[2][1], 'utf8', 'encoding preservado');
  });

  test('Buffer com encoding do chamador: o encoding não vale para o texto filtrado; callback preservado', () => {
    const written = [];
    const real = new Writable({ write(chunk, _enc, done) { written.push(chunk.toString('utf8')); done(); } });
    installSafeStream(real);
    let called = 0;
    real.write(Buffer.from(`acentuação ${PHONE}\n`, 'utf8'), 'hex', () => { called++; });
    real.write(new Uint8Array(Buffer.from(`uint8 ${JID}\n`)), 'latin1');
    return new Promise(resolve => real.end(resolve)).then(() => {
      assert.deepEqual(written, ['acentuação [número]\n', 'uint8 [jid]\n']);
      assert.equal(called, 1);
    });
  });
});

// Servidor real com o dublê do Baileys: percorre chegada de mensagem, status e falha de envio.
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

test('F1.7 — servidor real: logs sem número, JID nem texto da mensagem', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-logs-'));
  // Até o caminho da sessão tem um número, para provar que o filtro pega o que o código registra.
  const authDir = path.join(workDir, PHONE, 'baileys');
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
  const controlPort = await freePort();
  const token = randomBytes(24).toString('hex');
  const srv = await startServer({
    workDir,
    env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true', WHATSAPP_AUTH_DIR: authDir,
      FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim()
    }
  });
  const control = `http://127.0.0.1:${controlPort}`;
  const headers = { 'x-fake-token': token };
  const emit = (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) });
  try {
    await until(async () => (await json(await fetch(control + '/state', { headers }))).sockets.length === 1);
    await emit('connection.update', { connection: 'open' });
    await until(async () => (await json(await fetch(srv.base + '/api/whatsapp/status'))).connected);
    await emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: { remoteJid: JID, id: 'MSG-LOG-1', fromMe: false }, pushName: 'Pessoa Teste', messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'texto-secreto-do-cliente' } }]
    });
    await until(async () => (await json(await fetch(srv.base + '/api/conversations'))).some?.(c => c.id === JID) || srv.output.includes('incoming-chat'));
    await emit('messages.update', [{ key: { id: 'MSG-LOG-1', remoteJid: JID }, update: { status: 3 } }]);
    const failed = await fetch(srv.base + '/api/messages/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jid: JID, to: PHONE, text: 'resposta-secreta [falhar]' }) });
    assert.equal(failed.status, 502);
    await emit('connection.update', { connection: 'close', lastDisconnect: { error: Object.assign(new Error(`Connection Failure ${JID} +55 85 99999-0001`), { output: { statusCode: 428 } }) } });
    await sleep(300);

    const output = srv.output;
    assert.match(output, /\[WhatsApp\]\[send\] Falha/, 'o erro de envio foi registrado');
    assert.match(output, /\[jid\]/, 'com o destinatário trocado pelo marcador');
    for (const leaked of [PHONE, '99999-0001', 'texto-secreto-do-cliente', 'resposta-secreta', 'Pessoa Teste', token]) {
      assert.ok(!output.includes(leaked), `log vazou "${leaked}":\n${output}`);
    }
  } finally {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => undefined);
    await srv.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
