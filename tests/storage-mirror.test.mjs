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
import { startServer, json } from './helpers/server.mjs';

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

describe('espelho: queda, retomada e reconciliação (revisão do PR #48)', () => {
  let dir, stateFile, mediaFile, snapshot;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-espelho-rec-'));
    stateFile = path.join(dir, 'planilhas-espelho.json');
    mediaFile = path.join(dir, 'foto.jpg');
    fs.writeFileSync(mediaFile, Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01]));
    snapshot = {
      contacts: [{ id: '5585999990001', jid: '5585999990001@s.whatsapp.net', phone: '5585999990001', whatsappName: 'Contato Teste', crmName: '', updatedAt: '2026-12-07T12:00:00.000Z' }],
      conversations: [{
        id: '5585999990001@s.whatsapp.net', name: 'Contato Teste', phone: '5585999990001', lastMessage: 'olá',
        status: 'queue', assignedTo: null, assignedName: null, assignedAt: null,
        messages: [
          { id: 'MSG1', fromMe: false, text: 'oi', attachmentId: null },
          { id: 'MSG2', fromMe: true, text: 'segue foto', attachmentId: 'a1' },
          { id: 'MSG3', fromMe: false, text: 'obrigado', attachmentId: null }
        ]
      }],
      attachments: [{ id: 'a1', kind: 'image', originalName: 'foto.jpg', mimetype: 'image/jpeg', filePath: mediaFile }]
    };
  });

  const mirrorWith = (fake, extra = {}) => new SpreadsheetMirror({
    repositories: repositoriesFor(fake), organizationId: ORG, stateFile, snapshot: () => snapshot, log: () => {}, ...extra
  });
  // Mesmo "OneDrive" (tabelas e arquivos), com outro comportamento de falha: simula reiniciar o servidor.
  const sameStorage = (fake, options = {}) => {
    const next = createFakeFlow(options);
    for (const [name, rows] of fake.tables) next.tables.set(name, rows);
    for (const [id, file] of fake.files) next.files.set(id, file);
    return next;
  };
  const totals = fake => ({
    contatos: fake.tables.get('Contatos')?.length ?? 0, conversas: fake.tables.get('Conversas')?.length ?? 0,
    mensagens: fake.tables.get('Mensagens')?.length ?? 0, anexos: fake.tables.get('Anexos')?.length ?? 0, arquivos: fake.files.size
  });
  const COMPLETE = { contatos: 1, conversas: 1, mensagens: 3, anexos: 1, arquivos: 1 };

  test('1a. queda depois do upload e antes da linha Anexos: ao reiniciar, reaproveita o arquivo', async () => {
    const fake = createFakeFlow({ failWhen: body => body.action === 'add' && body.table === 'Anexos' });
    const first = mirrorWith(fake);
    assert.equal(await first.runOnce(), 0);
    assert.equal(fake.files.size, 1, 'o arquivo chegou ao OneDrive');
    assert.equal(fake.tables.get('Anexos')?.length ?? 0, 0, 'mas a linha não foi gravada');
    assert.equal(first.status().pending.attachments, 1);

    const restarted = sameStorage(fake);
    assert.equal(await mirrorWith(restarted).runOnce(), 6);
    assert.deepEqual(totals(restarted), COMPLETE, 'nenhum arquivo órfão duplicado');
    assert.equal(restarted.tables.get('Anexos')[0].driveItemId, [...restarted.files.keys()][0]);
    assert.equal(restarted.calls.filter(c => c.body.action === 'upload').length, 0, 'não enviou de novo');
  });

  test('1b. resposta do upload perdida (conexão caiu depois de gravar): não duplica o arquivo', async () => {
    let drops = 1;
    const fake = createFakeFlow({ dropReplyWhen: body => body.action === 'upload' && drops-- > 0 });
    const mirror = mirrorWith(fake);
    await mirror.runOnce();
    await mirror.runOnce();
    assert.deepEqual(totals(fake), COMPLETE);
  });

  test('1c. queda depois da linha Anexos e antes do registro local: não envia de novo', async () => {
    const fake = createFakeFlow();
    await mirrorWith(fake, { batchSize: 1 }).runOnce();
    fs.writeFileSync(stateFile, JSON.stringify({ contacts: {}, conversations: {}, messages: [], attachments: [] }));
    const restarted = sameStorage(fake);
    await mirrorWith(restarted).runOnce();
    assert.deepEqual(totals(restarted), COMPLETE);
    assert.equal(restarted.calls.filter(c => c.body.action === 'upload').length, 0);
  });

  test('2a. registro local apagado com a planilha já preenchida: reconcilia e não grava nada', async () => {
    const fake = createFakeFlow();
    await mirrorWith(fake).runOnce();
    fs.rmSync(stateFile);
    const restarted = sameStorage(fake);
    const mirror = mirrorWith(restarted);
    assert.equal(mirror.status().checkpoint, 'novo');
    assert.equal(await mirror.runOnce(), 0);
    assert.deepEqual(totals(restarted), COMPLETE);
    assert.equal(restarted.calls.filter(c => c.body.action !== 'list').length, 0, 'só leituras');
    const status = mirror.status();
    assert.ok(status.reconciledAt);
    assert.equal(status.lastError, null);
    assert.deepEqual(status.pending, { contacts: 0, conversations: 0, messages: 0, attachments: 0 });

    // Mudança local depois da reconciliação atualiza a linha existente, sem conflito.
    snapshot.contacts[0] = { ...snapshot.contacts[0], crmName: 'Depois' };
    assert.equal(await mirror.runOnce(), 1);
    assert.equal(restarted.tables.get('Contatos').length, 1);
    assert.equal(restarted.tables.get('Contatos')[0].crmName, 'Depois');
  });

  test('2b. registro local corrompido: guarda o arquivo ruim, reconcilia e não duplica', async () => {
    const fake = createFakeFlow();
    await mirrorWith(fake).runOnce();
    fs.writeFileSync(stateFile, '{"contacts": {"x": ');
    snapshot.conversations[0].messages.push({ id: 'MSG4', fromMe: true, text: 'nova', attachmentId: null });
    const restarted = sameStorage(fake);
    const mirror = mirrorWith(restarted);
    assert.equal(mirror.status().checkpoint, 'corrompido');
    const quarantined = fs.readdirSync(dir).filter(name => name.startsWith('planilhas-espelho.json.corrompido-'));
    assert.equal(quarantined.length, 1, 'arquivo corrompido preservado para análise');
    assert.equal(fs.readFileSync(path.join(dir, quarantined[0]), 'utf8'), '{"contacts": {"x": ');
    assert.equal(await mirror.runOnce(), 1, 'só a mensagem nova');
    assert.deepEqual(totals(restarted), { ...COMPLETE, mensagens: 4 });
  });

  test('2c. registro local com formato inválido também é tratado como corrompido', async () => {
    fs.writeFileSync(stateFile, JSON.stringify({ contacts: [], messages: 'x' }));
    const mirror = mirrorWith(createFakeFlow());
    assert.equal(mirror.status().checkpoint, 'corrompido');
  });

  test('3a. falha no meio do lote, reinício e retomada: sem duplicidade e pendências corretas', async () => {
    const fake = createFakeFlow({ failWhen: body => body.action === 'add' && body.table === 'Mensagens' && body.row.id === 'MSG2' });
    const first = mirrorWith(fake);
    assert.equal(await first.runOnce(), 4, 'anexo, contato, conversa e MSG1 gravados antes da falha');
    assert.deepEqual(first.status().pending, { contacts: 0, conversations: 0, messages: 2, attachments: 0 });
    assert.equal(first.status().consecutiveFailures, 1);

    const restarted = sameStorage(fake);
    const second = mirrorWith(restarted);
    assert.deepEqual(second.status().pending, { contacts: 0, conversations: 0, messages: 0, attachments: 0 }, 'antes do 1º ciclo ainda não contou');
    assert.equal(await second.runOnce(), 2);
    assert.deepEqual(totals(restarted), COMPLETE);
    assert.deepEqual(restarted.tables.get('Mensagens').map(r => r.id), ['MSG1', 'MSG2', 'MSG3']);
    assert.deepEqual(second.status().pending, { contacts: 0, conversations: 0, messages: 0, attachments: 0 });
  });

  test('3b. mensagem gravada mas resposta perdida, depois reinício: não duplica', async () => {
    const fake = createFakeFlow({ dropReplyWhen: body => body.action === 'add' && body.table === 'Mensagens' && body.row.id === 'MSG2' });
    await mirrorWith(fake).runOnce();
    const restarted = sameStorage(fake);
    await mirrorWith(restarted).runOnce();
    assert.deepEqual(totals(restarted), COMPLETE);
  });

  test('fluxo sem a ação find: anexos ficam pendentes com aviso, o resto é copiado', async () => {
    const fake = createFakeFlow({ supportsFind: false });
    const mirror = mirrorWith(fake);
    assert.equal(await mirror.runOnce(), 5);
    assert.equal(fake.files.size, 0, 'não envia sem poder conferir duplicidade');
    const status = mirror.status();
    assert.equal(status.pending.attachments, 1);
    assert.equal(status.consecutiveFailures, 0);
    assert.match(status.attention[0], /ação "find"/);
  });

  test('anexo em conflito (mesmo id, outro conteúdo) fica retido para conferência, sem sobrescrever', async () => {
    const fake = createFakeFlow();
    await mirrorWith(fake).runOnce();
    fs.writeFileSync(mediaFile, Buffer.from('outro conteúdo'));
    fs.rmSync(stateFile);
    const restarted = sameStorage(fake);
    const mirror = mirrorWith(restarted);
    await mirror.runOnce();
    assert.equal(restarted.files.size, 1);
    assert.equal(restarted.tables.get('Anexos').length, 1);
    // A reconciliação marca pela linha; o conflito aparece quando o anexo é enviado de novo
    // por outra instância do registro (aqui: put direto).
    const repos = repositoriesFor(restarted);
    await assert.rejects(
      repos.attachments.put({ organizationId: ORG, actor: { id: 't', role: 'admin' } }, { id: 'a1', kind: 'image', originalName: 'foto.jpg', mimetype: 'image/jpeg' }, fs.readFileSync(mediaFile)),
      { name: 'AttachmentConflictError' }
    );
  });

  test('anexo com conflito durante a cópia fica em "attention" e não trava o restante', async () => {
    const fake = createFakeFlow();
    // Arquivo com o mesmo nome e tamanho diferente já existe na pasta.
    fake.files.set('item-x', { name: `${ORG}--a1-foto.jpg`, data: Buffer.from('tamanho diferente') });
    const mirror = mirrorWith(fake);
    assert.equal(await mirror.runOnce(), 5);
    const status = mirror.status();
    assert.equal(status.pending.attachments, 1);
    assert.match(status.attention.join(' '), /Anexo a1/);
    assert.equal(fake.files.size, 1, 'nada foi sobrescrito');
    assert.equal(await mirror.runOnce(), 0, 'não tenta de novo até reiniciar');
  });

  test('só uma instância copia: a segunda recusa enquanto a primeira estiver viva', () => {
    const lockFile = path.join(dir, 'planilhas-espelho.lock');
    const a = mirrorWith(createFakeFlow(), { processId: 111, isProcessAlive: () => true });
    const b = mirrorWith(createFakeFlow(), { processId: 222, isProcessAlive: () => true });
    a.start();
    assert.equal(a.status().running, true);
    assert.ok(fs.existsSync(lockFile));
    b.start();
    assert.equal(b.status().running, false);
    assert.match(b.status().lastError, /Só uma instância/);
    a.stop();
    assert.ok(!fs.existsSync(lockFile), 'trava liberada ao parar');
    b.start();
    assert.equal(b.status().running, true);
    b.stop();
  });

  test('trava abandonada por processo que morreu é assumida', () => {
    fs.writeFileSync(path.join(dir, 'planilhas-espelho.lock'), JSON.stringify({ pid: 999999 }));
    const mirror = mirrorWith(createFakeFlow(), { processId: 333, isProcessAlive: () => false });
    mirror.start();
    assert.equal(mirror.status().running, true);
    mirror.stop();
  });
});

describe('GET /api/storage/status', () => {
  const call = (handler, user) => {
    const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    handler({}, res);
    return res;
  };
  const mirrorStub = { status: () => ({ backend: 'planilhas', running: true }) };

  test('sem usuário 401, não-admin 403, admin 200', async () => {
    const { storageStatusHandler } = await import('../src/storage/status-route.ts');
    const handler = user => storageStatusHandler({ mirror: mirrorStub }, () => user);
    assert.equal(call(handler(undefined)).code, 401);
    assert.equal(call(handler({ role: 'attendant' })).code, 403);
    const ok = call(handler({ role: 'admin' }));
    assert.equal(ok.code, 200);
    assert.equal(ok.body.backend, 'planilhas');
    assert.deepEqual(call(storageStatusHandler({ mirror: null }, () => ({ role: 'admin' }))).body, { backend: 'legacy' });
  });
});

describe('GET /api/storage/status no servidor real', () => {
  test('sem sessão responde 401 (e não 500)', async () => {
    const srv = await startServer();
    try {
      const res = await fetch(srv.base + '/api/storage/status');
      assert.equal(res.status, 401);
      assert.ok(srv.alive);
    } finally { await srv.stop(); }
  });

  test('administrador vê o status do espelho, sem a URL do fluxo', async () => {
    const srv = await startServer({ env: {
      NODE_ENV: 'development', CRM_DEV_AUTH_BYPASS: 'true',
      CRM_STORAGE_BACKEND: 'planilhas', CRM_ORGANIZATION_ID: 'org-teste', CRM_POWER_AUTOMATE_URL: FAKE_FLOW_URL
    } });
    try {
      const res = await fetch(srv.base + '/api/storage/status');
      assert.equal(res.status, 200);
      const text = JSON.stringify(await json(res));
      assert.match(text, /"backend":"planilhas"/);
      // Leitura do histórico na partida (P-B): aparece no status e não segura o CRM.
      assert.match(text, /"restore":\{"state":"(lendo|falhou|ok)"/);
      assert.equal((await fetch(srv.base + '/api/conversations')).status, 200);
      assert.ok(!text.includes('sig=') && !text.includes('fluxo.exemplo'));
      assert.ok(!srv.output.includes('sig=') && !srv.output.includes('assinatura-ficticia'), 'URL fora do log');
    } finally { await srv.stop(); }
  });
});
