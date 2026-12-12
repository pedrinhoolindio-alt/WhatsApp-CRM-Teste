// Negócios e oportunidades do funil comercial genérico.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, json } from './helpers/server.mjs';
import { OWNER_ENV, TEST_OWNER } from './helpers/owner.mjs';
import { DEAL_STAGES, DEAL_ORIGINS, validateNewDeal, validateDealPatch, changedDealFields, isStoredDeal } from '../src/domain/deals.ts';
import { canCreateDeal, canEditDeal, canSetDealOwner, canViewDeal, normalizePermissions, userActor } from '../src/domain/access-contract.ts';
import { readDealsFile } from '../src/crm/routes/deals.ts';
import { createBackup, verifyBackup, restoreBackup } from '../src/ops/data-backup.ts';

const NO_TOTP = { CRM_OWNER_EMAIL: OWNER_ENV.CRM_OWNER_EMAIL, CRM_OWNER_NAME: OWNER_ENV.CRM_OWNER_NAME, CRM_OWNER_PASSWORD_HASH: OWNER_ENV.CRM_OWNER_PASSWORD_HASH };
const ADMIN = { kind: 'admin', id: 'owner' };

describe('funil: regras puras', () => {
  test('as etapas padrão do funil comercial genérico, na ordem', () => {
    assert.deepEqual(DEAL_STAGES.map(s => s.label), [
      'Novo lead', 'Contato inicial', 'Qualificação', 'Proposta enviada',
      'Em negociação', 'Aguardando decisão', 'Ganho', 'Perdido'
    ]);
    assert.ok(DEAL_ORIGINS.some(o => o.id === 'whatsapp'));
    assert.ok(DEAL_ORIGINS.some(o => o.id === 'meta_lead_ads'));
  });

  test('cadastro: nome e origem obrigatórios, campos normalizados, extras ignorados', () => {
    const ok = validateNewDeal({ name: '  Ana  Souza ', origin: 'instagram', phone: '+55 (85) 99999-0001', email: 'Ana@Exemplo.TEST', nextStepAt: '2026-12-11T13:00:00-03:00', valor: 999 });
    assert.equal(ok.ok, true);
    assert.equal(ok.value.name, 'Ana  Souza');
    assert.equal(ok.value.phone, '5585999990001');
    assert.equal(ok.value.email, 'ana@exemplo.test');
    assert.equal(ok.value.nextStepAt, '2026-12-11T16:00:00.000Z');
    assert.equal(ok.value.course, null);
    assert.equal('valor' in ok.value, false, 'sem valor em reais');
    for (const [name, input] of Object.entries({
      'sem nome': { origin: 'site' },
      'nome em branco': { name: '   ', origin: 'site' },
      'sem origem': { name: 'Ana' },
      'origem desconhecida': { name: 'Ana', origin: 'tiktok' },
      'telefone curto': { name: 'Ana', origin: 'site', phone: '1234' },
      'e-mail sem domínio': { name: 'Ana', origin: 'site', email: 'ana@' },
      'data sem fuso': { name: 'Ana', origin: 'site', nextStepAt: '2026-12-11T13:00' },
      'nome longo': { name: 'x'.repeat(121), origin: 'site' },
      'curso não é texto': { name: 'Ana', origin: 'site', course: 7 }
    })) assert.equal(validateNewDeal(input).ok, false, name);
    assert.equal(validateNewDeal(null).ok, false);
    assert.equal(validateNewDeal([]).ok, false);
  });

  test('edição: só os campos enviados; mudança real vira lista de nomes', () => {
    const base = validateNewDeal({ name: 'Ana', origin: 'site', course: 'Gastronomia' }).value;
    const patch = validateDealPatch({ course: 'Gastronomia', nextStep: 'Ligar amanhã' });
    assert.equal(patch.ok, true);
    assert.deepEqual(Object.keys(patch.value).sort(), ['course', 'nextStep']);
    assert.deepEqual(changedDealFields(base, patch.value), ['nextStep']);
    assert.equal(validateDealPatch({ name: '' }).ok, false, 'nome não pode ser apagado');
  });

  test('permissões: os próprios sempre; os de outros com as caixas; inativa não acessa nada', () => {
    const mine = { ownerId: 'lia' };
    const other = { ownerId: 'bia' };
    const nobody = { ownerId: null };
    const lia = userActor('lia', []);
    assert.equal(canCreateDeal(lia), true);
    assert.deepEqual([canViewDeal(lia, mine), canViewDeal(lia, other), canViewDeal(lia, nobody)], [true, false, false]);
    assert.deepEqual([canEditDeal(lia, mine), canEditDeal(lia, other)], [true, false]);
    assert.equal(canSetDealOwner(lia, 'lia', 'bia'), false);
    assert.equal(canSetDealOwner(lia, 'lia', 'lia'), true);
    const viewer = userActor('vi', ['deals.view_all']);
    assert.deepEqual([canViewDeal(viewer, other), canViewDeal(viewer, nobody), canEditDeal(viewer, other)], [true, true, false]);
    const manager = userActor('ma', ['deals.view_all', 'deals.manage']);
    assert.deepEqual([canEditDeal(manager, other), canSetDealOwner(manager, 'bia', null)], [true, true]);
    assert.throws(() => normalizePermissions(['deals.manage']), /exige/);
    const off = userActor('lia', ['deals.view_all', 'deals.manage'], false);
    assert.deepEqual([canCreateDeal(off), canViewDeal(off, mine), canEditDeal(off, mine)], [false, false, false]);
    assert.deepEqual([canViewDeal(ADMIN, other), canEditDeal(ADMIN, nobody)], [true, true]);
  });
});

describe('funil: rotas no servidor real', () => {
  let srv, workDir, owner, lia, bia;
  const file = () => path.join(workDir, 'data', 'deals.json');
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

  before(async () => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-funil-'));
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    lia = await account('lia@exemplo.test', 'Lia', ['queue.view'], 'Ipe-Amarelo-Floresce-2027');
    bia = await account('bia@exemplo.test', 'Bia', ['deals.view_all'], 'Caju-Maduro-No-Quintal-2027');
  });
  after(async () => {
    await srv?.stop();
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  test('sem arquivo: lista vazia com as etapas e as origens; ler não cria o arquivo', async () => {
    const res = await call(owner, 'GET', '/api/deals');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = await json(res);
    assert.deepEqual(body.deals, []);
    assert.equal(body.stages.length, 8);
    assert.equal(fs.existsSync(file()), false);
  });

  test('configuração do funil: somente administrador altera; mudança é persistida e auditada', async () => {
    const current = await json(await call(owner, 'GET', '/api/deals'));
    const renamed = current.stages.map(stage => stage.id === 'novo_lead' ? { ...stage, label: 'Entrada de oportunidades' } : stage);
    const denied = await call(lia.cookie, 'PUT', '/api/admin/pipeline-stages', { stages: renamed });
    assert.equal(denied.status, 403, 'atendente não configura o funil');
    const saved = await call(owner, 'PUT', '/api/admin/pipeline-stages', { stages: renamed });
    assert.equal(saved.status, 200);
    const after = await json(await call(owner, 'GET', '/api/deals'));
    assert.equal(after.stages[0].label, 'Entrada de oportunidades');
    const audit = auditLines().filter(line => line.action === 'pipeline_stages.update' && line.phase === 'outcome').pop();
    assert.equal(audit.result, 'ok');
    assert.ok(audit.details.stageIdsBefore.includes('novo_lead'));
    assert.ok(audit.details.stageIdsAfter.includes('novo_lead'));
    const restored = await call(owner, 'PUT', '/api/admin/pipeline-stages', { stages: current.stages });
    assert.equal(restored.status, 200, 'restaura a configuração original do teste');
    assert.equal((await json(await call(owner, 'GET', '/api/deals'))).stages[0].label, 'Novo lead');
  });

  let liaDeal;
  test('atendente cria: fica com ela, na primeira etapa, auditado e gravado 0600', async () => {
    const res = await call(lia.cookie, 'POST', '/api/deals', { name: 'Ana Souza', origin: 'whatsapp', course: 'Gastronomia', objective: 'Mudar de área' });
    assert.equal(res.status, 201);
    liaDeal = (await json(res)).deal;
    assert.match(liaDeal.id, /^d_/);
    assert.equal(liaDeal.stage, 'novo_lead');
    assert.equal(liaDeal.version, 1);
    assert.equal(liaDeal.stageHistory.length, 1);
    assert.ok(liaDeal.ownerId);
    assert.equal(fs.statSync(file()).mode & 0o777, 0o600);
    assert.ok(auditLines().some(l => l.action === 'deals.create' && l.result === 'ok' && l.target.type === 'deal'));
    assert.equal((await call(lia.cookie, 'POST', '/api/deals', { name: 'Outro', origin: 'site', ownerId: null })).status, 403, 'sem deals.manage não deixa sem responsável');
    assert.equal((await call(lia.cookie, 'POST', '/api/deals', { name: 'Outro', origin: 'site', stage: 'fase_x' })).status, 400);
    assert.equal((await call(lia.cookie, 'POST', '/api/deals', { origin: 'site' })).status, 400);
  });

  test('visibilidade: dona vê; quem vê todos vê; sem a caixa não vê; fora do alcance = 404 auditado', async () => {
    const own = await json(await call(lia.cookie, 'GET', '/api/deals'));
    assert.deepEqual(own.deals.map(d => d.id), [liaDeal.id]);
    const all = await json(await call(bia.cookie, 'GET', '/api/deals'));
    assert.deepEqual(all.deals.map(d => d.id), [liaDeal.id]);
    const created = await json(await call(owner, 'POST', '/api/deals', { name: 'Caio', origin: 'telefone', ownerId: null }));
    assert.equal(created.deal.ownerId, null);
    assert.deepEqual((await json(await call(lia.cookie, 'GET', '/api/deals'))).deals.map(d => d.id), [liaDeal.id], 'sem responsável só para quem vê todos');
    const hidden = await call(lia.cookie, 'POST', `/api/deals/${created.deal.id}/stage`, { stage: 'contato_inicial', expectedVersion: 1 });
    assert.equal(hidden.status, 404);
    assert.ok(auditLines().some(l => l.action === 'access.denied' && l.target.id === created.deal.id));
    assert.equal((await call(lia.cookie, 'PUT', '/api/deals/d_naoexiste123', { expectedVersion: 1, fields: {} })).status, 404);
  });

  test('ver sem editar: quem só vê todos recebe 403 ao editar negócio de outra pessoa', async () => {
    assert.equal((await call(bia.cookie, 'POST', `/api/deals/${liaDeal.id}/stage`, { stage: 'contato_realizado', expectedVersion: 1 })).status, 403);
    assert.equal((await call(bia.cookie, 'PUT', `/api/deals/${liaDeal.id}`, { expectedVersion: 1, fields: { course: 'Moda' } })).status, 403);
  });

  test('etapa: muda com a versão certa, guarda o histórico; versão velha = 409 sem gravar', async () => {
    const moved = await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/stage`, { stage: 'contato_realizado', expectedVersion: 1 });
    assert.equal(moved.status, 200);
    const deal = (await json(moved)).deal;
    assert.equal(deal.stage, 'contato_inicial');
    assert.equal(deal.version, 2);
    assert.deepEqual(deal.stageHistory.map(h => h.stage), ['novo_lead', 'contato_inicial']);
    const stale = await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/stage`, { stage: 'qualificacao', expectedVersion: 1 });
    assert.equal(stale.status, 409);
    assert.equal((await json(stale)).deal.version, 2);
    assert.equal((await call(lia.cookie, 'POST', `/api/deals/${liaDeal.id}/stage`, { stage: 'contato_realizado' })).status, 400, 'sem expectedVersion');
    const line = auditLines().find(l => l.action === 'deals.stage' && l.phase === 'outcome');
    assert.deepEqual([line.details.stageBefore, line.details.stageAfter], ['novo_lead', 'contato_inicial']);
    liaDeal = deal;
  });

  test('edição: grava só o que mudou; auditoria com os nomes dos campos, sem os valores', async () => {
    const same = await json(await call(lia.cookie, 'PUT', `/api/deals/${liaDeal.id}`, { expectedVersion: 2, fields: { course: 'Gastronomia' } }));
    assert.equal(same.unchanged, true);
    const res = await call(lia.cookie, 'PUT', `/api/deals/${liaDeal.id}`, { expectedVersion: 2, fields: { nextStep: 'Enviar edital', admissionType: 'ENEM' } });
    assert.equal(res.status, 200);
    const deal = (await json(res)).deal;
    assert.equal(deal.version, 3);
    assert.equal(deal.nextStep, 'Enviar edital');
    const line = auditLines().filter(l => l.action === 'deals.update' && l.phase === 'outcome').pop();
    assert.deepEqual(line.details.changed.sort(), ['admissionType', 'nextStep']);
    assert.equal(JSON.stringify(line).includes('Enviar edital'), false);
    assert.equal((await call(lia.cookie, 'PUT', `/api/deals/${liaDeal.id}`, { expectedVersion: 3, ownerId: bia.id })).status, 403, 'sem deals.manage não passa adiante');
    liaDeal = deal;
  });

  test('administrador distribui para conta ativa; id inexistente = 400', async () => {
    assert.equal((await call(owner, 'PUT', `/api/deals/${liaDeal.id}`, { expectedVersion: 3, ownerId: 'conta-que-nao-existe' })).status, 400);
    const res = await call(owner, 'PUT', `/api/deals/${liaDeal.id}`, { expectedVersion: 3, ownerId: bia.id });
    assert.equal(res.status, 200);
    assert.equal((await json(res)).deal.ownerId, bia.id);
    assert.deepEqual((await json(await call(lia.cookie, 'GET', '/api/deals'))).deals, [], 'saiu da lista da Lia');
  });

  test('o arquivo é lido de volta na partida; arquivo corrompido impede a partida', async () => {
    const before = await json(await call(owner, 'GET', '/api/deals'));
    assert.equal(readDealsFile(file()).length, before.deals.length);
    for (const deal of readDealsFile(file())) assert.equal(isStoredDeal(deal), true);
    await srv.stop();
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    assert.deepEqual((await json(await call(owner, 'GET', '/api/deals'))).deals, before.deals);
    await srv.stop();
    const saved = fs.readFileSync(file(), 'utf8');
    const broken = JSON.parse(saved);
    broken.deals[0].stage = 'Fase inválida';
    fs.writeFileSync(file(), JSON.stringify(broken));
    await assert.rejects(() => startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } }), /corrompido/);
    fs.writeFileSync(file(), saved, { mode: 0o600 });
    srv = await startServer({ workDir, env: { NODE_ENV: 'test', ...NO_TOTP } });
  });

  test('backup de data/: deals.json entra, é conferido e volta igual numa restauração', async () => {
    owner = await login(TEST_OWNER.email, TEST_OWNER.password);
    const before = await json(await call(owner, 'GET', '/api/deals'));
    assert.ok(before.deals.length >= 2);
    const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-funil-backup-'));
    const restoredWork = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-funil-restaurado-'));
    let restoredSrv;
    try {
      const backupDir = path.join(backupRoot, 'copia');
      const manifest = createBackup({ dataDir: path.join(workDir, 'data'), target: backupDir });
      const entry = manifest.files.find(f => f.path === 'deals.json');
      assert.ok(entry, 'deals.json está no manifest');
      assert.equal(entry.size, fs.statSync(file()).size);
      assert.deepEqual(verifyBackup(backupDir).problems, []);
      restoreBackup({ backupDir, dataDir: path.join(restoredWork, 'data') });
      assert.equal(fs.readFileSync(path.join(restoredWork, 'data', 'deals.json'), 'utf8'), fs.readFileSync(file(), 'utf8'));
      restoredSrv = await startServer({ workDir: restoredWork, env: { NODE_ENV: 'test', ...NO_TOTP } });
      const res = await fetch(restoredSrv.base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: TEST_OWNER.email, password: TEST_OWNER.password }) });
      assert.equal(res.status, 200);
      const cookie = res.headers.get('set-cookie').split(';')[0];
      const after = await json(await fetch(restoredSrv.base + '/api/deals', { headers: { cookie } }));
      assert.deepEqual(after.deals, before.deals, 'o servidor restaurado lê os mesmos negócios');
    } finally {
      await restoredSrv?.stop();
      fs.rmSync(backupRoot, { recursive: true, force: true });
      fs.rmSync(restoredWork, { recursive: true, force: true });
    }
  });
});
