// Verificação em duas etapas do proprietário (TOTP, RFC 6238), sem provedor externo.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, json } from './helpers/server.mjs';
import { TEST_OWNER, OWNER_ENV } from './helpers/owner.mjs';
import {
  base32Encode, base32Decode, generateTotpSecret, parseTotpSecret, totpCodeForStep, totpStep, verifyTotp, totpUri
} from '../src/totp.ts';

const post = (base, route, body) => fetch(base + route, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

describe('TOTP (RFC 6238)', () => {
  // Vetores oficiais da RFC 6238, apêndice B (SHA-1, segredo "12345678901234567890").
  // A RFC dá 8 dígitos; os 6 finais são o código de 6 dígitos.
  const rfcKey = new TextEncoder().encode('12345678901234567890');
  const vectors = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']];

  test('bate com os vetores oficiais da RFC', () => {
    for (const [seconds, code] of vectors) assert.equal(totpCodeForStep(rfcKey, totpStep(seconds * 1000)), code, String(seconds));
  });

  test('base32 ida e volta, e segredo curto ou inválido é recusado', () => {
    assert.equal(base32Encode(rfcKey), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    assert.deepEqual(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq'), rfcKey);
    const secret = generateTotpSecret();
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.equal(parseTotpSecret(secret).length, 20);
    assert.equal(parseTotpSecret('ABCDEFGH'), null, 'menos de 128 bits');
    assert.equal(parseTotpSecret('isto-não-é-base32!'), null);
    assert.equal(parseTotpSecret(''), null);
  });

  test('aceita um passo de diferença no relógio, recusa dois', () => {
    const now = 1_765_000_000_000;
    const step = totpStep(now);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step), rfcKey, now), step);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step - 1), rfcKey, now), step - 1);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step + 1), rfcKey, now), step + 1);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step - 2), rfcKey, now), null);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step + 2), rfcKey, now), null);
  });

  test('código já usado (ou mais antigo) não entra de novo', () => {
    const now = 1_765_000_000_000;
    const step = totpStep(now);
    const code = totpCodeForStep(rfcKey, step);
    assert.equal(verifyTotp(code, rfcKey, now, step), null);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step - 1), rfcKey, now, step), null);
    assert.equal(verifyTotp(totpCodeForStep(rfcKey, step + 1), rfcKey, now, step), step + 1);
  });

  test('formato errado é recusado', () => {
    const now = 1_765_000_000_000;
    for (const bad of ['', '12345', '1234567', 'abcdef', '12 34 5', null, undefined]) assert.equal(verifyTotp(bad, rfcKey, now), null, String(bad));
    assert.equal(verifyTotp(' ' + totpCodeForStep(rfcKey, totpStep(now)) + ' ', rfcKey, now), totpStep(now), 'espaços em volta são ignorados');
  });

  test('endereço otpauth para o app autenticador', () => {
    const uri = totpUri('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 'dono@exemplo.test');
    assert.match(uri, /^otpauth:\/\/totp\/ConversaCRM%3Adono%40exemplo\.test\?/);
    for (const part of ['secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 'issuer=ConversaCRM', 'digits=6', 'period=30', 'algorithm=SHA1']) assert.ok(uri.includes(part), part);
  });
});

describe('login com verificação em duas etapas', () => {
  const secret = generateTotpSecret();
  const key = parseTotpSecret(secret);
  const codeNow = (offset = 0) => totpCodeForStep(key, totpStep(Date.now()) + offset);
  let srv;
  before(async () => { srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV, CRM_OWNER_TOTP_SECRET: secret } }); });
  after(async () => { await srv?.stop(); });

  test('a tela sabe que precisa pedir o código; o segredo não aparece em lugar nenhum', async () => {
    const options = await fetch(srv.base + '/api/auth/options');
    assert.equal(options.status, 200);
    assert.deepEqual(await json(options), { totp: true });
    assert.ok(!srv.output.includes(secret), 'segredo fora do log');
  });

  test('sem código, com código errado ou com senha errada: 401 com a mesma mensagem', async () => {
    const wrong = codeNow() === '000000' ? '111111' : '000000';
    const attempts = [
      { email: TEST_OWNER.email, password: TEST_OWNER.password },
      { email: TEST_OWNER.email, password: TEST_OWNER.password, code: wrong },
      { email: TEST_OWNER.email, password: 'senha-errada-qualquer', code: codeNow() }
    ];
    for (const body of attempts) {
      const res = await post(srv.base, '/api/auth/login', body);
      assert.equal(res.status, 401);
      assert.deepEqual(await json(res), { error: 'E-mail, senha ou código inválidos.' });
    }
  });

  test('senha e código certos entram; o mesmo código não entra de novo', async () => {
    // Código do próximo passo (relógio do celular adiantado): aceito e marca o passo como usado.
    const code = codeNow(1);
    const ok = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password, code });
    assert.equal(ok.status, 200, JSON.stringify(await json(ok.clone())));
    const replay = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password, code });
    assert.equal(replay.status, 401);
    const older = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password, code: codeNow() });
    assert.equal(older.status, 401, 'código de passo anterior ao usado também é recusado');
  });

  test('códigos errados contam no limite de tentativas', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password, code: 'abcdef' });
    assert.equal(last.status, 429);
  });
});

describe('configuração do segredo', () => {
  test('produção não sobe com segredo TOTP inválido (não desliga a segunda etapa em silêncio)', async () => {
    await assert.rejects(
      () => startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV, CRM_OWNER_TOTP_SECRET: 'curto' } }),
      /CRM_OWNER_TOTP_SECRET em formato inválido/
    );
  });

  test('sem segredo, o login continua só com senha e a tela não pede código', async () => {
    const srv = await startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV } });
    try {
      assert.deepEqual(await json(await fetch(srv.base + '/api/auth/options')), { totp: false });
      const ok = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password });
      assert.equal(ok.status, 200);
      assert.match(srv.output, /Verificação em duas etapas desligada/);
    } finally { await srv.stop(); }
  });
});
