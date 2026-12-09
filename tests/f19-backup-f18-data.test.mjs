// F1.9 — garante que os dados introduzidos na F1.8 também entram no backup/restauração.
// Dados inteiramente sintéticos: nenhuma credencial real ou dado de cliente.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackup, verifyBackup, restoreBackup } from '../src/ops/data-backup.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f19-backup-'));
const write = (root, relative, content) => {
  const file = path.join(root, ...relative.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o600 });
};

test('F1.9: backup e restauração preservam contas, settings e auditoria da F1.8', () => {
  const root = temp();
  try {
    const data = path.join(root, 'data');
    const backup = path.join(root, 'backup');
    const restored = path.join(root, 'restored');
    const fixtures = new Map([
      ['users.json', JSON.stringify({ version: 1, users: [{ id: 'u_0123456789abcdef', email: 'atendente@example.invalid', name: 'Atendente Teste', permissions: ['queue.view'], active: true, passwordHash: 'scrypt$fixture', mustChangePassword: true, tempPasswordExpiresAt: '2026-12-10T00:00:00.000Z', credentialVersion: 1, createdAt: '2026-12-09T00:00:00.000Z', updatedAt: '2026-12-09T00:00:00.000Z' }] })],
      ['settings.json', JSON.stringify({ version: 1, settings: { timezone: 'America/Fortaleza' }, updatedAt: '2026-12-09T00:00:00.000Z', updatedBy: 'owner' })],
      ['audit/audit-2026-12.log', JSON.stringify({ id: 'audit-fixture', at: '2026-12-09T00:00:00.000Z', actor: { id: 'owner', kind: 'admin' }, action: 'accounts.create', target: { type: 'account', id: 'u_0123456789abcdef' }, phase: 'outcome', result: 'ok', requestId: 'request-fixture' }) + '\n'],
      ['owner-totp.json', JSON.stringify({ lastStep: 123456 })],
      ['contacts.json', '[]'],
      ['conversation-assignments.json', '{}'],
      ['media-index.json', '[]'],
      ['planilhas-espelho.json', '{}']
    ]);
    for (const [relative, content] of fixtures) write(data, relative, content);
    write(data, '.baileys_auth/creds.json', '{"must":"not be copied"}');

    const manifest = createBackup({ dataDir: data, target: backup, authDir: path.join(data, '.baileys_auth') });
    const backedUp = new Set(manifest.files.map(file => file.path));
    for (const relative of fixtures.keys()) assert.ok(backedUp.has(relative), relative);
    assert.equal(backedUp.has('.baileys_auth/creds.json'), false);
    assert.deepEqual(verifyBackup(backup).problems, []);

    restoreBackup({ backupDir: backup, dataDir: restored });
    for (const [relative, content] of fixtures) {
      assert.equal(fs.readFileSync(path.join(restored, ...relative.split('/')), 'utf8'), content, relative);
    }
    assert.equal(fs.existsSync(path.join(restored, '.baileys_auth')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
