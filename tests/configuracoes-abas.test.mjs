import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SETTINGS_TABS, nextSettingsTab, resolveSettingsTab, visibleSettingsTabs } from '../src/ui/settings-tabs.ts';

describe('Configurações em grupos', () => {
  test('grupos na ordem combinada, sem abas vazias', () => {
    assert.deepEqual(SETTINGS_TABS.map(t => t.label), ['WhatsApp', 'Empresas', 'Equipe e acessos', 'Atendimento', 'Tempos e alertas', 'Copiloto', 'Auditoria']);
  });

  test('quem não é administrador geral só vê a conexão do WhatsApp', () => {
    assert.deepEqual(visibleSettingsTabs(false).map(t => t.id), ['whatsapp']);
    assert.equal(visibleSettingsTabs(true).length, SETTINGS_TABS.length);
    assert.equal(resolveSettingsTab('audit', false), 'whatsapp', 'aba lembrada de admin não abre para atendente');
    assert.equal(resolveSettingsTab('audit', true), 'audit');
    assert.equal(resolveSettingsTab('nao-existe', true), 'whatsapp');
    assert.equal(resolveSettingsTab(null, true), 'whatsapp');
  });

  test('setas, Home e End andam entre as abas', () => {
    assert.equal(nextSettingsTab('whatsapp', 'ArrowDown', true), 'companies');
    assert.equal(nextSettingsTab('whatsapp', 'ArrowUp', true), 'audit');
    assert.equal(nextSettingsTab('audit', 'ArrowDown', true), 'whatsapp');
    assert.equal(nextSettingsTab('times', 'Home', true), 'whatsapp');
    assert.equal(nextSettingsTab('times', 'End', true), 'audit');
    assert.equal(nextSettingsTab('times', 'a', true), null);
  });

  test('espera pelo cliente fica junto dos alertas de tempo; tudo sai do App.tsx', () => {
    const page = fs.readFileSync('src/ui/SettingsPage.tsx', 'utf8');
    assert.match(page, /<SlaSettings\/>\s*<CustomerWaitSettings/);
    assert.ok(page.includes('role="tablist"') && page.includes('aria-selected={selected}'));
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    // Com o PR 167, Configurações também exige isAdmin na condição do módulo.
    assert.match(app, /activeModule === 'settings'( && isAdmin)? \? <SettingsPage isAdmin=\{isAdmin\}/);
    for (const name of ['<AccountsAdmin', '<SlaSettings', '<AuditViewer', '<WelcomeSettings', '<KnowledgeSettings', '<CustomerWaitSettings']) assert.ok(!app.includes(name), name);
  });
});
