// Adaptador de planilhas Excel + pasta no OneDrive, testado contra um dublê do Graph.
// Nenhuma chamada sai para a internet e nenhuma conta real é usada.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runRepositoryContract } from './helpers/repository-contract.mjs';
import { createFakeGraph } from './helpers/fake-graph.mjs';
import { createInMemoryRepositories } from '../src/persistence/in-memory.ts';
import { GraphClient } from '../src/storage/onedrive/graph-client.ts';
import { createOneDriveRepositories, safeFileName } from '../src/storage/onedrive/repositories.ts';
import { toCell } from '../src/storage/onedrive/excel-table.ts';

const ctx = { organizationId: 'org-a-teste', actor: { id: 'admin-a', role: 'admin' } };
const now = '2026-12-07T12:00:00.000Z';

function build(fakeOptions) {
  const fake = createFakeGraph(fakeOptions);
  const client = new GraphClient({ getAccessToken: async () => fake.token, fetch: fake.fetch, sleep: async () => {} });
  const repos = createOneDriveRepositories({ client, workbookPath: '/me/drive/items/wb-1', attachmentsFolderPath: '/me/drive/items/pasta-1' });
  return { fake, client, repos };
}

// O contrato completo vale para contatos, conversas, mensagens e anexos no OneDrive.
// As demais interfaces continuam na referência em memória neste teste.
runRepositoryContract('planilhas Excel + pasta OneDrive (dublê do Graph)', () => {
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
    assert.ok(fake.tables.get('Contatos')[0].every(cell => typeof cell !== 'object' || cell === null));
  });
});

describe('cliente Graph', () => {
  test('respeita 429 e tenta de novo', async () => {
    const { repos, fake } = build({ throttleFirst: 2 });
    assert.deepEqual((await repos.contacts.list(ctx)).items, []);
    assert.equal(fake.log.length, 3);
  });

  test('sem token, falha com StorageUnavailableError (não finge sucesso)', async () => {
    const fake = createFakeGraph();
    const client = new GraphClient({ getAccessToken: async () => { throw new Error('sem login'); }, fetch: fake.fetch });
    const repos = createOneDriveRepositories({ client, workbookPath: '/me/drive/items/wb-1', attachmentsFolderPath: '/me/drive/items/pasta-1' });
    await assert.rejects(repos.contacts.list(ctx), { name: 'StorageUnavailableError' });
    assert.equal(fake.log.length, 0);
  });

  test('erro do Graph não expõe o corpo da resposta', async () => {
    const fake = createFakeGraph();
    const client = new GraphClient({ getAccessToken: async () => 'token-errado', fetch: fake.fetch, sleep: async () => {} });
    await assert.rejects(client.json('GET', '/me/drive/items/x/workbook/tables/T/rows'), err => err.name === 'GraphError' && err.status === 401 && !/Bearer|token-errado/.test(err.message));
  });
});

describe('pasta de imagens e anexos', () => {
  test('arquivo grande sobe em partes pela sessão de upload, sem enviar o token para a URL pré-autorizada', async () => {
    const { repos, fake } = build();
    const big = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 251);
    await repos.attachments.put(ctx, { id: 'f-grande', kind: 'video', originalName: 'video.mp4', mimetype: 'video/mp4' }, big);
    const back = await repos.attachments.read(ctx, 'f-grande');
    assert.equal(back.byteLength, big.byteLength);
    assert.deepEqual(back.subarray(0, 1000), big.subarray(0, 1000));
    const uploadCalls = fake.log.filter(entry => entry.url.startsWith('https://upload.fake/'));
    assert.ok(uploadCalls.length >= 2);
    assert.ok(uploadCalls.every(entry => !entry.headers.Authorization));
  });

  test('arquivo fica na subpasta da organização, com nome seguro', async () => {
    const { repos, fake } = build();
    await repos.attachments.put(ctx, { id: 'f1', kind: 'image', originalName: '../../foto:1?.jpg', mimetype: 'image/jpeg' }, new Uint8Array([1, 2]));
    const [file] = [...fake.files.values()];
    assert.match(file.path, /\/pasta-1:\/org-a-teste\/f1-_\.\._foto_1_\.jpg$/);
    assert.equal(safeFileName(''), 'arquivo');
  });
});
