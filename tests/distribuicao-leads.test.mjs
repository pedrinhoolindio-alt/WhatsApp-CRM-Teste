// Distribuição de leads (automática com limite ou manual), fila só na Caixa de entrada com
// vários atendentes e aviso na tela de tempo estourado (pedido do Pedro, 11/12).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { autoAssignedRecord, openLoadByUser, pickAttendant, planDistribution, queueOnlyInInbox, validateDistributionSetting } from '../src/domain/lead-distribution.ts';
import { readDistributionFile } from '../src/crm/routes/distribution.ts';
import { formatWait, popupAlerts, pruneAcknowledged, REMIND_MS } from '../src/ui/sla-popup.ts';

const auto = (max = 3) => ({ mode: 'auto', maxConcurrent: max });
const cand = (id, extra = {}) => ({ id, name: id.toUpperCase(), setting: auto(), online: true, load: 0, lastAssignedAt: null, ...extra });

describe('regras de distribuição (puras)', () => {
  test('validação: modo e limite de 1 a 50', () => {
    assert.deepEqual(validateDistributionSetting({ mode: 'auto', maxConcurrent: 4 }), { ok: true, value: { mode: 'auto', maxConcurrent: 4 } });
    assert.deepEqual(validateDistributionSetting({ mode: 'manual' }).value, { mode: 'manual', maxConcurrent: 5 });
    for (const bad of [null, [], {}, { mode: 'robo' }, { mode: 'auto' }, { mode: 'auto', maxConcurrent: 0 }, { mode: 'auto', maxConcurrent: 51 }, { mode: 'auto', maxConcurrent: 2.5 }, { mode: 'auto', maxConcurrent: '3' }]) {
      assert.equal(validateDistributionSetting(bad).ok, false, JSON.stringify(bad));
    }
  });

  test('vai para quem tem menos atendimentos; empate = quem recebeu há mais tempo', () => {
    assert.equal(pickAttendant([cand('a', { load: 2 }), cand('b', { load: 1 })]).id, 'b');
    assert.equal(pickAttendant([cand('a', { lastAssignedAt: '2026-12-11T10:00:00.000Z' }), cand('b', { lastAssignedAt: '2026-12-11T09:00:00.000Z' })]).id, 'b');
  });

  test('não entrega para manual, desconectado ou quem chegou no limite', () => {
    assert.equal(pickAttendant([cand('a', { setting: { mode: 'manual', maxConcurrent: 5 } }), cand('b', { online: false }), cand('c', { load: 3 })]), null);
  });

  test('plano: do lead mais antigo ao mais novo, respeitando o limite de cada um', () => {
    const queue = [
      { conversationId: 'c3', queuedAt: '2026-12-11T10:03:00.000Z' },
      { conversationId: 'c1', queuedAt: '2026-12-11T10:01:00.000Z' },
      { conversationId: 'c2', queuedAt: '2026-12-11T10:02:00.000Z' },
      { conversationId: 'c4', queuedAt: '2026-12-11T10:04:00.000Z' }
    ];
    const plan = planDistribution(queue, [cand('a', { setting: auto(1) }), cand('b', { setting: auto(2), load: 1 })], '2026-12-11T10:05:00.000Z');
    assert.deepEqual(plan.map(p => [p.conversationId, p.userId]), [['c1', 'a'], ['c2', 'b']]);
  });

  test('carga conta só em atendimento e aguardando cliente', () => {
    const load = openLoadByUser([{ assignedTo: 'a', status: 'in_progress' }, { assignedTo: 'a', status: 'waiting' }, { assignedTo: 'a', status: 'closed' }, { assignedTo: null, status: 'queue' }]);
    assert.equal(load.get('a'), 2);
  });

  test('entrega automática: em atendimento, versão sobe e evento "assigned" sem ator humano', () => {
    const record = { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue', statusVersion: 0, serviceEvents: [{ type: 'queue_entered', at: '2026-12-11T10:00:00.000Z', actorId: null, assignedTo: null }] };
    const next = autoAssignedRecord(record, { id: 'u1', name: 'Ana' }, '2026-12-11T10:01:00.000Z');
    assert.equal(next.status, 'in_progress');
    assert.equal(next.assignedTo, 'u1');
    assert.equal(next.statusVersion, 1);
    assert.deepEqual(next.serviceEvents.at(-1), { type: 'assigned', at: '2026-12-11T10:01:00.000Z', actorId: null, assignedTo: 'u1' });
  });

  test('com mais de um atendente, lead novo fica só na Caixa de entrada', () => {
    assert.equal(queueOnlyInInbox(1), false);
    assert.equal(queueOnlyInInbox(2), true);
  });

  test('arquivo inválido falha fechado', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-dist-'));
    const file = path.join(dir, 'distribution.json');
    assert.deepEqual(readDistributionFile(file), {});
    fs.writeFileSync(file, JSON.stringify({ version: 1, users: { u_1: { mode: 'auto', maxConcurrent: 99 } } }));
    assert.throws(() => readDistributionFile(file));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('aviso de tempo estourado (puro)', () => {
  const breach = { conversationId: 'c1', indicator: 'noReply', level: 'breach', elapsedSeconds: 1200, thresholdSeconds: 900 };
  const attention = { conversationId: 'c2', indicator: 'tme', level: 'attention', elapsedSeconds: 400, thresholdSeconds: 300 };
  test('só estouro aparece; "Ciente" esconde por 5 min e depois volta', () => {
    const now = Date.parse('2026-12-11T12:00:00.000Z');
    assert.deepEqual(popupAlerts([breach, attention], {}, now).map(a => a.conversationId), ['c1']);
    assert.deepEqual(popupAlerts([breach], { 'c1:noReply': now - 1000 }, now), []);
    assert.equal(popupAlerts([breach], { 'c1:noReply': now - REMIND_MS }, now).length, 1);
  });
  test('alerta resolvido esquece a marca (novo estouro avisa de novo)', () => {
    assert.deepEqual(pruneAcknowledged([], { 'c1:noReply': 1 }), {});
    assert.deepEqual(pruneAcknowledged([breach], { 'c1:noReply': 1 }), { 'c1:noReply': 1 });
  });
  test('tempo legível', () => {
    assert.equal(formatWait(900), '15 min');
    assert.equal(formatWait(3900), '1 h 05 min');
  });
});

describe('distribuição no servidor real', () => {
  let srv, workDir, owner, agent, agentId;
  const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  async function login(email, password) {
    const res = await call('', 'POST', '/api/auth/login', { email, password });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  }
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-dist-srv-'));
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    const created = await call(owner, 'POST', '/api/admin/users', { email: 'bia@exemplo.test', name: 'Bia', permissions: ['queue.view', 'queue.claim'], confirmPassword: TEST_OWNER.password });
    const body = await json(created);
    agentId = body.user.id;
    const temp = await login('bia@exemplo.test', body.temporaryPassword);
    const changed = await call(temp, 'POST', '/api/auth/change-password', { currentPassword: body.temporaryPassword, newPassword: 'Ipe-Amarelo-Floresce-2027' });
    agent = changed.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('política da fila: administrador + 1 atendente = lead só na Caixa de entrada', async () => {
    const res = await call(agent, 'GET', '/api/queue/policy');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { attendants: 2, queueOnlyInInbox: true });
    assert.equal((await call('', 'GET', '/api/queue/policy')).status, 401);
  });

  test('só o administrador configura; valor inválido = 400; salvo, auditado e persistido', async () => {
    assert.equal((await call(agent, 'GET', '/api/admin/distribution')).status, 403);
    assert.equal((await call(agent, 'PUT', `/api/admin/distribution/${agentId}`, auto(2))).status, 403);
    assert.equal((await call(owner, 'PUT', `/api/admin/distribution/${agentId}`, auto(0))).status, 400);
    assert.equal((await call(owner, 'PUT', '/api/admin/distribution/u_0000000000000000', auto(2))).status, 404);
    const saved = await call(owner, 'PUT', `/api/admin/distribution/${agentId}`, auto(2));
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).setting, auto(2));
    const listed = await json(await call(owner, 'GET', '/api/admin/distribution'));
    assert.deepEqual(listed.users[agentId], auto(2));
    const onDisk = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'distribution.json'), 'utf8'));
    assert.deepEqual(onDisk.users[agentId], auto(2));
    const audit = fs.readdirSync(path.join(srv.dataDir, 'audit')).map(f => fs.readFileSync(path.join(srv.dataDir, 'audit', f), 'utf8')).join('');
    assert.match(audit, /distribution\.update/);
  });

  test('venda concluída: produto e preço obrigatórios, negócio vai à etapa final e preço fica fora da auditoria', async () => {
    const created = await json(await call(owner, 'POST', '/api/deals', { name: 'Carla', origin: 'whatsapp' }));
    const id = created.deal.id;
    assert.equal((await call(owner, 'POST', `/api/deals/${id}/sale`, { product: '', priceCents: 1000, expectedVersion: 1 })).status, 400);
    assert.equal((await call(owner, 'POST', `/api/deals/${id}/sale`, { product: 'Gastronomia', priceCents: 0, expectedVersion: 1 })).status, 400);
    assert.equal((await call(owner, 'POST', `/api/deals/${id}/sale`, { product: 'Gastronomia', priceCents: 125000, expectedVersion: 9 })).status, 409);
    assert.equal((await call(agent, 'POST', `/api/deals/${id}/sale`, { product: 'Gastronomia', priceCents: 125000, expectedVersion: 1 })).status, 404);
    const sold = await call(owner, 'POST', `/api/deals/${id}/sale`, { product: 'Gastronomia', priceCents: 125000, expectedVersion: 1 });
    assert.equal(sold.status, 200);
    const { deal } = await sold.json();
    assert.equal(deal.stage, 'matricula_confirmada');
    assert.equal(deal.sale.product, 'Gastronomia');
    assert.equal(deal.sale.priceCents, 125000);
    const audit = fs.readdirSync(path.join(srv.dataDir, 'audit')).map(f => fs.readFileSync(path.join(srv.dataDir, 'audit', f), 'utf8')).join('');
    assert.match(audit, /deals\.sale/);
    assert.equal(audit.includes('125000'), false);
  });
});

describe('finalizar atendimento (puro)', async () => {
  const { parsePriceBRL, dealForConversation } = await import('../src/ui/finish-dialog.ts');
  const { validateSaleInput, isStoredDeal } = await import('../src/domain/deals.ts');
  test('preço em reais vira centavos; inválido = null', () => {
    assert.equal(parsePriceBRL('1.250,00'), 125000);
    assert.equal(parsePriceBRL('R$ 990,5'), 99050);
    assert.equal(parsePriceBRL('990'), 99000);
    assert.equal(parsePriceBRL('990.50'), 99050);
    for (const bad of ['', '0', '0,00', 'abc', '-10', '1,2,3', '10000000,01']) assert.equal(parsePriceBRL(bad), null, bad);
  });
  test('venda exige produto e preço inteiro em centavos', () => {
    assert.equal(validateSaleInput({ product: 'Gastronomia', priceCents: 125000 }).ok, true);
    assert.equal(validateSaleInput({ product: '', priceCents: 1 }).ok, false);
    assert.equal(validateSaleInput({ product: 'X', priceCents: 0 }).ok, false);
    assert.equal(validateSaleInput({ product: 'X', priceCents: 1.5 }).ok, false);
  });
  test('negócio gravado com venda continua válido; venda quebrada falha fechado', () => {
    const at = '2026-12-11T12:00:00.000Z';
    const deal = { id: 'd_abcdefgh12', name: 'Ana', phone: null, email: null, course: null, origin: 'whatsapp', campaign: null, objective: null, availability: null, admissionType: null, nextStep: null, nextStepAt: null, conversationId: 'c1', stage: 'matricula_confirmada', ownerId: 'u1', version: 2, createdAt: at, createdBy: 'u1', updatedAt: at, stageHistory: [{ stage: 'matricula_confirmada', at, by: 'u1' }] };
    assert.equal(isStoredDeal(deal), true);
    assert.equal(isStoredDeal({ ...deal, sale: { product: 'Gastronomia', priceCents: 125000, at, by: 'u1' } }), true);
    assert.equal(isStoredDeal({ ...deal, sale: { product: 'Gastronomia', priceCents: -1, at, by: 'u1' } }), false);
  });
  test('acha o negócio pela conversa ou pelo telefone', () => {
    const deals = [{ id: 'a', version: 1, stage: 'lead_recebido', conversationId: 'x', phone: '5585999990000' }, { id: 'b', version: 1, stage: 'lead_recebido', conversationId: 'c1', phone: null }];
    assert.equal(dealForConversation(deals, 'c1', '').id, 'b');
    assert.equal(dealForConversation(deals, 'zz', '+55 85 99999-0000').id, 'a');
    assert.equal(dealForConversation(deals, 'zz', ''), null);
  });
});
