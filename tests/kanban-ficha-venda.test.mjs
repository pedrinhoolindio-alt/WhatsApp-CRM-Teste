// 14/12 (Pedro): quadro só com atendimentos em aberto, ficha do cliente com atendimentos
// anteriores e venda (produto + valor) vinculada ao atendimento para o faturamento.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { boardStages } from '../src/ui/kanban.ts';
import { serviceCycles } from '../src/domain/service-timeline.ts';
import { validateSaleInput, isStoredDeal } from '../src/domain/deals.ts';
import { revenueOf } from '../src/ui/deals-view.ts';
import { parsePriceBRL, formatBRL, dealForConversation } from '../src/ui/finish-dialog.ts';

describe('quadro de atendimentos', () => {
  test('quadro ativo não tem a coluna Finalizado; a consulta mostra só ela', () => {
    assert.deepEqual(boardStages('ativos').map(s => s.id), ['novo', 'andamento', 'aguardando']);
    assert.deepEqual(boardStages('finalizados').map(s => s.id), ['finalizado']);
  });
});

describe('ficha do cliente: atendimentos anteriores', () => {
  test('agrupa em ciclos, mais recente primeiro, sem duplicar atendente', () => {
    const cycles = serviceCycles([
      { type: 'queue_entered', at: '2026-12-01T10:00:00Z', actorId: null, assignedTo: null },
      { type: 'claimed', at: '2026-12-01T10:05:00Z', actorId: 'lia', assignedTo: 'lia' },
      { type: 'assigned', at: '2026-12-01T10:20:00Z', actorId: 'owner', assignedTo: 'bia' },
      { type: 'closed', at: '2026-12-01T11:00:00Z', actorId: 'bia', assignedTo: 'bia' },
      { type: 'queue_entered', at: '2026-12-10T09:00:00Z', actorId: null, assignedTo: null },
      { type: 'claimed', at: '2026-12-10T09:01:00Z', actorId: 'lia', assignedTo: 'lia' }
    ], 'matriculado');
    assert.equal(cycles.length, 2);
    assert.deepEqual(cycles[0], { openedAt: '2026-12-10T09:00:00Z', attendantIds: ['lia'], closedAt: null, closeReason: null });
    assert.deepEqual(cycles[1].attendantIds, ['lia', 'bia']);
    assert.equal(cycles[1].closedAt, '2026-12-01T11:00:00Z');
    assert.equal(cycles[1].closeReason, null, 'motivo só vale para o último ciclo, se encerrado');
  });
  test('último ciclo encerrado recebe o motivo; sem eventos = lista vazia', () => {
    const cycles = serviceCycles([
      { type: 'queue_entered', at: '2026-12-01T10:00:00Z', actorId: null, assignedTo: null },
      { type: 'closed', at: '2026-12-01T11:00:00Z', actorId: 'owner', assignedTo: null }
    ], 'sem_interesse');
    assert.equal(cycles[0].closeReason, 'sem_interesse');
    assert.deepEqual(serviceCycles(undefined), []);
  });
});

describe('venda vinculada ao atendimento', () => {
  test('validação do produto e do preço em centavos', () => {
    assert.deepEqual(validateSaleInput({ product: ' Gastronomia ', priceCents: 125000 }), { ok: true, value: { product: 'Gastronomia', priceCents: 125000 } });
    assert.equal(validateSaleInput({ product: '', priceCents: 1 }).ok, false);
    assert.equal(validateSaleInput({ product: 'X', priceCents: 0 }).ok, false);
    assert.equal(validateSaleInput({ product: 'X', priceCents: 1.5 }).ok, false);
    assert.equal(parsePriceBRL('1.250,00'), 125000);
    assert.equal(parsePriceBRL('abc'), null);
    assert.match(formatBRL(125000), /1\.250,00/);
  });
  test('faturamento soma só os negócios com venda; negócio do atendimento pela conversa ou telefone', () => {
    const deals = [{ id: 'a', sale: { product: 'A', priceCents: 1000 } }, { id: 'b' }, { id: 'c', sale: { product: 'C', priceCents: 2550 } }];
    assert.deepEqual(revenueOf(deals), { count: 2, cents: 3550 });
    const list = [{ id: 'x', version: 1, stage: 's', conversationId: null, phone: '5585999990000' }, { id: 'y', version: 1, stage: 's', conversationId: 'c1', phone: null }];
    assert.equal(dealForConversation(list, 'c1', '')?.id, 'y');
    assert.equal(dealForConversation(list, 'c9', '+55 85 99999-0000')?.id, 'x');
  });
});

describe('rotas no servidor real', () => {
  let srv, workDir, owner;
  const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
  const call = (cookie, method, route, body) => fetch(srv.base + route, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-venda-'));
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    const res = await call('', 'POST', '/api/auth/login', { email: TEST_OWNER.email, password: TEST_OWNER.password });
    assert.equal(res.status, 200);
    owner = res.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('registrar venda: grava produto e valor, vai à última etapa, auditada; versão velha = 409', async () => {
    const created = await json(await call(owner, 'POST', '/api/deals', { name: 'Ana', origin: 'whatsapp', course: 'Gastronomia' }));
    const deal = created.deal;
    assert.equal((await call(owner, 'POST', `/api/deals/${deal.id}/sale`, { product: 'Gastronomia', priceCents: 0, expectedVersion: deal.version })).status, 400);
    const res = await call(owner, 'POST', `/api/deals/${deal.id}/sale`, { product: 'Gastronomia', priceCents: 125000, expectedVersion: deal.version });
    assert.equal(res.status, 200);
    const sold = (await json(res)).deal;
    assert.equal(sold.sale.priceCents, 125000);
    assert.equal(sold.stage, 'matricula_confirmada');
    assert.equal(isStoredDeal(sold), true);
    assert.equal((await call(owner, 'POST', `/api/deals/${deal.id}/sale`, { product: 'Outro', priceCents: 1, expectedVersion: deal.version })).status, 409);
    const listed = (await json(await call(owner, 'GET', '/api/deals'))).deals.find(d => d.id === deal.id);
    assert.equal(listed.sale.product, 'Gastronomia');
    const audit = path.join(workDir, 'data', 'audit');
    const lines = fs.readdirSync(audit).flatMap(f => fs.readFileSync(path.join(audit, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)));
    assert.ok(lines.some(l => l.action === 'deals.sale' && l.result === 'ok'));
  });

  test('produtos para a venda e histórico/foto de conversa inexistente', async () => {
    const products = await call(owner, 'GET', '/api/products');
    assert.equal(products.status, 200);
    assert.deepEqual((await json(products)).products, []);
    assert.equal((await call('', 'GET', '/api/products')).status, 401);
    assert.equal((await call(owner, 'GET', '/api/conversations/nao-existe/service-history')).status, 404);
    assert.equal((await call(owner, 'GET', '/api/conversations/nao-existe/photo/image')).status, 404);
  });
});
