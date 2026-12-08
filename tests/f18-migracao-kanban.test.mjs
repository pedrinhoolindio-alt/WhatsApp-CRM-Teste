// F1.8 — ADR-002, seção 8 (PR 6c): migração assistida do Kanban que ficava no navegador.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import {
  LEGACY_KANBAN_KEY, MAX_LEGACY_CARDS, canonicalLegacyBoard, countMigration, normalizeLegacyPhone, parseLegacyBoard,
  planLegacyMigration, validateLegacyBoard
} from '../src/domain/kanban-migration.ts';
import { hashLegacyBoard, readKanbanMigrations } from '../src/crm/routes/kanban-migration.ts';
import { migrationOffered, suggestionApplicable, suggestionRequestBody, unmatchedItems } from '../src/ui/kanban-migration-view.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const REGISTER = pathToFileURL(path.resolve('tests/helpers/fake-baileys/register.mjs')).href;
const PHONE_A = '5585999990041';
const PHONE_B = '5585999990042';
const PHONE_C = '5585999990043';
const PN = phone => phone + '@s.whatsapp.net';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ADMIN = { id: 'owner', role: 'admin' };

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Condição não atingida a tempo.');
    await sleep(50);
  }
}

describe('regras da migração (puras)', () => {
  test('telefone normalizado: só dígitos, de 10 a 15', () => {
    assert.equal(normalizeLegacyPhone('+55 (85) 99999-0041'), '5585999990041');
    assert.equal(normalizeLegacyPhone('123456789'), null);
    assert.equal(normalizeLegacyPhone('1234567890123456'), null);
    assert.equal(normalizeLegacyPhone(''), null);
    assert.equal(normalizeLegacyPhone(5585999990041), null);
  });

  test('quadro do navegador: ausente/vazio = nada a migrar; ilegível = invalid', () => {
    assert.equal(LEGACY_KANBAN_KEY, 'conversacrm-kanban-v1');
    assert.equal(parseLegacyBoard(null), null);
    assert.equal(parseLegacyBoard(''), null);
    assert.equal(parseLegacyBoard('{}'), null);
    for (const raw of ['{', '[]', '"x"', '{"5585999990041":3}', 'null']) assert.equal(parseLegacyBoard(raw), 'invalid', raw);
    assert.deepEqual(parseLegacyBoard('{"5585999990041":"andamento"}'), { 5585999990041: 'andamento' });
    const big = Object.fromEntries(Array.from({ length: MAX_LEGACY_CARDS + 1 }, (_, i) => [String(5585000000000 + i), 'novo']));
    assert.equal(validateLegacyBoard(big), null, 'acima do limite');
    assert.equal(validateLegacyBoard({ ['1'.repeat(65)]: 'novo' }), null, 'chave longa demais');
  });

  test('casamento: exatamente uma conversa por telefone; o resto vai para decisão manual', () => {
    const conversations = [
      { id: 'a', phone: '5585999990041', name: 'Ana', status: 'queue', statusVersion: 0 },
      { id: 'b', phone: '+55 85 99999-0042', name: 'Bia', status: 'in_progress', statusVersion: 3, statusChangedAt: '2026-12-08T10:00:00.000Z' },
      { id: 'c1', phone: '5585999990043', status: 'queue' },
      { id: 'c2', phone: '55 85 999990043', status: 'closed' },
      { id: 'd', phone: '5585999990044', status: 'waiting' }
    ];
    const board = {
      '5585999990041': 'andamento',
      '5585999990042': 'andamento',
      '5585999990043': 'novo',
      '5585999990044': 'novo',
      '+5585999990044': 'finalizado',
      '5585999990099': 'novo',
      'sem-telefone': 'novo',
      '5585999990077x': 'pausado'
    };
    const items = planLegacyMigration(board, conversations);
    const by = Object.fromEntries(items.map(item => [item.key, item]));
    assert.equal(by['5585999990041'].outcome, 'suggestion');
    assert.deepEqual([by['5585999990041'].conversationId, by['5585999990041'].serverStage, by['5585999990041'].statusVersion], ['a', 'novo', 0]);
    assert.equal(by['5585999990042'].outcome, 'same');
    assert.equal(by['5585999990042'].statusChangedAt, '2026-12-08T10:00:00.000Z');
    assert.equal(by['5585999990043'].outcome, 'ambiguous', 'duas conversas com o mesmo número');
    assert.equal(by['5585999990044'].outcome, 'ambiguous', 'dois cartões para o mesmo número');
    assert.equal(by['+5585999990044'].outcome, 'ambiguous');
    assert.equal(by['5585999990099'].outcome, 'not_found');
    assert.equal(by['sem-telefone'].outcome, 'no_phone');
    assert.equal(by['5585999990077x'].outcome, 'invalid_stage');
    assert.equal(by['5585999990043'].conversationId, undefined, 'ambíguo não aponta conversa');
    assert.deepEqual(countMigration(items), { same: 1, suggestion: 1, unmatched: 5, invalid: 1 });
    assert.equal(unmatchedItems(items).length, 6);
  });

  test('cartão de etapa desconhecida também conta como segundo cartão do número (formatações diferentes)', () => {
    const conversations = [{ id: 'a', phone: '5585999990041', status: 'queue' }];
    for (const board of [
      { '+55 85 99999-0041': 'andamento', '5585999990041': 'etapa-legada-desconhecida' },
      { '5585999990041': 'andamento', '(55) 85 999990041': 'pausado' }
    ]) {
      const items = planLegacyMigration(board, conversations);
      const valid = items.find(item => item.localStage === 'andamento');
      const invalid = items.find(item => item.localStage !== 'andamento');
      assert.equal(valid.outcome, 'ambiguous', JSON.stringify(board));
      assert.equal(valid.conversationId, undefined, 'ambíguo não aponta conversa');
      assert.equal(invalid.outcome, 'invalid_stage', 'etapa desconhecida continua na lista manual');
      assert.deepEqual(countMigration(items), { same: 0, suggestion: 0, unmatched: 1, invalid: 1 });
    }
  });

  test('hash não depende da ordem das chaves', () => {
    const one = { '5585999990041': 'novo', '5585999990042': 'andamento' };
    const two = { '5585999990042': 'andamento', '5585999990041': 'novo' };
    assert.equal(canonicalLegacyBoard(one), canonicalLegacyBoard(two));
    assert.equal(hashLegacyBoard(one), hashLegacyBoard(two));
    assert.notEqual(hashLegacyBoard(one), hashLegacyBoard({ ...one, '5585999990041': 'finalizado' }));
  });

  test('tela: só o proprietário; sugestão só quando a transição é permitida; pedido leva a versão vista', () => {
    assert.equal(migrationOffered(ADMIN), true);
    assert.equal(migrationOffered({ id: 'u1', role: 'agent', kind: 'user', permissions: ['conversations.assign'] }), false);
    const item = (localStage, serverStage) => ({ key: 'k', localStage, outcome: 'suggestion', conversationId: 'c', serverStage, statusVersion: 4 });
    assert.equal(suggestionApplicable(ADMIN, item('andamento', 'novo')), true);
    assert.equal(suggestionApplicable(ADMIN, item('finalizado', 'novo')), false, 'fila não vai direto para finalizado');
    assert.equal(suggestionApplicable(ADMIN, item('aguardando', 'finalizado')), false);
    assert.equal(suggestionApplicable(ADMIN, { ...item('andamento', 'novo'), outcome: 'same' }), false);
    assert.deepEqual(suggestionRequestBody(item('aguardando', 'andamento')), { status: 'waiting', expectedVersion: 4 });
  });

  test('tela: a chave local só sai depois da confirmação do servidor e da releitura', () => {
    const src = fs.readFileSync('src/ui/KanbanMigration.tsx', 'utf8');
    const confirm = src.indexOf("'/api/kanban-migration/confirm'");
    const reload = src.indexOf('await onReload()', confirm);
    const remove = src.indexOf('localStorage.removeItem(LEGACY_KANBAN_KEY)');
    assert.ok(confirm > 0 && reload > confirm && remove > reload, 'confirmar → reler → apagar');
    assert.equal(src.match(/localStorage\.removeItem/g).length, 1, 'nenhum outro lugar apaga a chave');
    assert.ok(!src.includes('localStorage.setItem'), 'a tela nunca grava o quadro antigo');
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.ok(app.includes('<KanbanMigration user={user} onReload={reloadConversations}/>'));
  });
});

describe('migração no servidor real', () => {
  let srv, workDir, control, headers, owner, agent;
  const fake = { emit: (event, data) => fetch(control + '/emit', { method: 'POST', headers, body: JSON.stringify({ socket: 'last', event, data }) }).then(r => r.json()), state: async () => json(await fetch(control + '/state', { headers })) };
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const incoming = (phone, id, text) => fake.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: PN(phone), id, fromMe: false }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: text } }] });
  const conv = async (cookie, id) => (await json(await call(cookie, 'GET', '/api/conversations'))).find(c => c.id === id);
  const auditText = () => { const dir = path.join(srv.dataDir, 'audit'); return fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join(''); };
  const auditEvents = () => auditText().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const migrationsFile = () => path.join(srv.dataDir, 'kanban-migrations.json');
  const BOARD = {
    [PHONE_A]: 'andamento',
    [PHONE_B]: 'andamento',
    [PHONE_C]: 'finalizado',
    '5585999990099': 'novo',
    '123': 'aguardando'
  };
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-migracao-'));
    fs.mkdirSync(path.join(workDir, 'baileys'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'baileys', 'creds.json'), JSON.stringify({ registered: true, me: { id: '5500000000000:1@s.whatsapp.net' } }));
    const controlPort = await freePort();
    const token = randomBytes(24).toString('hex');
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP, FAKE_BAILEYS_CONTROL_PORT: String(controlPort), FAKE_BAILEYS_CONTROL_TOKEN: token, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${REGISTER}`.trim() } });
    control = `http://127.0.0.1:${controlPort}`;
    headers = { 'x-fake-token': token };
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    await until(async () => (await fake.state()).sockets.length === 1);
    await fake.emit('connection.update', { connection: 'open' });
    await incoming(PHONE_A, 'IN-A', 'oi');
    await incoming(PHONE_B, 'IN-B', 'oi');
    await incoming(PHONE_C, 'IN-C', 'oi');
    await until(async () => (await json(await call(owner, 'GET', '/api/conversations'))).length === 3);
    assert.equal((await call(owner, 'POST', `/api/conversations/${encodeURIComponent(PN(PHONE_B))}/claim`)).status, 200);
    const created = await call(owner, 'POST', '/api/admin/users', { email: 'rui@exemplo.test', name: 'Rui', permissions: ['queue.view', 'queue.claim', 'conversations.assign'], confirmPassword: TEST_OWNER.password });
    const { temporaryPassword } = await json(created);
    const temp = await login('rui@exemplo.test', temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: temporaryPassword, newPassword: 'Ipe-Amarelo-Floresce-2027' });
    agent = changed.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    await fetch(control + '/shutdown', { method: 'POST', headers }).catch(() => {});
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('conta de atendente: 403 nas duas rotas e recusa na auditoria', async () => {
    for (const route of ['preview', 'confirm']) {
      const res = await call(agent, 'POST', `/api/kanban-migration/${route}`, { board: BOARD, hash: hashLegacyBoard(BOARD) });
      assert.equal(res.status, 403, route);
    }
    const denied = auditEvents().filter(e => e.action === 'access.denied' && e.details?.route?.startsWith('kanban.migration'));
    assert.deepEqual(denied.map(e => e.details.route).sort(), ['kanban.migration.confirm', 'kanban.migration.preview']);
    assert.equal(fs.existsSync(migrationsFile()), false);
  });

  test('quadro inválido: 400', async () => {
    for (const board of [undefined, [], { [PHONE_A]: 1 }, 'x']) {
      assert.equal((await call(owner, 'POST', '/api/kanban-migration/preview', { board })).status, 400, JSON.stringify(board));
    }
  });

  test('prévia mostra as diferenças e não grava nem muda nada', async () => {
    const auditBefore = auditText();
    const res = await call(owner, 'POST', '/api/kanban-migration/preview', { board: BOARD });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    assert.equal(body.hash, hashLegacyBoard(BOARD));
    assert.equal(body.migration, null);
    const by = Object.fromEntries(body.items.map(item => [item.key, item]));
    assert.deepEqual([by[PHONE_A].outcome, by[PHONE_A].serverStage, by[PHONE_A].statusVersion], ['suggestion', 'novo', 0]);
    assert.deepEqual([by[PHONE_B].outcome, by[PHONE_B].statusVersion], ['same', 1]);
    assert.equal(by[PHONE_C].outcome, 'suggestion');
    assert.equal(by['5585999990099'].outcome, 'not_found');
    assert.equal(by['123'].outcome, 'no_phone');
    assert.deepEqual(body.counts, { same: 1, suggestion: 2, unmatched: 2, invalid: 0 });
    assert.equal(fs.existsSync(migrationsFile()), false);
    assert.equal(auditText(), auditBefore, 'prévia não audita');
    assert.equal((await conv(owner, PN(PHONE_A))).status, 'queue');
  });

  test('sugestão escolhida vai pela rota de status com a versão vista; versão velha = 409', async () => {
    const preview = await json(await call(owner, 'POST', '/api/kanban-migration/preview', { board: BOARD }));
    const a = preview.items.find(item => item.key === PHONE_A);
    const ok = await call(owner, 'POST', `/api/conversations/${encodeURIComponent(a.conversationId)}/status`, suggestionRequestBody(a));
    assert.equal(ok.status, 200);
    assert.equal((await conv(owner, PN(PHONE_A))).status, 'in_progress');
    const again = await call(owner, 'POST', `/api/conversations/${encodeURIComponent(a.conversationId)}/status`, { status: 'waiting', expectedVersion: a.statusVersion });
    assert.equal(again.status, 409);
    assert.equal((await json(again)).code, 'stale_version');
  });

  test('concluir: hash diferente = 409; registro com hash, data e quem confirmou; idempotente', async () => {
    const wrong = await call(owner, 'POST', '/api/kanban-migration/confirm', { board: BOARD, hash: hashLegacyBoard({ ...BOARD, [PHONE_A]: 'novo' }) });
    assert.equal(wrong.status, 409);
    assert.equal((await json(wrong)).code, 'board_changed');
    assert.equal(fs.existsSync(migrationsFile()), false);

    const statusBefore = (await json(await call(owner, 'GET', '/api/conversations'))).map(c => [c.id, c.status, c.statusVersion]);
    const res = await call(owner, 'POST', '/api/kanban-migration/confirm', { board: BOARD, hash: hashLegacyBoard(BOARD) });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.alreadyRecorded, false);
    assert.equal(body.migration.hash, hashLegacyBoard(BOARD));
    assert.equal(body.migration.by, 'owner');
    assert.ok(Date.parse(body.migration.at) > 0);
    assert.deepEqual(body.migration.counts, { same: 2, suggestion: 1, unmatched: 2, invalid: 0 });
    assert.deepEqual((await json(await call(owner, 'GET', '/api/conversations'))).map(c => [c.id, c.status, c.statusVersion]), statusBefore, 'concluir não muda status');

    const stat = fs.statSync(migrationsFile());
    assert.equal(stat.mode & 0o777, 0o600);
    const stored = JSON.parse(fs.readFileSync(migrationsFile(), 'utf8'));
    assert.equal(stored.version, 1);
    assert.equal(stored.migrations.length, 1);
    assert.ok(!JSON.stringify(stored).includes(PHONE_A), 'o registro não guarda telefones');

    const audit = auditEvents().filter(e => e.action === 'kanban.migrate');
    assert.deepEqual(audit.map(e => [e.phase, e.result]), [['intent', 'pending'], ['outcome', 'ok']]);
    assert.deepEqual(audit[1].details, { cardsSame: 2, cardsSuggestion: 1, cardsUnmatched: 2 });

    const fileBefore = fs.readFileSync(migrationsFile(), 'utf8');
    const auditBefore = auditText();
    const repeat = await json(await call(owner, 'POST', '/api/kanban-migration/confirm', { board: { ...BOARD }, hash: hashLegacyBoard(BOARD) }));
    assert.equal(repeat.alreadyRecorded, true);
    assert.deepEqual(repeat.migration, body.migration);
    assert.equal(fs.readFileSync(migrationsFile(), 'utf8'), fileBefore, 'repetir não grava');
    assert.equal(auditText(), auditBefore, 'repetir não audita');
    const preview = await json(await call(owner, 'POST', '/api/kanban-migration/preview', { board: BOARD }));
    assert.deepEqual(preview.migration, body.migration, 'a prévia avisa que este quadro já foi migrado');
  });

  test('registro ilegível ou fora do schema: 500 e nada é gravado (falha fechada)', async () => {
    const original = fs.readFileSync(migrationsFile(), 'utf8');
    const other = { ...BOARD, [PHONE_C]: 'novo' };
    for (const broken of ['{', JSON.stringify({ version: 2, migrations: [] }), JSON.stringify({ version: 1, migrations: [{ hash: 'x' }] })]) {
      fs.writeFileSync(migrationsFile(), broken);
      assert.throws(() => readKanbanMigrations(migrationsFile()));
      assert.equal((await call(owner, 'POST', '/api/kanban-migration/preview', { board: other })).status, 500);
      assert.equal((await call(owner, 'POST', '/api/kanban-migration/confirm', { board: other, hash: hashLegacyBoard(other) })).status, 500);
      assert.equal(fs.readFileSync(migrationsFile(), 'utf8'), broken, 'arquivo intacto');
    }
    fs.writeFileSync(migrationsFile(), original);
  });
});
