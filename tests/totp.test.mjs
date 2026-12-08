// Verificação em duas etapas do proprietário (TOTP, RFC 6238), sem provedor externo.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
  const env = { NODE_ENV: 'production', ...OWNER_ENV, CRM_OWNER_TOTP_SECRET: secret };
  const stepNow = () => totpStep(Date.now());
  const codeNow = (offset = 0) => totpCodeForStep(key, stepNow() + offset);
  const login = (srv, code) => post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password, ...(code === undefined ? {} : { code }) });
  /** Pasta de dados com o registro do último passo aceito já gravado (como numa partida anterior). */
  function workDirWithLastStep(lastStep) {
    const workDir = mkdtempSync(path.join(tmpdir(), 'crm-totp-'));
    mkdirSync(path.join(workDir, 'data'), { recursive: true });
    if (lastStep !== undefined) writeFileSync(path.join(workDir, 'data', 'owner-totp.json'), JSON.stringify({ lastStep }));
    return workDir;
  }

  test('a tela sabe que precisa pedir o código; o segredo não aparece em lugar nenhum', async () => {
    const workDir = workDirWithLastStep(stepNow() - 5);
    const srv = await startServer({ env, workDir });
    try {
      const options = await fetch(srv.base + '/api/auth/options');
      assert.equal(options.status, 200);
      assert.deepEqual(await json(options), { totp: true });
      assert.ok(!srv.output.includes(secret), 'segredo fora do log');
    } finally { await srv.stop(); rmSync(workDir, { recursive: true, force: true }); }
  });

  test('sem código, com código errado ou com senha errada: 401 com a mesma mensagem', async () => {
    const workDir = workDirWithLastStep(stepNow() - 5);
    const srv = await startServer({ env, workDir });
    try {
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
    } finally { await srv.stop(); rmSync(workDir, { recursive: true, force: true }); }
  });

  test('código usado não entra de novo, nem depois de reiniciar o servidor com os mesmos dados', async () => {
    const workDir = workDirWithLastStep(stepNow() - 5);
    let srv = await startServer({ env, workDir });
    try {
      const code = codeNow();
      const ok = await login(srv, code);
      assert.equal(ok.status, 200, JSON.stringify(await json(ok.clone())));
      assert.equal((await login(srv, code)).status, 401, 'mesmo processo');
      const saved = JSON.parse(readFileSync(path.join(workDir, 'data', 'owner-totp.json'), 'utf8'));
      assert.ok(saved.lastStep >= stepNow() - 1, 'passo gravado em disco');
      assert.equal(statSync(path.join(workDir, 'data', 'owner-totp.json')).mode & 0o777, 0o600);

      await srv.stop();
      srv = await startServer({ env, workDir });
      assert.equal((await login(srv, code)).status, 401, 'depois de reiniciar');
      assert.equal((await login(srv, totpCodeForStep(key, saved.lastStep - 1))).status, 401, 'passo anterior');
      const next = await login(srv, totpCodeForStep(key, saved.lastStep + 1));
      assert.equal(next.status, 200, 'código do passo seguinte entra');
    } finally { await srv.stop(); rmSync(workDir, { recursive: true, force: true }); }
  });

  test('sem o registro em disco (primeira partida ou pasta perdida), recusa os códigos da janela atual', async () => {
    // Perto da virada do passo de 30 s o relógio pode mudar entre a partida e o login;
    // começa logo depois de uma virada para o teste não depender de sorte.
    const intoStep = (Date.now() / 1000) % 30;
    if (intoStep > 20) await new Promise(resolve => setTimeout(resolve, (30 - intoStep + 0.5) * 1000));
    const workDir = workDirWithLastStep(undefined);
    const srv = await startServer({ env, workDir });
    try {
      for (const offset of [-1, 0, 1]) assert.equal((await login(srv, codeNow(offset))).status, 401, String(offset));
    } finally { await srv.stop(); rmSync(workDir, { recursive: true, force: true }); }
  });

  test('se não conseguir gravar o registro, o login não acontece (503)', async () => {
    const workDir = workDirWithLastStep(stepNow() - 5);
    const srv = await startServer({ env, workDir });
    try {
      // Um diretório no lugar do arquivo faz a gravação falhar.
      rmSync(path.join(workDir, 'data', 'owner-totp.json'));
      mkdirSync(path.join(workDir, 'data', 'owner-totp.json'));
      const res = await login(srv, codeNow());
      assert.equal(res.status, 503);
      assert.equal(res.headers.get('set-cookie'), null, 'sem sessão');
    } finally { await srv.stop(); rmSync(workDir, { recursive: true, force: true }); }
  });

  test('códigos errados contam no limite de tentativas', async () => {
    const workDir = workDirWithLastStep(stepNow() - 5);
    const srv = await startServer({ env, workDir });
    try {
      let last;
      for (let i = 0; i < 6; i++) last = await login(srv, 'abcdef');
      assert.equal(last.status, 429);
    } finally { await srv.stop(); rmSync(workDir, { recursive: true, force: true }); }
  });
});

describe('configuração do segredo', () => {
  test('produção não sobe com segredo TOTP inválido (não desliga a segunda etapa em silêncio)', async () => {
    await assert.rejects(
      () => startServer({ env: { NODE_ENV: 'production', ...OWNER_ENV, CRM_OWNER_TOTP_SECRET: 'curto' } }),
      /CRM_OWNER_TOTP_SECRET em formato inválido/
    );
  });

  test('produção não sobe sem o segredo TOTP (obrigatório em produção, decisão do Pedro)', async () => {
    const { CRM_OWNER_TOTP_SECRET: _omitido, ...semTotp } = OWNER_ENV;
    await assert.rejects(() => startServer({ env: { NODE_ENV: 'production', ...semTotp } }), /CRM_OWNER_TOTP_SECRET ausente: a verificação em duas etapas é obrigatória em produção/);
  });

  test('fora de produção, sem segredo, o login segue só com senha e a tela não pede código', async () => {
    const { CRM_OWNER_TOTP_SECRET: _omitido, ...semTotp } = OWNER_ENV;
    const srv = await startServer({ env: { NODE_ENV: 'development', ...semTotp } });
    try {
      assert.deepEqual(await json(await fetch(srv.base + '/api/auth/options')), { totp: false });
      const ok = await post(srv.base, '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password });
      assert.equal(ok.status, 200);
    } finally { await srv.stop(); }
  });

});
