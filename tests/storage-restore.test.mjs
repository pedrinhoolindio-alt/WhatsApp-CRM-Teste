// Leitura do histórico das planilhas na partida (P-B / S3), contra o dublê do fluxo.
// Sem rede e sem conta real.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeFlow, FAKE_FLOW_URL } from './helpers/fake-flow.mjs';
import { PowerAutomateClient, FlowTableTransport, FlowFileTransport, FlowError } from '../src/storage/onedrive/power-automate.ts';
import { createOneDriveRepositories } from '../src/storage/onedrive/repositories.ts';
import { createInMemoryRepositories } from '../src/persistence/in-memory.ts';
import { SpreadsheetMirror } from '../src/storage/spreadsheet-mirror.ts';
import {
  readHistoryFromSpreadsheets, mergeRestoredHistory, restoreMissingAssignments, runStartupRestore, initialRestoreStatus, withTimeout, ROW_LIMIT_WARNING
} from '../src/storage/spreadsheet-restore.ts';
import { storageStatusHandler } from '../src/storage/status-route.ts';

const ORG = 'org-teste';
const ctx = { organizationId: ORG, actor: { id: 'teste', role: 'admin' } };
const other = { organizationId: 'outra-org', actor: { id: 'teste', role: 'admin' } };

function repositoriesFor(fake) {
  const client = new PowerAutomateClient({ url: FAKE_FLOW_URL, fetch: fake.fetch, sleep: async () => {} });
  return createOneDriveRepositories({ tables: new FlowTableTransport(client), files: new FlowFileTransport(client) });
}

const conversation = (id, lastActivityAt, extra = {}) => ({
  id, channel: 'whatsapp', contactId: null, phone: id.split('@')[0], name: 'Contato ' + id.slice(0, 4),
  assignedTo: null, assignedName: null, assignedAt: null, status: 'queue', pipelineStage: null,
  lastMessagePreview: 'última', lastActivityAt, ...extra
});
const message = (conversationId, id, createdAt, extra = {}) => ({
  id, conversationId, externalId: id, direction: 'inbound', text: 'texto ' + id, attachmentId: null, status: 'received', createdAt, ...extra
});

describe('leitura das planilhas', () => {
  test('agrupa mensagens por conversa, na ordem gravada, só da organização', async () => {
    const repos = repositoriesFor(createFakeFlow());
    await repos.conversations.save(ctx, conversation('5585000000002@s.whatsapp.net', '2026-12-07T10:00:00.000Z'));
    await repos.conversations.save(ctx, conversation('5585000000001@s.whatsapp.net', '2026-12-07T09:00:00.000Z'));
    await repos.conversations.save(other, conversation('5585000000009@s.whatsapp.net', '2026-12-07T11:00:00.000Z'));
    await repos.messages.append(ctx, message('5585000000001@s.whatsapp.net', 'M2', '2026-12-07T09:00:02.000Z', { direction: 'outbound', status: 'sent' }));
    await repos.messages.append(ctx, message('5585000000001@s.whatsapp.net', 'M1', '2026-12-07T09:00:01.000Z', { text: '=HYPERLINK("x")' }));
    await repos.messages.append(ctx, message('5585000000002@s.whatsapp.net', 'M3', '2026-12-07T10:00:00.000Z', { attachmentId: 'a1' }));
    await repos.messages.append(ctx, message('sem-conversa@s.whatsapp.net', 'M4', '2026-12-07T10:00:00.000Z'));
    await repos.messages.append(other, message('5585000000009@s.whatsapp.net', 'M9', '2026-12-07T11:00:00.000Z'));

    const result = await readHistoryFromSpreadsheets(repos, ORG);
    assert.deepEqual(result.conversations.map(c => c.id), ['5585000000001@s.whatsapp.net', '5585000000002@s.whatsapp.net']);
    const [first, second] = result.conversations;
    assert.deepEqual(first.messages.map(m => [m.id, m.fromMe]), [['M1', false], ['M2', true]]);
    assert.equal(first.messages[0].text, '=HYPERLINK("x")', 'texto volta igual, sem o apóstrofo de proteção');
    assert.equal(first.phone, '5585000000001', 'telefone volta como texto');
    assert.equal(second.messages[0].attachmentId, 'a1');
    assert.equal(result.orphanMessages, 1);
    assert.equal(result.nearRowLimit, false);
  });

  test('lê cada tabela uma vez só (não uma leitura por conversa)', async () => {
    const fake = createFakeFlow();
    const repos = repositoriesFor(fake);
    for (let i = 0; i < 5; i++) {
      const id = `558500000000${i}@s.whatsapp.net`;
      await repos.conversations.save(ctx, conversation(id, `2026-12-07T0${i}:00:00.000Z`));
      await repos.messages.append(ctx, message(id, 'M' + i, `2026-12-07T0${i}:00:00.000Z`));
    }
    const before = fake.calls.length;
    await readHistoryFromSpreadsheets(repos, ORG);
    const lists = fake.calls.slice(before).filter(call => call.body.action === 'list').map(call => call.body.table);
    assert.deepEqual(lists.sort(), ['Conversas', 'Mensagens']);
    assert.equal(fake.calls.slice(before).filter(call => call.body.action !== 'list').length, 0, 'leitura não grava nada');
  });

  test('linha duplicada colada à mão não duplica a mensagem', async () => {
    const stub = {
      conversations: { list: async () => ({ items: [conversation('c1', '2026-12-07T00:00:00.000Z')], nextCursor: null }) },
      messages: { listAll: async () => [message('c1', 'M1', '2026-12-07T00:00:00.000Z'), message('c1', 'M1', '2026-12-07T00:00:00.000Z')] }
    };
    const result = await readHistoryFromSpreadsheets(stub, ORG);
    assert.equal(result.conversations[0].messages.length, 1);
  });

  test('avisa quando chega perto do limite de linhas do fluxo', async () => {
    const many = Array.from({ length: ROW_LIMIT_WARNING }, (_, i) => message('c1', 'M' + i, '2026-12-07T00:00:00.000Z'));
    const stub = {
      conversations: { list: async () => ({ items: [conversation('c1', '2026-12-07T00:00:00.000Z')], nextCursor: null }) },
      messages: { listAll: async () => many }
    };
    assert.equal((await readHistoryFromSpreadsheets(stub, ORG)).nearRowLimit, true);
  });

  test('funciona com a referência em memória (mesmo contrato)', async () => {
    const repos = createInMemoryRepositories();
    await repos.conversations.save(ctx, conversation('c1', '2026-12-07T00:00:00.000Z'));
    await repos.messages.append(ctx, message('c1', 'M1', '2026-12-07T00:00:00.000Z'));
    const result = await readHistoryFromSpreadsheets(repos, ORG);
    assert.equal(result.conversations[0].messages[0].id, 'M1');
  });
});

describe('junção com a memória do servidor', () => {
  const restored = (id, messages, extra = {}) => ({
    id, name: 'Planilha ' + id, phone: '1', lastMessage: 'antiga', lastActivityAt: '2026-12-07T00:00:00.000Z', status: 'queue',
    assignedTo: null, assignedName: null, assignedAt: null,
    messages: messages.map(mid => ({ id: mid, fromMe: false, text: 'da planilha ' + mid, createdAt: '2026-12-07T00:00:00.000Z', attachmentId: null })), ...extra
  });
  const build = (c, messages) => ({ id: c.id, name: c.name, lastMessage: c.lastMessage, messages });
  const toMsg = m => ({ id: m.id, text: m.text });

  test('conversa nova entra antes das que chegaram depois da partida', () => {
    const current = new Map([['nova', { id: 'nova', name: 'Memória', lastMessage: 'agora', messages: [{ id: 'N1', text: 'nova' }] }]]);
    const applied = mergeRestoredHistory(current, [restored('a', ['A1']), restored('b', ['B1', 'B2'])], build, toMsg);
    assert.deepEqual([...current.keys()], ['a', 'b', 'nova']);
    assert.deepEqual(applied, { conversationsAdded: 2, messagesAdded: 3 });
  });

  test('conversa que já está em memória mantém nome e prévia; só ganha as mensagens antigas que faltam', () => {
    const current = new Map([['a', { id: 'a', name: 'Memória', lastMessage: 'agora', messages: [{ id: 'A2', text: 'em memória' }, { id: 'A3', text: 'nova' }] }]]);
    const applied = mergeRestoredHistory(current, [restored('a', ['A1', 'A2'])], build, toMsg);
    const a = current.get('a');
    assert.equal(a.name, 'Memória');
    assert.equal(a.lastMessage, 'agora');
    assert.deepEqual(a.messages.map(m => m.id), ['A1', 'A2', 'A3']);
    assert.equal(a.messages[1].text, 'em memória', 'a versão em memória vence');
    assert.deepEqual(applied, { conversationsAdded: 0, messagesAdded: 1 });
  });

  test('juntar duas vezes não duplica nada', () => {
    const current = new Map();
    mergeRestoredHistory(current, [restored('a', ['A1'])], build, toMsg);
    const again = mergeRestoredHistory(current, [restored('a', ['A1'])], build, toMsg);
    assert.deepEqual(again, { conversationsAdded: 0, messagesAdded: 0 });
    assert.equal(current.get('a').messages.length, 1);
  });
});

describe('atribuição e status vindos da planilha', () => {
  const fromSheet = (id, extra) => ({
    id, name: id, phone: '1', lastMessage: '', lastActivityAt: '2026-12-07T00:00:00.000Z', messages: [],
    status: 'queue', assignedTo: null, assignedName: null, assignedAt: null, ...extra
  });

  test('arquivo local com atribuição A vence a planilha com atribuição B', () => {
    const local = new Map([['c1', { assignedTo: 'A', assignedName: 'Atendente A', assignedAt: '2026-12-07T10:00:00.000Z', status: 'waiting' }]]);
    const added = restoreMissingAssignments(local, [fromSheet('c1', { assignedTo: 'B', assignedName: 'Atendente B', assignedAt: '2026-12-07T11:00:00.000Z', status: 'in_progress' })]);
    assert.equal(added, 0);
    assert.deepEqual(local.get('c1'), { assignedTo: 'A', assignedName: 'Atendente A', assignedAt: '2026-12-07T10:00:00.000Z', status: 'waiting' });
  });

  test('conversa que o arquivo local não conhece recebe a atribuição da planilha', () => {
    const local = new Map();
    const added = restoreMissingAssignments(local, [
      fromSheet('c1', { assignedTo: 'owner', assignedName: 'Pedro', assignedAt: '2026-12-07T11:00:00.000Z', status: 'in_progress' }),
      fromSheet('c2', { status: 'closed' }),
      fromSheet('c3', {})
    ]);
    assert.equal(added, 2);
    assert.deepEqual(local.get('c1'), { assignedTo: 'owner', assignedName: 'Pedro', assignedAt: '2026-12-07T11:00:00.000Z', status: 'in_progress' });
    assert.equal(local.get('c2').status, 'closed');
    assert.equal(local.has('c3'), false, 'fila sem responsável não cria entrada');
  });
});

describe('leitura na partida', () => {
  const okResult = { conversations: [], orphanMessages: 0, nearRowLimit: false };

  test('sucesso preenche o status', async () => {
    const status = initialRestoreStatus(true);
    await runStartupRestore({
      read: async () => ({ ...okResult, orphanMessages: 2, nearRowLimit: true }),
      apply: () => ({ conversationsAdded: 3, messagesAdded: 10 }), status, log: () => {}
    });
    assert.equal(status.state, 'ok');
    assert.equal(status.conversations, 3);
    assert.equal(status.messages, 10);
    assert.equal(status.orphanMessages, 2);
    assert.equal(status.attention.length, 2);
    assert.ok(status.startedAt && status.finishedAt);
  });

  test('tenta de novo e, se continuar falhando, segue sem lançar e mostra motivo seguro', async () => {
    const status = initialRestoreStatus(true);
    const waits = [];
    let calls = 0;
    await runStartupRestore({
      read: async () => { calls++; throw new FlowError(502); },
      apply: () => assert.fail('não deve aplicar'), status, sleep: async ms => { waits.push(ms); }, log: () => {}
    });
    assert.equal(calls, 3);
    assert.deepEqual(waits, [5_000, 15_000]);
    assert.equal(status.state, 'falhou');
    assert.equal(status.lastError, 'O fluxo do Power Automate respondeu 502.');
  });

  test('falha que passou na segunda tentativa fica ok', async () => {
    const status = initialRestoreStatus(true);
    let calls = 0;
    await runStartupRestore({
      read: async () => { if (++calls === 1) throw new FlowError(429); return okResult; },
      apply: () => ({ conversationsAdded: 0, messagesAdded: 0 }), status, sleep: async () => {}, log: () => {}
    });
    assert.equal(status.state, 'ok');
    assert.equal(status.lastError, null);
  });

  test('erro desconhecido nunca vaza a URL do fluxo nem dados', async () => {
    const status = initialRestoreStatus(true);
    const logs = [];
    await runStartupRestore({
      read: async () => { throw new Error(`falhou em ${FAKE_FLOW_URL} para 5585999990000`); },
      apply: () => ({ conversationsAdded: 0, messagesAdded: 0 }), status, retryDelaysMs: [], log: m => logs.push(m)
    });
    assert.equal(status.lastError, 'Falha inesperada ao ler as planilhas.');
    assert.ok(!logs.join('\n').includes('sig=') && !logs.join('\n').includes('5585999990000'));
  });

  test('fluxo que não responde não prende a partida', async () => {
    // O prazo usa timer "unref" (não segura o servidor ao sair); aqui mantemos o processo vivo.
    const keepAlive = setInterval(() => {}, 1_000);
    try {
      await assert.rejects(withTimeout(new Promise(() => {}), 20, 'demorou'), { name: 'RestoreTimeoutError', message: 'demorou' });
      const status = initialRestoreStatus(true);
      await runStartupRestore({
        read: () => new Promise(() => {}), apply: () => ({ conversationsAdded: 0, messagesAdded: 0 }),
        status, timeoutMs: 20, retryDelaysMs: [], log: () => {}
      });
      assert.equal(status.state, 'falhou');
      assert.match(status.lastError, /demoraram/);
    } finally {
      clearInterval(keepAlive);
    }
  });

  test('status do armazenamento mostra a leitura só para administrador', () => {
    const restore = initialRestoreStatus(true);
    const mirror = { status: () => ({ backend: 'planilhas', running: true }) };
    const call = (handler) => {
      const res = { code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
      handler({}, res);
      return res;
    };
    assert.equal(call(storageStatusHandler({ mirror }, () => ({ role: 'agent' }), () => restore)).code, 403);
    const ok = call(storageStatusHandler({ mirror }, () => ({ role: 'admin' }), () => restore));
    assert.equal(ok.body.restore.state, 'lendo');
    assert.equal(ok.body.running, true);
  });
});

describe('ida e volta com o espelho', () => {
  test('o que o espelho gravou volta igual e não é regravado depois da partida', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-leitura-'));
    const stateFile = path.join(dir, 'planilhas-espelho.json');
    const fake = createFakeFlow();
    const original = {
      contacts: [],
      attachments: [],
      conversations: [{
        id: '5585999990001@s.whatsapp.net', name: 'Contato Teste', phone: '5585999990001', lastMessage: 'segue',
        status: 'in_progress', assignedTo: 'owner', assignedName: 'Pedro', assignedAt: '2026-12-07T12:00:00.000Z',
        messages: [
          { id: 'MSG1', fromMe: false, text: 'oi', attachmentId: null },
          { id: 'MSG2', fromMe: true, text: 'segue', attachmentId: null }
        ]
      }]
    };
    const first = new SpreadsheetMirror({ repositories: repositoriesFor(fake), organizationId: ORG, stateFile, snapshot: () => original, log: () => {} });
    await first.runOnce();

    // "Reinicia": memória vazia, lê a planilha e remonta.
    const result = await readHistoryFromSpreadsheets(repositoriesFor(fake), ORG);
    const memory = new Map();
    mergeRestoredHistory(memory, result.conversations,
      (c, messages) => ({ id: c.id, name: c.name, phone: c.phone, lastMessage: c.lastMessage, status: c.status, assignedTo: c.assignedTo, assignedName: c.assignedName, assignedAt: c.assignedAt, messages }),
      m => ({ id: m.id, fromMe: m.fromMe, text: m.text, attachmentId: m.attachmentId }));
    const back = [...memory.values()];
    assert.deepEqual(back, original.conversations);

    const writesBefore = fake.calls.filter(call => call.body.action !== 'list').length;
    const second = new SpreadsheetMirror({ repositories: repositoriesFor(fake), organizationId: ORG, stateFile, snapshot: () => ({ ...original, conversations: back }), log: () => {} });
    assert.equal(await second.runOnce(), 0);
    assert.equal(fake.calls.filter(call => call.body.action !== 'list').length, writesBefore, 'nada regravado');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
