import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { parseHomologEnv, buildHomologEnv, checkHomologEnv } from '../scripts/homolog-config.mjs';

const repoRoot = path.resolve('/repo');
const example = parseHomologEnv(fs.readFileSync(new URL('../.env.homolog.example', import.meta.url), 'utf8'));
const valid = { ...example, CRM_OWNER_PASSWORD_HASH: 'scrypt:16384:8:1:sal:hash', CRM_OWNER_TOTP_SECRET: 'ABCDEFGHIJKLMNOP' };
const check = vars => checkHomologEnv(vars, { repoRoot });

test('o modelo .env.homolog.example preenchido com login passa sem erros', () => {
  assert.deepEqual(check(valid).errors, []);
});

test('o modelo vazio aponta o que falta preencher', () => {
  const { errors } = check(example);
  assert.ok(errors.some(e => e.includes('CRM_OWNER_PASSWORD_HASH')));
  assert.ok(errors.some(e => e.includes('CRM_OWNER_TOTP_SECRET')));
});

test('recusa o bypass de login', () => {
  assert.ok(check({ ...valid, CRM_DEV_AUTH_BYPASS: 'true' }).errors.some(e => e.includes('CRM_DEV_AUTH_BYPASS')));
});

test('recusa as pastas padrão da produção e pastas vazias', () => {
  assert.ok(check({ ...valid, CRM_DATA_DIR: path.join(repoRoot, 'data') }).errors.some(e => e.includes('CRM_DATA_DIR')));
  assert.ok(check({ ...valid, CRM_DATA_DIR: path.join(repoRoot, 'data', 'homolog') }).errors.some(e => e.includes('CRM_DATA_DIR')));
  assert.ok(check({ ...valid, CRM_DATA_DIR: repoRoot }).errors.some(e => e.includes('CRM_DATA_DIR')));
  assert.ok(check({ ...valid, CRM_MEDIA_DIR: path.join(repoRoot, 'data', 'media', 'homolog') }).errors.some(e => e.includes('CRM_MEDIA_DIR')));
  assert.ok(check({ ...valid, WHATSAPP_AUTH_DIR: path.join(repoRoot, '.baileys_auth', 'test') }).errors.some(e => e.includes('WHATSAPP_AUTH_DIR')));
  assert.ok(check({ ...valid, CRM_MEDIA_DIR: '' }).errors.some(e => e.includes('CRM_MEDIA_DIR')));
  assert.ok(check({ ...valid, WHATSAPP_AUTH_DIR: valid.CRM_DATA_DIR }).errors.some(e => e.includes('pastas isoladas')));
  assert.ok(check({ ...valid, CRM_MEDIA_DIR: valid.CRM_DATA_DIR }).errors.some(e => e.includes('pastas isoladas')));
});

test('recusa cópia para planilhas e Gemini', () => {
  assert.ok(check({ ...valid, CRM_STORAGE_BACKEND: 'planilhas' }).errors.length > 0);
  assert.ok(check({ ...valid, CRM_POWER_AUTOMATE_URL: 'https://exemplo' }).errors.length > 0);
  assert.ok(check({ ...valid, CRM_AI_GEMINI_ENABLED: 'true' }).errors.length > 0);
});

test('WhatsApp de teste liberado exige o Copiloto demo desligado e avisa sobre o número', () => {
  const ligado = { ...valid, CRM_HOMOLOGATION_MODE: 'false' };
  assert.ok(check(ligado).errors.some(e => e.includes('CRM_AI_DEMO_MODE=false')));
  const ok = check({ ...ligado, CRM_AI_ENABLED: 'false', CRM_AI_DEMO_MODE: 'false' });
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.warnings.some(w => w.includes('número de teste')));
});

test('o ambiente do servidor descarta variáveis do CRM herdadas e o token do túnel', () => {
  const env = buildHomologEnv(
    { PATH: '/bin', CRM_POWER_AUTOMATE_URL: 'https://producao', CRM_OWNER_PASSWORD_HASH: 'producao', NODE_ENV: 'development' },
    { ...valid, CLOUDFLARE_TUNNEL_TOKEN: 'segredo' }
  );
  assert.equal(env.PATH, '/bin');
  assert.equal(env.CRM_POWER_AUTOMATE_URL, '');
  assert.equal(env.CRM_OWNER_PASSWORD_HASH, valid.CRM_OWNER_PASSWORD_HASH);
  assert.equal(env.NODE_ENV, undefined);
  assert.equal('CLOUDFLARE_TUNNEL_TOKEN' in env, false);
});
