// Garante que a configuração do Codespaces continua segura: Node 22, sem valores de
// segredos no arquivo e sem ligar o bypass de login por conta própria.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = readFileSync(path.join(ROOT, '.devcontainer', 'devcontainer.json'), 'utf8');
// devcontainer.json aceita comentários de linha; nenhuma string do arquivo contém "//".
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));

test('devcontainer usa Node 22 e instala com npm ci', () => {
  assert.match(config.image, /javascript-node:.*22/);
  assert.match(config.postCreateCommand, /^npm ci\b/);
  assert.deepEqual(config.forwardPorts, [3000]);
});

test('devcontainer não fixa segredos nem liga o bypass', () => {
  const env = config.containerEnv ?? {};
  for (const name of ['CRM_DEV_AUTH_BYPASS', 'FIREBASE_SERVICE_ACCOUNT_JSON', 'CRM_POWER_AUTOMATE_URL', 'CRM_ADMIN_PASSWORD']) {
    assert.equal(env[name], undefined, `${name} não pode ter valor no devcontainer.json`);
  }
  for (const [name, spec] of Object.entries(config.secrets ?? {})) {
    assert.deepEqual(Object.keys(spec), ['description'], `${name}: segredos só têm descrição`);
  }
  assert.doesNotMatch(raw, /https:\/\/[^\s"]*(logic\.azure|powerplatform|sig=)/i);
  assert.doesNotMatch(raw, /"private_key"/);
});

test('devcontainer não torna a porta pública', () => {
  for (const attrs of Object.values(config.portsAttributes ?? {})) {
    assert.notEqual(attrs.visibility, 'public');
  }
});
