// Inventário vivo das dependências diretas de Firebase/Firestore.
// Se um arquivo novo passar a importar Firebase, este teste falha: o acoplamento deve
// ficar atrás das interfaces de src/persistence. Quando um adaptador for migrado, a
// lista esperada encolhe no mesmo PR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIREBASE_IMPORT = /from\s+['"](firebase-admin[^'"]*|@google-cloud\/firestore|firebase\/[^'"]*)['"]/;

function walk(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test('só os arquivos já conhecidos importam Firebase/Firestore', () => {
  const files = [path.join(ROOT, 'server.ts'), ...walk(path.join(ROOT, 'src'))].filter(f => /\.(ts|tsx)$/.test(f));
  const importing = files.filter(f => FIREBASE_IMPORT.test(readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f).split(path.sep).join('/')).sort();
  assert.deepEqual(importing, ['src/auth.ts', 'src/campaigns/engine.ts']);
});

test('domínio, interfaces e integração Microsoft 365 não dependem de Firebase', () => {
  for (const dir of ['src/domain', 'src/persistence', 'src/integrations']) {
    for (const file of walk(path.join(ROOT, dir))) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), FIREBASE_IMPORT, file);
    }
  }
});
