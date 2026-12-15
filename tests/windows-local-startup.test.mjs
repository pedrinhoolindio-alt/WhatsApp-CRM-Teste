import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { restrictTree } from '../src/whatsapp/hardening.ts';

test('restrictTree no Windows não tenta aplicar chmod POSIX', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-win-permissions-'));
  try {
    const nested = path.join(root, 'nested');
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, 'data.txt'), 'private');
    fs.chmodSync(root, 0o755);
    fs.chmodSync(nested, 0o755);
    fs.chmodSync(path.join(nested, 'data.txt'), 0o644);

    assert.doesNotThrow(() => restrictTree(root, 'win32'));
    assert.equal(fs.statSync(root).isDirectory(), true);
    assert.equal(fs.readFileSync(path.join(nested, 'data.txt'), 'utf8'), 'private');
    assert.equal(fs.statSync(nested).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(nested, 'data.txt')).mode & 0o777, 0o644);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('restrictTree no Windows não segue link simbólico dentro da árvore', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-win-links-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-win-outside-'));
  try {
    const secret = path.join(outside, 'secret.txt');
    fs.writeFileSync(secret, 'outside');
    fs.symlinkSync(outside, path.join(root, 'external'), 'junction');
    assert.doesNotThrow(() => restrictTree(root, 'win32'));
    assert.equal(fs.readFileSync(secret, 'utf8'), 'outside');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
