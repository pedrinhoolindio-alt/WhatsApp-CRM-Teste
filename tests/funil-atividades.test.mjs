// Notas e atividades do Cliente (PR 5 do novo layout, issue #128): tarefas, notas e cadência T0–D+7.
// Dados fictícios; servidor real com contas de teste.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { CADENCE, cadenceTasks, changedActivityFields, isClientKey, isOverdue, isStoredActivity, sameClient, validateActivityPatch, validateNewActivity } from '../src/domain/activities.ts';
import { readActivitiesFile } from '../src/crm/routes/activities.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };

describe('atividades: regras puras', () => {
  test('cadência do Guia de Vendas: T0, D+1, D+3, D+5 e D+7 a partir do início', () => {
    assert.deepEqual(CADENCE.map(c => c.step), ['T0', 'D+1', 'D+3', 'D+5', 'D+7']);
    const tasks = cadenceTasks(new Date('2026-12-10T12:00:00.000Z'));
    assert.deepEqual(tasks.map(t => t.dueAt.slice(0, 10)), ['2026-12-10', '2026-12-11', '2026-12-13', '2026-12-15', '2026-12-17']);
    assert.ok(tasks.every(t => t.dueAt.endsWith('T12:00:00.000Z') && t.title));
  });

  test('validação: título obrigatório, nota sem prazo, texto da nota mantém quebra de linha', () => {
    assert.equal(validateNewActivity({ title: '  ' }, 'task').ok, false);
    assert.equal(validateNewActivity({ title: 'Ligar', dueAt: '2026-12-11' }, 'task').ok, false, 'prazo sem hora e fuso');
    assert.equal(validateNewActivity({ title: 'Ligar', dueAt: '2026-12-11T09:00:00-03:00' }, 'task').value.dueAt, '2026-12-11T12:00:00.000Z');
    assert.equal(validateNewActivity({ title: 'Conversa', dueAt: '2026-12-11T09:00:00Z' }, 'note').ok, false);
    assert.equal(validateNewActivity({ title: 'Conversa', body: 'linha 1\r\nlinha 2\u0007' }, 'note').value.body, 'linha 1\nlinha 2');
    assert.equal(validateNewActivity({ title: 'x'.repeat(201) }, 'task').ok, false);
    assert.equal(validateActivityPatch({ dueAt: '2026-12-11T09:00:00Z' }, 'note').ok, false);
    assert.deepEqual(changedActivityFields({ title: 'A', body: null, dueAt: null }, { title: 'A', body: 'b' }), ['body']);
  });

  test('cliente e atraso: chave válida, mesmo telefone com ou sem DDI, atrasada derivada do prazo', () => {
    assert.equal(isClientKey('5585999990001'), true);
    assert.equal(isClientKey('abc123@lid'), true);
    assert.equal(isClientKey('../x'), false);
    assert.equal(sameClient('5585999990001', '85999990001'), true);
    assert.equal(sameClient('5585999990001', '90001'), false);
    assert.equal(sameClient('abc@lid', '5585999990001'), false);
    const now = new Date('2026-12-10T12:00:00.000Z');
    assert.equal(isOverdue({ kind: 'task', doneAt: null, dueAt: '2026-12-10T11:00:00.000Z' }, now), true);
    assert.equal(isOverdue({ kind: 'task', doneAt: '2026-12-10T11:30:00.000Z', dueAt: '2026-12-10T11:00:00.000Z' }, now), false);
    assert.equal(isOverdue({ kind: 'note', doneAt: null, dueAt: null }, now), false);
  });

  test('registro do arquivo: nota não pode estar feita; passo de cadência só em tarefa', () => {
    const base = { id: 'a_abcdefghijkl', clientKey: '5585999990001', dealId: null, assigneeId: 'lia', kind: 'task', title: 'Ligar', body: null, dueAt: null, cadenceStep: null, doneAt: null, doneBy: null, version: 1, createdAt: '2026-12-10T10:00:00.000Z', createdBy: 'lia', updatedAt: '2026-12-10T10:00:00.000Z' };
    assert.equal(isStoredActivity(base), true);
    assert.equal(isStoredActivity({ ...base, dealId: 'd_abcdefghijkl' }), true);
    assert.equal(isStoredActivity({ ...base, kind: 'note', assigneeId: null, doneAt: '2026-12-10T11:00:00.000Z', doneBy: 'lia' }), false);
    assert.equal(isStoredActivity({ ...base, kind: 'note', assigneeId: null, cadenceStep: 'T0' }), false);
    assert.equal(isStoredActivity({ ...base, kind: 'note' }), false, 'nota sem responsável');
    assert.equal(isStoredActivity({ ...base, assigneeId: null }), false, 'tarefa sem responsável');
    assert.equal(isStoredActivity({ ...base, clientKey: '123' }), false);
    assert.equal(isStoredActivity({ ...base, overdue: true }), true, 'campo derivado não é exigido nem conferido');
    assert.equal(isStoredActivity({ ...base, doneAt: '2026-12-10T11:00:00.000Z', doneBy: null }), false);
    assert.equal(isStoredActivity({ ...base, cadenceStep: 'D+2' }), false);
  });
});

describe('notas e atividades: rotas no servidor real', () => {
  let srv, workDir, owner, lia, bia, caio, liaDeal, biaDeal;
  const ANA = '5585999990001';
  const CAIO_CLIENT = '5585977776666';
  const file = () => path.join(workDir, 'data', 'activities.json');
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  async function account(email, name, permissions, password) {
    const created = await call(owner, 'POST', '/api/admin/users', { email, name, permissions, confirmPassword: TEST_OWNER.password });
    assert.equal(created.status, 201);
    const body = await json(created);
    const temp = await login(email, body.temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: body.temporaryPassword, newPassword: password });
    assert.equal(changed.status, 200);
    return { id: body.account?.id ?? body.user?.id ?? body.id, cookie: changed.headers.get('set-cookie').split(';')[0] };
  }
  const auditDir = () => path.join(workDir, 'data', 'audit');
  const auditLines = () => fs.existsSync(auditDir()) ? fs.readdirSync(auditDir()).flatMap(f => fs.readFileSync(path.join(auditDir(), f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))) : [];
  async function withAuditBlocked(fn) {
    const dir = auditDir();
    fs.renameSync(dir, dir + '.bak');
    fs.writeFileSync(dir, 'bloqueado');
    try { return await fn(); } finally { fs.rmSync(dir); fs.renameSync(dir + '.bak', dir); }
  }

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-atividades-'));
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    lia = await account('lia@exemplo.test', 'Lia', ['queue.view'], 'Ipe-Amarelo-Floresce-2027');
    bia = await account('bia@exemplo.test', 'Bia', ['deals.view_all'], 'Caju-Maduro-No-Quintal-2027');
    caio = await account('caio@exemplo.test', 'Caio', ['queue.view'], 'Rede-Na-Varanda-Ao-Sol-2027');
    liaDeal = (await json(await call(lia.cookie, 'POST', '/api/deals', { name: 'Ana Souza', phone: ANA, origin: 'whatsapp' }))).deal;
    biaDeal = (await json(await call(bia.cookie, 'POST', '/api/deals', { name: 'Caio Cliente', phone: CAIO_CLIENT, origin: 'site' }))).deal;
  });
  after(async () => {
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('sem arquivo: lista vazia com a cadência; ler não cria o arquivo', async () => {
    const res = await call(lia.cookie, 'GET', '/api/activities');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    assert.deepEqual(body.activities, []);
    assert.equal(body.cadence.length, 5);
    assert.equal(fs.existsSync(file()), false);
  });

  let task, note;
  test('quem vê o cliente registra nota (com negócio) e tarefa para outra conta ativa; auditoria sem conteúdo; 0600', async () => {
    const created = await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'Ligação', body: 'Prefere noite secreto', dealId: liaDeal.id });
    assert.equal(created.status, 201);
    note = (await json(created)).activity;
    assert.deepEqual([note.clientKey, note.dealId, note.assigneeId, note.createdBy], [ANA, liaDeal.id, null, lia.id]);
    const res = await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'task', title: 'Enviar edital confidencial', dueAt: '2020-01-01T12:00:00.000Z', assigneeId: bia.id });
    assert.equal(res.status, 201);
    task = (await json(res)).activity;
    assert.equal(task.assigneeId, bia.id);
    assert.equal(task.overdue, true, 'atrasada derivada do prazo');
    assert.equal('overdue' in JSON.parse(fs.readFileSync(file(), 'utf8')).activities[0], false, 'atrasada não é gravada');
    assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
    const raw = JSON.stringify(auditLines());
    assert.ok(auditLines().some(l => l.action === 'activities.create' && l.phase === 'outcome' && l.result === 'ok'));
    assert.equal(raw.includes('secreto') || raw.includes('confidencial'), false);
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'task', title: 'x', assigneeId: 'conta-inexistente' })).status, 400);
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'task', title: 'x', assigneeId: null })).status, 400, 'tarefa sem responsável');
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/cadence`, { assigneeId: null })).status, 400, 'cadência sem responsável');
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'x', assigneeId: lia.id })).status, 400);
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'x', dueAt: '2026-12-11T12:00:00.000Z' })).status, 400);
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'lembrete', title: 'x' })).status, 400);
    assert.equal((await call(owner, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'x', dealId: biaDeal.id })).status, 400, 'negócio de outro cliente');
  });

  test('escopo: cliente fora do alcance = 404 auditado (também por chamada direta e id inventado)', async () => {
    assert.equal((await call(caio.cookie, 'GET', `/api/activities?client=${ANA}`)).status, 404);
    assert.equal((await call(caio.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'x' })).status, 404);
    assert.equal((await call(caio.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 1, done: true })).status, 404);
    assert.equal((await call(caio.cookie, 'DELETE', `/api/activities/${note.id}`, { expectedVersion: 1 })).status, 404);
    assert.deepEqual((await json(await call(caio.cookie, 'GET', '/api/activities'))).activities, []);
    assert.ok(auditLines().some(l => l.action === 'access.denied' && l.target.id === ANA));
    assert.ok(auditLines().some(l => l.action === 'access.denied' && l.target.id === task.id));
    const before = auditLines().length;
    assert.equal((await call(caio.cookie, 'GET', '/api/activities?client=5585900000000')).status, 404);
    assert.equal((await call(caio.cookie, 'PUT', '/api/activities/a_naoexiste1234', { expectedVersion: 1 })).status, 404);
    assert.equal(auditLines().length, before, 'id inventado não vira linha de auditoria');
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'x', dealId: biaDeal.id })).status, 404, 'negócio que ela não vê');
    assert.equal((await call(lia.cookie, 'GET', `/api/activities?client=${CAIO_CLIENT}`)).status, 404);
    assert.equal((await json(await call(bia.cookie, 'GET', `/api/activities?client=${ANA}`))).activities.length, 2, 'quem vê o negócio vê o cliente');
    assert.equal((await json(await call(owner, 'GET', '/api/activities'))).activities.length, 2, 'administrador vê tudo');
  });

  test('regras: responsável conclui; quem não é autor nem responsável não conclui; dados só autor ou admin; versão', async () => {
    const own = await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'task', title: 'Só da Lia' });
    const liaTask = (await json(own)).activity;
    assert.equal((await call(bia.cookie, 'PUT', `/api/activities/${liaTask.id}`, { expectedVersion: 1, done: true })).status, 403, 'nem autora nem responsável');
    const done = await call(bia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 1, done: true });
    assert.equal(done.status, 200, 'responsável conclui');
    const after = (await json(done)).activity;
    assert.deepEqual([after.version, after.doneBy, after.overdue], [2, bia.id, false]);
    assert.equal(auditLines().filter(l => l.action === 'activities.update' && l.phase === 'outcome').pop().details.done, true);
    assert.equal((await call(bia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 2, fields: { title: 'Outro' } })).status, 403, 'responsável não edita os dados');
    const stale = await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 1, done: false });
    assert.equal(stale.status, 409);
    assert.equal((await json(stale)).activity.version, 2);
    const edited = await json(await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 2, done: false, fields: { title: 'Enviar edital' }, assigneeId: lia.id }));
    assert.deepEqual([edited.activity.doneAt, edited.activity.title, edited.activity.assigneeId], [null, 'Enviar edital', lia.id]);
    assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 3, assigneeId: 'conta-inexistente' })).status, 400);
    assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 3, assigneeId: null })).status, 400, 'tirar o responsável é recusado');
    assert.equal((await json(await call(lia.cookie, 'GET', `/api/activities?client=${ANA}`))).activities.find(a => a.id === task.id).version, 3, 'nada mudou');
    assert.equal((await call(owner, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 3, fields: { dueAt: '2099-01-01T12:00:00.000Z' } })).status, 200, 'administrador edita');
    assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${note.id}`, { expectedVersion: 1, done: true })).status, 400, 'nota não se conclui');
  });

  test('nota: autor ou admin edita e exclui; outra pessoa não; tarefa não é excluída', async () => {
    assert.equal((await call(bia.cookie, 'PUT', `/api/activities/${note.id}`, { expectedVersion: 1, fields: { body: 'x' } })).status, 403);
    assert.equal((await call(bia.cookie, 'DELETE', `/api/activities/${note.id}`, { expectedVersion: 1 })).status, 403);
    assert.equal((await call(lia.cookie, 'DELETE', `/api/activities/${note.id}`, {})).status, 400, 'sem expectedVersion');
    assert.equal((await call(lia.cookie, 'DELETE', `/api/activities/${task.id}`, { expectedVersion: 4 })).status, 400, 'tarefa não é excluída');
    const edited = await json(await call(lia.cookie, 'PUT', `/api/activities/${note.id}`, { expectedVersion: 1, fields: { body: 'Prefere manhã' } }));
    assert.equal(edited.activity.version, 2);
    assert.equal((await call(lia.cookie, 'DELETE', `/api/activities/${note.id}`, { expectedVersion: 1 })).status, 409);
    assert.equal((await call(lia.cookie, 'DELETE', `/api/activities/${note.id}`, { expectedVersion: 2 })).status, 200);
    assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${note.id}`, { expectedVersion: 2 })).status, 404);
    assert.ok(auditLines().some(l => l.action === 'activities.delete' && l.phase === 'outcome' && l.target.id === note.id));
  });

  test('auditoria indisponível: 503 e nada é gravado', async () => {
    const before = fs.readFileSync(file(), 'utf8');
    await withAuditBlocked(async () => {
      assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/activities`, { kind: 'note', title: 'não pode' })).status, 503);
      assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 4, done: true })).status, 503);
      assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/cadence`, {})).status, 503);
    });
    assert.equal(fs.readFileSync(file(), 'utf8'), before);
  });

  test('cadência: 5 tarefas com prazo e responsável; segunda em andamento = 409; concluída, pode de novo', async () => {
    const res = await call(lia.cookie, 'POST', `/api/clients/${ANA}/cadence`, { start: '2026-12-10T12:00:00.000Z', dealId: liaDeal.id });
    assert.equal(res.status, 201);
    const created = (await json(res)).activities;
    assert.deepEqual(created.map(a => a.cadenceStep), ['T0', 'D+1', 'D+3', 'D+5', 'D+7']);
    assert.equal(created[4].dueAt, '2026-12-17T12:00:00.000Z');
    assert.ok(created.every(a => a.assigneeId === lia.id && a.dealId === liaDeal.id));
    assert.ok(auditLines().some(l => l.action === 'activities.cadence' && l.phase === 'outcome' && l.target.id === ANA));
    const again = await call(lia.cookie, 'POST', `/api/clients/${ANA}/cadence`, { dealId: liaDeal.id });
    assert.equal((await json(again)).code, 'cadence_open');
    assert.equal(again.status, 409);
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/cadence`, { start: '2026-12-10' })).status, 400);
    for (const item of created) assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${item.id}`, { expectedVersion: 1, done: true })).status, 200);
    assert.equal((await call(lia.cookie, 'POST', `/api/clients/${ANA}/cadence`, { dealId: liaDeal.id })).status, 201);
    const list = (await json(await call(lia.cookie, 'GET', `/api/activities?client=${ANA}`))).activities;
    const open = list.filter(a => a.kind === 'task' && !a.doneAt);
    assert.deepEqual(list.slice(0, open.length).map(a => a.id), open.map(a => a.id), 'pendentes primeiro');
  });

  test('sobrevive ao reinício; arquivo corrompido impede a partida', async () => {
    const before = (await json(await call(owner, 'GET', '/api/activities'))).activities;
    assert.equal(readActivitiesFile(file()).length, before.length);
    await srv.stop();
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    assert.deepEqual((await json(await call(owner, 'GET', '/api/activities'))).activities.map(a => a.id), before.map(a => a.id));
    await srv.stop();
    const saved = fs.readFileSync(file(), 'utf8');
    const broken = JSON.parse(saved);
    broken.activities[0].kind = 'lembrete';
    fs.writeFileSync(file(), JSON.stringify(broken));
    await assert.rejects(() => startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } }), /corrompido/);
    fs.writeFileSync(file(), saved, { mode: 0o600 });
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
  });
});
