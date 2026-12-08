// Achado S13: versões vulneráveis de `ws` (GHSA-37g9-w4hg-h9qr, até 8.22.2) chegavam por
// socket.io-client → engine.io-client, que fixa `~8.21`. O package.json força uma versão
// corrigida em todo o projeto ("overrides"); este teste impede que o lockfile volte a ter
// uma cópia vulnerável. Não usa rede.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_WS = [8, 22, 3];

const atLeast = (version, min) => {
  const parts = version.split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if (parts[i] !== min[i]) return parts[i] > min[i];
  return true;
};

test('nenhuma cópia de ws no package-lock é anterior a 8.22.3', () => {
  const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const copies = Object.entries(lock.packages).filter(([name]) => name === 'node_modules/ws' || name.endsWith('/node_modules/ws'));
  assert.ok(copies.length > 0, 'ws deveria estar no lockfile');
  for (const [name, info] of copies) assert.ok(atLeast(info.version, MIN_WS), `${name} está em ${info.version}`);
});

test('o package.json mantém a versão corrigida de ws forçada para todo o projeto', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.overrides?.ws ?? '', /^\^?8\.(2[3-9]|[3-9]\d)\./);
});
