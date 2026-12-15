import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, writeFileSync, statSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { restrictTree } from '../src/whatsapp/hardening.ts';

const mode = file => statSync(file).mode & 0o777;

test('restrictTree tolera EPERM somente na raiz do volume e protege o conteúdo', { skip: process.platform === 'win32' }, () => {
  const work = mkdtempSync(path.join(tmpdir(), 'crm-mounted-disk-'));
  const root = path.join(work, 'volume');
  const nested = path.join(root, 'media');
  mkdirSync(nested, { recursive: true });
  chmodSync(root, 0o755);
  chmodSync(nested, 0o755);
  writeFileSync(path.join(nested, 'anexo.bin'), 'x', { mode: 0o644 });

  const originalChmod = fs.chmodSync;
  try {
    fs.chmodSync = (target, modeValue) => {
      if (path.resolve(String(target)) === path.resolve(root)) {
        const error = new Error('Operation not permitted');
        error.code = 'EPERM';
        throw error;
      }
      return originalChmod(target, modeValue);
    };

    assert.doesNotThrow(() => restrictTree(root));
    assert.equal(mode(root), 0o755, 'a raiz montada permanece sob controle do host');
    assert.equal(mode(nested), 0o700, 'subpastas continuam protegidas');
    assert.equal(mode(path.join(nested, 'anexo.bin')), 0o600, 'arquivos continuam protegidos');
  } finally {
    fs.chmodSync = originalChmod;
    rmSync(work, { recursive: true, force: true });
  }
});
