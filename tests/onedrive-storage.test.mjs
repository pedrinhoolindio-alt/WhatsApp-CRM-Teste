// Adaptador de planilhas Excel + pasta no OneDrive, pela ponte do Power Automate,
// testado contra um dublê do fluxo. Nenhuma chamada sai para a internet e nenhuma conta
// real é usada.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runRepositoryContract } from './helpers/repository-contract.mjs';
import { createFakeFlow, FAKE_FLOW_URL } from './helpers/fake-flow.mjs';
import { createInMemoryRepositories } from '../src/persistence/in-memory.ts';
import { PowerAutomateClient, FlowTableTransport, FlowFileTransport } from '../src/storage/onedrive/power-automate.ts';
import { createOneDriveRepositories, safeFileName, TABLE_COLUMNS } from '../src/storage/onedrive/repositories.ts';
import { toCell } from '../src/storage/onedrive/excel-table.ts';

const ctx = { organizationId: 'org-a-teste', actor: { id: 'admin-a', role: 'admin' } };
const now = '2026-12-07T12:00:00.000Z';

function build(fakeOptions, url = FAKE_FLOW_URL) {
  const fake = createFakeFlow(fakeOptions);
  const client = new PowerAutomateClient({ url, fetch: fake.fetch, sleep: async () => {} });
  const repos = createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) });
  return { fake, client, repos };
}

// O contrato completo vale para contatos, conversas, mensagens e anexos nas planilhas.
// As demais interfaces continuam na referência em memória neste teste.
runRepositoryContract('planilhas Excel + pasta OneDrive via Power Automate (dublê do fluxo)', () => {
  const { repos } = build();
  return { ...createInMemoryRepositories(), ...repos };
});

describe('células do Excel', () => {
  test('texto que viraria fórmula, número ou perderia o apóstrofo recebe prefixo de texto', () => {
    assert.equal(toCell('=HYPERLINK("http://x")'), `'=HYPERLINK("http://x")`);
    assert.equal(toCell('+5585'), "'+5585");
    assert.equal(toCell('-1'), "'-1");
    assert.equal(toCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(toCell('5585999990000'), "'5585999990000");
    assert.equal(toCell("'oi"), "''oi");
    assert.equal(toCell('Maria'), 'Maria');
    assert.equal(toCell(null), '');
    assert.equal(toCell(true), true);
  });

  test('nome malicioso é gravado como texto e lido igual, nunca como fórmula', async () => {
    const { repos, fake } = build();
    await repos.contacts.save(ctx, { id: 'c1', phone: '5585999990000', jid: null, whatsappName: '=IMPORTXML("http://x")', crmName: "'aspas", consent: { granted: false, at: null, source: null }, updatedAt: now });
    const saved = await repos.contacts.get(ctx, 'c1');
    assert.equal(saved.whatsappName, '=IMPORTXML("http://x")');
    assert.equal(saved.crmName, "'aspas");
    assert.equal(saved.phone, '5585999990000');
    const [row] = fake.tables.get('Contatos');
    assert.ok(Object.values(row).every(cell => typeof cell !== 'object' || cell === null));
    assert.equal(row.rowKey, 'org-a-teste|c1');
  });

  test('toda tabela começa com rowKey, organizationId e id', () => {
    for (const columns of Object.values(TABLE_COLUMNS)) assert.deepEqual(columns.slice(0, 3), ['rowKey', 'organizationId', 'id']);
  });
});

describe('ponte com o Power Automate', () => {
  test('respeita 429 e tenta de novo', async () => {
    const { repos, fake } = build({ throttleFirst: 2 });
    assert.deepEqual((await repos.contacts.list(ctx)).items, []);
    assert.equal(fake.calls.length, 3);
  });

  test('URL ausente ou sem https é recusada antes de qualquer chamada', () => {
    assert.throws(() => new PowerAutomateClient({ url: '' }), { name: 'StorageUnavailableError' });
    assert.throws(() => new PowerAutomateClient({ url: 'http://fluxo.exemplo.invalid/x?sig=y' }), { name: 'StorageUnavailableError' });
  });

  test('erro do fluxo não expõe a URL assinada', async () => {
    const { repos } = build({}, 'https://fluxo.exemplo.invalid/outro?sig=segredo-que-nao-pode-vazar');
    await assert.rejects(repos.contacts.list(ctx), err => err.name === 'FlowError' && err.status === 401 && !err.message.includes('segredo'));
  });

  test('fluxo fora do ar vira StorageUnavailableError (não finge sucesso)', async () => {
    const client = new PowerAutomateClient({ url: FAKE_FLOW_URL, fetch: async () => { throw new Error('rede'); }, sleep: async () => {} });
    const repos = createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) });
    await assert.rejects(repos.contacts.list(ctx), { name: 'StorageUnavailableError' });
  });
});

describe('pasta de imagens e anexos', () => {
  test('imagem vai para a pasta com nome seguro e prefixo da organização, e volta igual', async () => {
    const { repos, fake } = build();
    const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
    await repos.attachments.put(ctx, { id: 'f1', kind: 'image', originalName: '../../foto:1?.jpg', mimetype: 'image/jpeg' }, bytes);
    const [file] = [...fake.files.values()];
    assert.equal(file.name, 'org-a-teste--f1-_.._foto_1_.jpg');
    assert.deepEqual(await repos.attachments.read(ctx, 'f1'), bytes);
    assert.equal(safeFileName(''), 'arquivo');
  });

  test('arquivo alterado fora do CRM é detectado pelo hash', async () => {
    const { repos, fake } = build();
    await repos.attachments.put(ctx, { id: 'f1', kind: 'image', originalName: 'a.jpg', mimetype: 'image/jpeg' }, new Uint8Array([1, 2, 3]));
    [...fake.files.values()][0].data = Buffer.from([9, 9, 9]);
    await assert.rejects(repos.attachments.read(ctx, 'f1'), /corrompido/);
  });
});
