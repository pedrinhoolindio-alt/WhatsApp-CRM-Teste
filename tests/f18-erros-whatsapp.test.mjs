// F1.8 (D5, docs/f18/inventario-autorizacao.md): falhas do WhatsApp chegam ao navegador como
// texto fixo; a mensagem crua do erro fica só no log do servidor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { publicWhatsAppError, WHATSAPP_PUBLIC_ERRORS } from '../src/whatsapp/public-error.ts';
import { SessionLockedError } from '../src/whatsapp/session-lock.ts';

test('erro interno vira o texto fixo, sem caminho, id nem detalhe técnico', () => {
  const internal = Object.assign(new Error("ENOENT: no such file or directory, open '/srv/crm/.baileys_auth/creds.json'"), { code: 'ENOENT' });
  const baileys = new Error('Connection Failure: 5585999990001:12@s.whatsapp.net stream errored (conflict)');
  for (const error of [internal, baileys, 'texto solto', null, undefined, { message: 'objeto' }]) {
    assert.equal(publicWhatsAppError(error, WHATSAPP_PUBLIC_ERRORS.restart), WHATSAPP_PUBLIC_ERRORS.restart);
  }
});

test('o aviso da trava da sessão, escrito para o usuário, continua chegando como está', () => {
  const locked = new SessionLockedError({ pid: 123, host: 'servidor-ficticio' });
  assert.equal(publicWhatsAppError(locked, WHATSAPP_PUBLIC_ERRORS.start), locked.message);
  assert.doesNotMatch(locked.message, /123|servidor-ficticio/);
});

test('textos fixos não trazem detalhes técnicos', () => {
  for (const text of Object.values(WHATSAPP_PUBLIC_ERRORS)) {
    assert.ok(text.length > 10);
    assert.doesNotMatch(text, /@|\/|\\|Error|ENOENT|stack/i);
  }
});

test('server.ts não emite whatsapp:error nem responde o connect com a mensagem crua do erro', () => {
  const source = fs.readFileSync('server.ts', 'utf8');
  // Vários números: a sessão de cada número (src/whatsapp/line-session.ts) avisa por onError,
  // que o server.ts repassa como whatsapp:error. Os textos que chegam lá são fixos.
  const session = fs.readFileSync('src/whatsapp/line-session.ts', 'utf8');
  const emits = [...source.matchAll(/emit(?:AdminEvent)?\(\s*'whatsapp:error'\s*,([^;]*);/g)].map(m => m[1]);
  assert.ok(emits.length >= 1, 'a emissão de whatsapp:error continua no server.ts');
  for (const args of emits) assert.doesNotMatch(args, /\.message|String\(/, args);
  const onErrors = [...session.matchAll(/onError\?\.\(([^;]*)\);/g)].map(m => m[1]);
  assert.ok(onErrors.length >= 2, 'QR e reinício após pareamento continuam avisando');
  for (const args of onErrors) assert.match(args, /^WHATSAPP_PUBLIC_ERRORS\.|^publicWhatsAppError\(/, args);
  const connect = source.slice(source.indexOf('async function connectLine('), source.indexOf("app.post('/api/whatsapp/disconnect'"));
  assert.match(connect, /publicWhatsAppError\(error, WHATSAPP_PUBLIC_ERRORS\.start\)/);
  assert.doesNotMatch(connect, /error\.message/);
});
