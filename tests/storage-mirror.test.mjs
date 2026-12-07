// Cópia do servidor para as planilhas, testada contra o dublê do fluxo (sem rede, sem conta).
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeFlow, FAKE_FLOW_URL } from './helpers/fake-flow.mjs';
import { PowerAutomateClient, FlowTableTransport, FlowFileTransport } from '../src/storage/onedrive/power-automate.ts';
import { createOneDriveRepositories } from '../src/storage/onedrive/repositories.ts';
import { SpreadsheetMirror } from '../src/storage/spreadsheet-mirror.ts';
import { readStorageConfig, describeStorageConfig, StorageConfigError } from '../src/storage/config.ts';
import { createStorageRuntime } from '../src/storage/bootstrap.ts';

const ORG = 'org-teste';

function repositoriesFor(fake, url = FAKE_FLOW_URL) {
  const client = new PowerAutomateClient({ url, fetch: fake.fetch, sleep: async () => {} });
  return createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) });
}

describe('configuração do armazenamento', () => {
  test('sem variável, fica no armazenamento atual', () => {
    assert.deepEqual(readStorageConfig({}), { backend: 'legacy' });
    assert.deepEqual(readStorageConfig({ CRM_STORAGE_BACKEND: 'legacy' }), { backend: 'legacy' });
  });

  test('planilhas exige URL https e organização, e recusa valor desconhecido', () => {
    assert.throws(() => readStorageConfig({ CRM_STORAGE_BACKEND: 'excel' }), StorageConfigError);
    assert.throws(() => readStorageConfig({ CRM_STORAGE_BACKEND: 'planilhas', CRM_ORGANIZATION_ID: 'senac-ce' }), /CRM_POWER_AUTOMATE_URL/);
    assert.throws(() => readStorageConfig({ CRM_STORAGE_BACKEND: 'planilhas', CRM_ORGANIZATION_ID: 'senac-ce', CRM_POWER_AUTOMATE_URL: 'http://x.invalid/a' }), /https/);
    assert.throws(() => readStorageConfig({ CRM_STORAGE_BACKEND: 'planilhas', CRM_POWER_AUTOMATE_URL: FAKE_FLOW_URL }), /CRM_ORGANIZATION_ID/);
    assert.throws(() => readStorageConfig({ CRM_STORAGE_BACKEND: 'planilhas', CRM_POWER_AUTOMATE_URL: FAKE_FLOW_URL, CRM_ORGANIZATION_ID: 'Senac CE' }), /CRM_ORGANIZATION_ID/);
    assert.throws(() => readStorageConfig({ CRM_STORAGE_BACKEND: 'planilhas', CRM_POWER_AUTOMATE_URL: FAKE_FLOW_URL, CRM_ORGANIZATION_ID: 'senac-ce', CRM_PLANILHAS_INTERVALO_SEGUNDOS: '1' }), /INTERVALO/);
  });

  test('configuração válida e descrição sem a URL do fluxo', () => {
    const config = readStorageConfig({ CRM_STORAGE_BACKEND: 'planilhas', CRM_POWER_AUTOMATE_URL: FAKE_FLOW_URL, CRM_ORGANIZATION_ID: 'senac-ce' });
    assert.equal(config.backend, 'planilhas');
    assert.equal(config.organizationId, 'senac-ce');
    assert.equal(config.syncIntervalMs, 15_000);
    const text = describeStorageConfig(config);
    assert.ok(!text.includes('sig='));
    assert.ok(!text.includes('fluxo.exemplo'));
    assert.match(text, /não verificada/);
  });

  test('no modo atual não existe espelho', () => {
    const runtime = createStorageRuntime({ backend: 'legacy' }, { dataDir: os.tmpdir(), snapshot: () => ({ contacts: [], conversations: [], attachments: [] }) });
    assert.equal(runtime.mirror, null);
  });
});

describe('espelho para planilhas', () => {
  let dir, stateFile, mediaFile, snapshot;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-espelho-'));
    stateFile = path.join(dir, 'planilhas-espelho.json');
    mediaFile = path.join(dir, 'foto.jpg');
    fs.writeFileSync(mediaFile, Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]));
    snapshot = {
      contacts: [{ id: '5585999990001', jid: '5585999990001@s.whatsapp.net', phone: '5585999990001', whatsappName: 'Contato Teste', crmName: '', updatedAt: '2026-12-07T12:00:00.000Z' }],
      conversations: [{
        id: '5585999990001@s.whatsapp.net', name: 'Contato Teste', phone: '5585999990001', lastMessage: 'olá',
        status: 'queue', assignedTo: null, assignedName: null, assignedAt: null,
        messages: [
          { id: 'MSG1', fromMe: false, text: '=HYPERLINK("x")', attachmentId: null },
          { id: 'MSG2', fromMe: true, text: 'segue foto', attachmentId: 'a1' }
        ]
      }],
      attachments: [{ id: 'a1', kind: 'image', originalName: 'foto.jpg', mimetype: 'image/jpeg', filePath: mediaFile }]
    };
  });

  const mirrorWith = (fake, extra = {}) => new SpreadsheetMirror({
    repositories: repositoriesFor(fake, extra.url), organizationId: ORG, stateFile,
    snapshot: () => snapshot, log: () => {}, ...extra
  });

  test('copia anexos, contatos, conversas e mensagens uma única vez', async () => {
    const fake = createFakeFlow();
    const mirror = mirrorWith(fake);
    assert.equal(await mirror.runOnce(), 5);
    assert.equal(fake.tables.get('Contatos').length, 1);
    assert.equal(fake.tables.get('Conversas').length, 1);
    assert.equal(fake.tables.get('Mensagens').length, 2);
    assert.equal(fake.tables.get('Anexos').length, 1);
    assert.equal(fake.files.size, 1);
    assert.equal(fake.tables.get('Contatos')[0].organizationId, ORG);
    // Texto que parece fórmula é guardado como texto.
    assert.ok(fake.tables.get('Mensagens').some(row => row.text === '=HYPERLINK("x")'));
    assert.deepEqual(mirror.status().pending, { contacts: 0, conversations: 0, messages: 0, attachments: 0 });
    assert.equal(mirror.status().lastError, null);

    assert.equal(await mirror.runOnce(), 0, 'nada mudou, nada é gravado');
  });

  test('alteração atualiza a mesma linha, sem duplicar', async () => {
    const fake = createFakeFlow();
    const mirror = mirrorWith(fake);
    await mirror.runOnce();
    snapshot.contacts[0] = { ...snapshot.contacts[0], crmName: 'Nome no CRM' };
    snapshot.conversations[0] = { ...snapshot.conversations[0], status: 'in_progress', assignedTo: 'u1', assignedName: 'Atendente' };
    assert.equal(await mirror.runOnce(), 2);
    assert.equal(fake.tables.get('Contatos').length, 1);
    assert.equal(fake.tables.get('Contatos')[0].crmName, 'Nome no CRM');
    assert.equal(fake.tables.get('Conversas')[0].status, 'in_progress');
  });

  test('depois de reiniciar o servidor não grava de novo o que já foi copiado', async () => {
    const fake = createFakeFlow();
    await mirrorWith(fake).runOnce();
    const callsBefore = fake.calls.length;
    const restarted = mirrorWith(fake);
    assert.equal(await restarted.runOnce(), 0);
    assert.equal(fake.calls.length, callsBefore, 'nenhuma chamada ao fluxo');
    assert.equal(fake.files.size, 1);
  });

  test('linha alterada à mão na planilha é sobrescrita pelo servidor, sem duplicar', async () => {
    const fake = createFakeFlow();
    const mirror = mirrorWith(fake);
    await mirror.runOnce();
    fake.tables.get('Contatos')[0].version = 'editada-a-mao';
    snapshot.contacts[0] = { ...snapshot.contacts[0], crmName: 'Depois da edição' };
    assert.equal(await mirror.runOnce(), 1);
    assert.equal(fake.tables.get('Contatos').length, 1);
    assert.equal(fake.tables.get('Contatos')[0].crmName, 'Depois da edição');
  });

  test('fluxo fora do ar: nada é marcado como copiado e o erro não expõe a URL', async () => {
    const fake = createFakeFlow();
    const broken = mirrorWith(fake, { url: 'https://fluxo.exemplo.invalid/outro?sig=segredo-errado' });
    assert.equal(await broken.runOnce(), 0);
    const status = broken.status();
    assert.equal(status.consecutiveFailures, 1);
    assert.ok(status.lastError);
    assert.ok(!status.lastError.includes('sig='));
    assert.ok(!status.lastError.includes('segredo'));
    assert.equal(status.pending.attachments, 1);
    assert.equal(status.pending.messages, 2);

    // Quando o fluxo volta, tudo que estava pendente é copiado.
    const recovered = mirrorWith(fake);
    assert.equal(await recovered.runOnce(), 5);
    assert.equal(recovered.status().consecutiveFailures, 0);
  });

  test('anexo sumido do disco fica pendente com erro claro, sem travar os demais ciclos', async () => {
    const fake = createFakeFlow();
    fs.rmSync(mediaFile);
    const mirror = mirrorWith(fake);
    assert.equal(await mirror.runOnce(), 0);
    assert.match(mirror.status().lastError, /Arquivo de anexo não encontrado/);
  });

  test('respeita o limite de gravações por ciclo', async () => {
    const fake = createFakeFlow();
    const mirror = mirrorWith(fake, { batchSize: 2 });
    assert.equal(await mirror.runOnce(), 2);
    assert.equal(await mirror.runOnce(), 2);
    assert.equal(await mirror.runOnce(), 1);
    assert.equal(await mirror.runOnce(), 0);
  });
});
