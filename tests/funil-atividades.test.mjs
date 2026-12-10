// Atividades do funil (PR 5 do novo layout): tarefas de follow-up, notas e cadência T0–D+7.
// Dados fictícios; servidor real com contas de teste.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { CADENCE, cadenceTasks, changedActivityFields, isStoredActivity, validateActivityPatch, validateNewActivity } from '../src/domain/activities.ts';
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

  test('registro do arquivo: nota não pode estar feita; passo de cadência só em tarefa', () => {
    const base = { id: 'a_abcdefghijkl', dealId: 'd_abcdefghijkl', kind: 'task', title: 'Ligar', body: null, dueAt: null, cadenceStep: null, doneAt: null, doneBy: null, version: 1, createdAt: '2026-12-10T10:00:00.000Z', createdBy: 'lia', updatedAt: '2026-12-10T10:00:00.000Z' };
    assert.equal(isStoredActivity(base), true);
    assert.equal(isStoredActivity({ ...base, kind: 'note', doneAt: '2026-12-10T11:00:00.000Z', doneBy: 'lia' }), false);
    assert.equal(isStoredActivity({ ...base, kind: 'note', cadenceStep: 'T0' }), false);
    assert.equal(isStoredActivity({ ...base, doneAt: '2026-12-10T11:00:00.000Z', doneBy: null }), false);
    assert.equal(isStoredActivity({ ...base, cadenceStep: 'D+2' }), false);
  });
});

describe('atividades: rotas no servidor real', () => {
  let srv, workDir, owner, lia, bia;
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
  const auditLines = () => {
    const dir = path.join(workDir, 'data', 'audit');
    return fs.existsSync(dir) ? fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))) : [];
  };

  let liaDeal, biaDeal;
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-atividades-'));
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    lia = await account('lia@exemplo.test', 'Lia', ['queue.view'], 'Ipe-Amarelo-Floresce-2027');
    bia = await account('bia@exemplo.test', 'Bia', ['deals.view_all'], 'Caju-Maduro-No-Quintal-2027');
    liaDeal = (await json(await call(lia.cookie, 'POST', '/api/deals', { name: 'Ana Souza', origin: 'whatsapp' }))).deal;
    biaDeal = (await json(await call(bia.cookie, 'POST', '/api/deals', { name: 'Caio', origin: 'site' }))).deal;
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

  let task;
  test('dona do negócio cria tarefa e nota; auditoria sem título nem texto; arquivo 0600', async () => {
    const res = await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/activities`, { kind: 'task', title: 'Enviar edital secreto', dueAt: '2026-12-11T12:00:00.000Z' });
    assert.equal(res.status, 201);
    task = (await json(res)).activity;
    assert.match(task.id, /^a_/);
    assert.equal(task.dealId, liaDeal.id);
    assert.equal(task.doneAt, null);
    const note = await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/activities`, { kind: 'note', title: 'Ligação', body: 'Prefere noite' });
    assert.equal(note.status, 201);
    assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
    const lines = auditLines().filter(l => l.action === 'activities.create');
    assert.ok(lines.some(l => l.phase === 'outcome' && l.result === 'ok' && l.target.type === 'activity'));
    assert.equal(JSON.stringify(lines).includes('secreto') || JSON.stringify(lines).includes('Prefere'), false);
    assert.equal((await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/activities`, { kind: 'lembrete', title: 'x' })).status, 400);
    assert.equal((await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/activities`, { kind: 'note', title: 'x', dueAt: '2026-12-11T12:00:00.000Z' })).status, 400);
  });

  test('alcance: negócio de outra pessoa = 404 auditado; quem só vê todos lê mas não registra (403)', async () => {
    const hidden = await call(lia.cookie, 'POST', `/api/deals/${biaDeal.id}/activities`, { kind: 'task', title: 'x' });
    assert.equal(hidden.status, 404);
    assert.ok(auditLines().some(l => l.action === 'access.denied' && l.target.id === biaDeal.id));
    assert.equal((await call(lia.cookie, 'GET', `/api/activities?dealId=${biaDeal.id}`)).status, 404);
    assert.equal((await call(lia.cookie, 'PUT', `/api/activities/a_naoexiste1234`, { expectedVersion: 1 })).status, 404);
    const seen = await json(await call(bia.cookie, 'GET', `/api/activities?dealId=${liaDeal.id}`));
    assert.equal(seen.activities.length, 2);
    assert.equal((await call(bia.cookie, 'POST', `/api/deals/${liaDeal.id}/activities`, { kind: 'note', title: 'x' })).status, 403);
    assert.equal((await call(bia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 1, done: true })).status, 403);
    const own = await json(await call(lia.cookie, 'GET', '/api/activities'));
    assert.ok(own.activities.every(a => a.dealId === liaDeal.id), 'Lia não vê atividades do negócio da Bia');
  });

  test('concluir e reabrir com versão; versão velha = 409; nota não vira feita', async () => {
    const done = await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 1, done: true });
    assert.equal(done.status, 200);
    const after = (await json(done)).activity;
    assert.equal(after.version, 2);
    assert.ok(after.doneAt);
    assert.equal(after.doneBy, lia.id);
    const line = auditLines().filter(l => l.action === 'activities.update' && l.phase === 'outcome').pop();
    assert.equal(line.details.done, true);
    const stale = await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 1, done: false });
    assert.equal(stale.status, 409);
    assert.equal((await json(stale)).activity.version, 2);
    const reopened = await json(await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 2, done: false, fields: { title: 'Enviar edital' } }));
    assert.equal(reopened.activity.doneAt, null);
    assert.equal(reopened.activity.title, 'Enviar edital');
    const notes = (await json(await call(lia.cookie, 'GET', `/api/activities?dealId=${liaDeal.id}`))).activities.filter(a => a.kind === 'note');
    assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${notes[0].id}`, { expectedVersion: 1, done: true })).status, 400);
    const same = await json(await call(lia.cookie, 'PUT', `/api/activities/${task.id}`, { expectedVersion: 3, fields: { title: 'Enviar edital' } }));
    assert.equal(same.unchanged, true);
  });

  test('cadência: 5 tarefas com prazo; segunda cadência aberta = 409; depois de concluir, pode de novo', async () => {
    const res = await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/cadence`, { start: '2026-12-10T12:00:00.000Z' });
    assert.equal(res.status, 201);
    const created = (await json(res)).activities;
    assert.deepEqual(created.map(a => a.cadenceStep), ['T0', 'D+1', 'D+3', 'D+5', 'D+7']);
    assert.equal(created[4].dueAt, '2026-12-17T12:00:00.000Z');
    assert.ok(auditLines().some(l => l.action === 'activities.cadence' && l.phase === 'outcome' && l.target.id === liaDeal.id));
    const again = await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/cadence`, {});
    assert.equal(again.status, 409);
    assert.equal((await json(again)).code, 'cadence_open');
    assert.equal((await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/cadence`, { start: '2026-12-10' })).status, 400);
    for (const item of created) assert.equal((await call(lia.cookie, 'PUT', `/api/activities/${item.id}`, { expectedVersion: 1, done: true })).status, 200);
    assert.equal((await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/cadence`, {})).status, 201);
    const list = (await json(await call(lia.cookie, 'GET', `/api/activities?dealId=${liaDeal.id}`))).activities;
    const openTasks = list.filter(a => a.kind === 'task' && !a.doneAt);
    assert.deepEqual(list.slice(0, openTasks.length).map(a => a.id), openTasks.map(a => a.id), 'tarefas abertas primeiro');
  });

  test('o arquivo volta na partida; arquivo corrompido impede a partida', async () => {
    const before = (await json(await call(owner, 'GET', '/api/activities'))).activities;
    assert.equal(readActivitiesFile(file()).length, before.length);
    await srv.stop();
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    assert.deepEqual((await json(await call(owner, 'GET', '/api/activities'))).activities, before);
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
