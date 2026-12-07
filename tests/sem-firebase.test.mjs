// Decisão de arquitetura (Issue #51): o CRM não usa Firebase nem Firestore.
// Estes testes impedem que a dependência volte sem uma nova decisão registrada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIREBASE_IMPORT = /from\s+['"](firebase-admin[^'"]*|@google-cloud\/firestore|firebase\/[^'"]*|firebase)['"]/;

function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test('nenhum arquivo do servidor, do frontend ou dos scripts importa Firebase', () => {
  const files = [path.join(ROOT, 'server.ts'), path.join(ROOT, 'vite.config.ts'), ...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'scripts'))]
    .filter(f => /\.(ts|tsx|mjs|js)$/.test(f));
  const importing = files.filter(f => FIREBASE_IMPORT.test(readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f));
  assert.deepEqual(importing, []);
});

test('package.json e lockfiles não trazem Firebase nem Firestore', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  assert.deepEqual(deps.filter(name => /firebase|firestore/i.test(name)), []);
  for (const lock of ['package-lock.json', 'bun.lock']) {
    assert.doesNotMatch(readFileSync(path.join(ROOT, lock), 'utf8'), /firebase|@google-cloud\/firestore/i, lock);
  }
});

test('arquivos de configuração do Firebase foram removidos', () => {
  for (const file of ['firebase-applet-config.json', 'firebase-blueprint.json', 'firestore.rules', 'src/campaigns/engine.ts']) {
    assert.equal(existsSync(path.join(ROOT, file)), false, file);
  }
});

test('o código não lê variáveis de ambiente do Firebase/Google Cloud', () => {
  const files = [path.join(ROOT, 'server.ts'), ...walk(path.join(ROOT, 'src'))];
  for (const file of files) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /process\.env\.(FIREBASE_|FIRESTORE_|GOOGLE_CLOUD_PROJECT|GCLOUD_PROJECT)/, file);
  }
});
