// F1.9 — garante que os dados introduzidos na F1.8 também entram no backup/restauração.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackup, verifyBackup, restoreBackup } from '../src/ops/data-backup.ts';
import { hashOwnerPassword } from '../src/owner-credentials.ts';
import { UsersStore } from '../src/accounts/users-store.ts';
import { SettingsStore } from '../src/crm/routes/settings.ts';
import { DEFAULT_SLA_SETTINGS } from '../src/domain/sla-settings.ts';
import { AuditLog } from '../src/ops/audit-log.ts';
import { DealsStore } from '../src/crm/routes/deals.ts';
import { ActivitiesStore } from '../src/crm/routes/activities.ts';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f19-backup-'));
const write = (root, relative, content) => {
  const file = path.join(root, ...relative.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o600 });
};

test('F1.9: backup e restauração preservam dados F1.8 que os stores conseguem reabrir', () => {
  const root = temp();
  try {
    const data = path.join(root, 'data');
    const backup = path.join(root, 'backup');
    const restored = path.join(root, 'restored');
    const user = {
      id: 'u_0123456789abcdef',
      email: 'atendente@example.invalid',
      name: 'Atendente Teste',
      permissions: ['queue.view'],
      active: true,
      passwordHash: hashOwnerPassword('SenhaForte-de-Teste-123'),
      mustChangePassword: false,
      tempPasswordExpiresAt: null,
      credentialVersion: 1,
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z'
    };
    write(data, 'users.json', JSON.stringify({ version: 1, users: [user] }));
    write(data, 'settings.json', JSON.stringify({
      version: 1,
      settings: DEFAULT_SLA_SETTINGS,
      updatedAt: '2026-12-09T00:00:00.000Z',
      updatedBy: 'owner'
    }));
    const companyBSettings = {
      ...DEFAULT_SLA_SETTINGS,
      thresholds: { ...DEFAULT_SLA_SETTINGS.thresholds, tme: { attention: 8, breach: 24 } }
    };
    write(data, 'empresas/c-0123456789/settings.json', JSON.stringify({
      version: 1,
      settings: companyBSettings,
      updatedAt: '2026-12-09T01:00:00.000Z',
      updatedBy: 'owner'
    }));
    write(data, 'owner-totp.json', JSON.stringify({ lastStep: 123456 }));
    write(data, 'contacts.json', '[]');
    write(data, 'conversation-assignments.json', '{}');
    write(data, 'media-index.json', '[]');
    write(data, 'planilhas-espelho.json', '{}');
    const deal = {
      id: 'd_0123456789ab',
      name: 'Lead de teste',
      phone: '5585999999999',
      email: null,
      course: 'Técnico em Administração',
      origin: 'whatsapp',
      campaign: null,
      objective: null,
      availability: null,
      admissionType: null,
      nextStep: 'Retornar contato',
      nextStepAt: null,
      conversationId: null,
      stage: 'interesse_qualificado',
      ownerId: user.id,
      version: 1,
      createdAt: '2026-12-09T00:00:00.000Z',
      createdBy: user.id,
      updatedAt: '2026-12-09T00:00:00.000Z',
      stageHistory: [{ stage: 'interesse_qualificado', at: '2026-12-09T00:00:00.000Z', by: user.id }]
    };
    const activity = {
      id: 'a_0123456789ab',
      title: 'Retornar contato',
      body: 'Confirmar interesse no curso.',
      dueAt: '2026-12-10T12:00:00.000Z',
      clientKey: '5585999999999',
      dealId: deal.id,
      assigneeId: user.id,
      kind: 'task',
      cadenceStep: null,
      doneAt: null,
      doneBy: null,
      version: 1,
      createdAt: '2026-12-09T00:00:00.000Z',
      createdBy: user.id,
      updatedAt: '2026-12-09T00:00:00.000Z'
    };
    write(data, 'deals.json', JSON.stringify({ version: 1, deals: [deal] }));
    write(data, 'activities.json', JSON.stringify({ version: 1, activities: [activity] }));
    write(data, 'media/anexo-sintetico.txt', 'anexo de teste');
    write(data, '.baileys_auth/creds.json', '{"must":"not be copied"}');

    const auditBefore = new AuditLog(path.join(data, 'audit'), {
      now: () => new Date('2026-12-09T00:00:00.000Z')
    });
    const requestId = auditBefore.intent({
      actor: { id: 'owner', kind: 'admin' },
      action: 'accounts.create',
      target: { type: 'account', id: user.id }
    });
    auditBefore.outcome(requestId, {
      actor: { id: 'owner', kind: 'admin' },
      action: 'accounts.create',
      target: { type: 'account', id: user.id },
      result: 'ok'
    });

    const manifest = createBackup({ dataDir: data, target: backup, authDir: path.join(data, '.baileys_auth') });
    const backedUp = new Set(manifest.files.map(file => file.path));
    for (const relative of [
      'users.json', 'settings.json', 'empresas/c-0123456789/settings.json', 'audit/audit-2026-12.log',
      'owner-totp.json', 'contacts.json', 'conversation-assignments.json',
      'media-index.json', 'planilhas-espelho.json', 'deals.json', 'activities.json', 'media/anexo-sintetico.txt'
    ]) assert.ok(backedUp.has(relative), relative);
    assert.equal(backedUp.has('.baileys_auth/creds.json'), false);
    assert.deepEqual(verifyBackup(backup).problems, []);

    restoreBackup({ backupDir: backup, dataDir: restored });

    // Não basta copiar os bytes: os stores reais da aplicação precisam reabrir os dados.
    const usersAfter = new UsersStore(path.join(restored, 'users.json'), { ownerEmail: 'owner@example.invalid' });
    assert.equal(usersAfter.get(user.id)?.email, user.email);
    assert.deepEqual(usersAfter.get(user.id)?.permissions, ['queue.view']);

    const dealsAfter = new DealsStore(path.join(restored, 'deals.json'));
    assert.equal(dealsAfter.get(deal.id)?.name, deal.name);
    assert.equal(dealsAfter.get(deal.id)?.stage, deal.stage);

    const activitiesAfter = new ActivitiesStore(path.join(restored, 'activities.json'));
    assert.equal(activitiesAfter.get(activity.id)?.title, activity.title);
    assert.equal(activitiesAfter.get(activity.id)?.assigneeId, user.id);

    const settingsAfter = new SettingsStore(path.join(restored, 'settings.json'));
    assert.deepEqual(settingsAfter.get().settings, DEFAULT_SLA_SETTINGS);
    assert.deepEqual(settingsAfter.get('c-0123456789').settings, companyBSettings);

    const auditAfter = new AuditLog(path.join(restored, 'audit'));
    const auditQuery = auditAfter.query({ month: '2026-12', action: 'accounts.create' });
    // A auditoria registra intenção e resultado como dois eventos correlacionados.
    assert.equal(auditQuery.total, 2);
    assert.deepEqual(auditQuery.events.map(event => event.phase), ['outcome', 'intent']);
    assert.equal(auditQuery.events[0].result, 'ok');
    assert.equal(auditQuery.events[1].result, 'pending');

    // Confere também os demais arquivos restaurados, não apenas sua presença no manifest.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(restored, 'owner-totp.json'), 'utf8')), { lastStep: 123456 });
    assert.equal(fs.readFileSync(path.join(restored, 'contacts.json'), 'utf8'), '[]');
    assert.equal(fs.readFileSync(path.join(restored, 'conversation-assignments.json'), 'utf8'), '{}');
    assert.equal(fs.readFileSync(path.join(restored, 'media-index.json'), 'utf8'), '[]');
    assert.equal(fs.readFileSync(path.join(restored, 'planilhas-espelho.json'), 'utf8'), '{}');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(restored, 'deals.json'), 'utf8')), { version: 1, deals: [deal] });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(restored, 'activities.json'), 'utf8')), { version: 1, activities: [activity] });
    assert.equal(fs.readFileSync(path.join(restored, 'media/anexo-sintetico.txt'), 'utf8'), 'anexo de teste');
    assert.equal(fs.existsSync(path.join(restored, '.baileys_auth')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
