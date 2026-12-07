// O .env.example é o inventário das variáveis que o servidor lê. Estes testes impedem que
// uma variável nova entre no código sem aparecer ali, e que um valor real seja commitado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|mjs)$/.test(name) ? [full] : [];
  });
}

function variablesReadByCode() {
  const files = [
    path.join(ROOT, 'server.ts'),
    path.join(ROOT, 'vite.config.ts'),
    ...sourceFiles(path.join(ROOT, 'src')),
    ...sourceFiles(path.join(ROOT, 'scripts'))
  ];
  const found = new Set();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) found.add(match[1]);
    for (const match of text.matchAll(/read\(env, '([A-Z][A-Z0-9_]*)'\)/g)) found.add(match[1]);
  }
  return found;
}

function exampleEntries() {
  const entries = new Map();
  for (const line of readFileSync(path.join(ROOT, '.env.example'), 'utf8').split('\n')) {
    const match = line.match(/^#?\s*([A-Z][A-Z0-9_]*)=(.*)$/);
    if (match) entries.set(match[1], match[2].trim());
  }
  return entries;
}

test('toda variável lida pelo código está documentada no .env.example', () => {
  const documented = exampleEntries();
  const missing = [...variablesReadByCode()].filter((name) => !documented.has(name)).sort();
  assert.deepEqual(missing, [], 'Adicione ao .env.example: ' + missing.join(', '));
});

test('o .env.example não contém valores de segredos', () => {
  const entries = exampleEntries();
  for (const name of ['FIREBASE_SERVICE_ACCOUNT_JSON', 'CRM_ADMIN_PASSWORD', 'CRM_POWER_AUTOMATE_URL', 'M365_CLIENT_SECRET']) {
    assert.equal(entries.get(name), '', `${name} deve ficar vazio no .env.example`);
  }
  const text = readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.doesNotMatch(text, /https:\/\/[^\s]*(logic\.azure|powerplatform|sig=)/i, 'URL de fluxo não pode ir para o repositório');
  assert.doesNotMatch(text, /"private_key"/, 'chave de conta de serviço não pode ir para o repositório');
});

test('o .gitignore ignora .env com valores, mas versiona o .env.example', () => {
  const lines = readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('.env'));
  assert.ok(lines.includes('.env.*'));
  assert.ok(lines.includes('!.env.example'));
});
