// Pipeline de negócios (PR 3 do novo layout): regras da tela, sem navegador.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { changedFields, courseOptions, EMPTY_DEAL_FORM, EMPTY_FILTERS, fieldsOf, filterDeals, formOf, fromLocalInput, groupByStage, nextStepText, ownerLabel, toLocalInput } from '../src/ui/deals-view.ts';
import { DEAL_STAGES, isDealStage, normalizeLegacyStage } from '../src/domain/deals.ts';

const deal = (over = {}) => ({
  id: 'd_' + Math.random().toString(36).slice(2, 12), name: 'Ana Souza', phone: '5585999990001', email: 'ana@exemplo.test', course: 'Gastronomia',
  origin: 'whatsapp', campaign: null, objective: null, availability: null, admissionType: null, nextStep: null, nextStepAt: null,
  conversationId: null, stage: 'novo_lead', ownerId: 'lia', version: 1, createdAt: '2026-12-10T10:00:00.000Z', updatedAt: '2026-12-10T10:00:00.000Z',
  stageHistory: [{ stage: 'novo_lead', at: '2026-12-10T10:00:00.000Z', by: 'lia' }], ...over
});

describe('pipeline: agrupar e filtrar', () => {
  test('8 etapas comerciais genéricas na ordem do funil, mais recente primeiro', () => {
    const a = deal({ updatedAt: '2026-12-10T10:00:00.000Z' });
    const b = deal({ name: 'Bruno', updatedAt: '2026-12-10T12:00:00.000Z' });
    const c = deal({ name: 'Caio', stage: 'ganho' });
    const columns = groupByStage([a, b, c], DEAL_STAGES);
    assert.deepEqual(columns.map(col => col.stage.label), DEAL_STAGES.map(s => s.label));
    assert.equal(columns.length, 8);
    assert.deepEqual(columns[0].deals.map(d => d.name), ['Bruno', 'Ana Souza']);
    assert.deepEqual(columns[6].deals.map(d => d.name), ['Caio']);
    assert.deepEqual(columns[7].deals.map(d => d.name), []);
  });

  test('busca sem acento e por telefone; filtros de responsável, origem e produto/serviço', () => {
    const list = [deal(), deal({ name: 'João', course: 'Moda', origin: 'site', ownerId: null, phone: '5585988887777' }), deal({ name: 'Bia', ownerId: 'outra', course: 'gastronomia' })];
    assert.deepEqual(filterDeals(list, { ...EMPTY_FILTERS, text: 'joao' }, 'lia').map(d => d.name), ['João']);
    assert.deepEqual(filterDeals(list, { ...EMPTY_FILTERS, text: '8888' }, 'lia').map(d => d.name), ['João']);
    assert.deepEqual(filterDeals(list, { ...EMPTY_FILTERS, owner: 'mine' }, 'lia').map(d => d.name), ['Ana Souza']);
    assert.deepEqual(filterDeals(list, { ...EMPTY_FILTERS, owner: 'none' }, 'lia').map(d => d.name), ['João']);
    assert.deepEqual(filterDeals(list, { ...EMPTY_FILTERS, origin: 'site' }, 'lia').map(d => d.name), ['João']);
    assert.deepEqual(filterDeals(list, { ...EMPTY_FILTERS, course: 'Gastronomia' }, 'lia').map(d => d.name), ['Ana Souza', 'Bia']);
    assert.deepEqual(courseOptions(list), ['Gastronomia', 'Moda']);
  });

  test('responsável e próximo passo atrasado', () => {
    assert.equal(ownerLabel('lia', 'lia'), 'Você');
    assert.equal(ownerLabel(null, 'lia'), 'Sem responsável');
    assert.equal(ownerLabel('outra', 'lia'), 'Outro atendente');
    assert.equal(nextStepText(deal()), null);
    const late = nextStepText(deal({ nextStep: 'Ligar', nextStepAt: '2026-12-01T12:00:00.000Z' }), new Date('2026-12-10T00:00:00Z'));
    assert.equal(late.late, true);
    assert.match(late.text, /^Ligar · \d{2}\/12/);
    assert.equal(nextStepText(deal({ nextStep: 'Ligar' })).late, false);
  });
});

describe('pipeline: formulário', () => {
  test('datetime-local ida e volta; vazio vira null', () => {
    const iso = '2026-12-11T16:30:00.000Z';
    assert.equal(fromLocalInput(toLocalInput(iso)), iso);
    assert.equal(fromLocalInput(''), null);
    assert.equal(toLocalInput(null), '');
  });

  test('cadastro: texto vazio vira null; nome e origem vão como estão', () => {
    const body = fieldsOf({ ...EMPTY_DEAL_FORM, name: ' Ana ', course: '  ', origin: 'site' });
    assert.equal(body.name, 'Ana');
    assert.equal(body.course, null);
    assert.equal(body.origin, 'site');
    assert.equal(body.nextStepAt, null);
  });

  test('edição manda só o que mudou', () => {
    const d = deal({ nextStepAt: '2026-12-11T16:30:00.000Z', nextStep: 'Ligar' });
    const form = formOf(d);
    assert.deepEqual(changedFields(d, form), {});
    assert.deepEqual(changedFields(d, { ...form, course: 'Moda', objective: '' }), { course: 'Moda' });
    assert.deepEqual(changedFields(d, { ...form, nextStepAt: '' }), { nextStepAt: null });
  });

  test('a tela usa as rotas de negócios com expectedVersion e o menu leva Negócios ao Pipeline', () => {
    const source = fs.readFileSync('src/ui/DealsPipeline.tsx', 'utf8');
    assert.match(source, /\/api\/deals\/\$\{encodeURIComponent\(deal\.id\)\}\/stage/);
    assert.equal(source.split('expectedVersion').length - 1, 2, 'etapa e edição mandam a versão');
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(app, /activeModule === 'businesses' \? <DealsPipeline user=\{user\}\/>/);
    assert.match(app, /activeModule === 'kanban' \? <section className="kanban-page">/);
  });
});


describe('pipeline: compatibilidade com negócios antigos', () => {
  test('converte etapas antigas para equivalentes comerciais genéricos', () => {
    assert.equal(normalizeLegacyStage('lead_recebido'), 'novo_lead');
    assert.equal(normalizeLegacyStage('contato_realizado'), 'contato_inicial');
    assert.equal(normalizeLegacyStage('interesse_qualificado'), 'qualificacao');
    assert.equal(normalizeLegacyStage('inscricao_iniciada'), 'proposta');
    assert.equal(normalizeLegacyStage('inscricao_concluida'), 'negociacao');
    assert.equal(normalizeLegacyStage('selecao_aprovacao'), 'decisao');
    assert.equal(normalizeLegacyStage('matricula_confirmada'), 'ganho');
    assert.equal(normalizeLegacyStage('perdido'), 'perdido');
  });
});


describe('integração cliente e negócio', () => {
  test('ficha do cliente encaminha nome e telefone para novo negócio pré-preenchido', () => {
    const client = fs.readFileSync('src/ui/ClientDetail.tsx', 'utf8');
    assert.match(client, /onCreateDeal\\(\\{ name, phone: client\\.phone \\|\\| '' \\}\\)/);
    assert.match(client, /Novo negócio/);
    const app = fs.readFileSync('src/App.tsx', 'utf8');
    assert.match(app, /initialDealPrefill=\\{dealPrefill\\}/);
    assert.match(app, /setDealPrefill\\(prefill\\); navigateModule\\('businesses'\\)/);
    const pipeline = fs.readFileSync('src/ui/DealsPipeline.tsx', 'utf8');
    assert.match(pipeline, /name: initialDealPrefill\\.name, phone: initialDealPrefill\\.phone/);
    assert.match(pipeline, /setEditing\\(\\{ mode: 'new' \\}\\)/);
  });
});

describe('dashboard comercial', () => {
  test('exibe oportunidades, ganhos, perdas, conversão e tarefas atrasadas', () => {
    const source = fs.readFileSync(new URL('../src/ui/CommercialDashboard.tsx', import.meta.url), 'utf8');
    assert.match(source, /Negócios ganhos/);
    assert.match(source, /Negócios perdidos/);
    assert.match(source, /metrics\.lost/);
    assert.match(source, /Conversão acumulada/);
    assert.match(source, /Tarefas atrasadas/);
    assert.match(source, /XCircle/);
  });
});

describe('pipeline: etapas configuráveis', () => {
  test('aceita identificadores de etapas personalizadas e recusa formatos inválidos', () => {
    assert.equal(isDealStage('demo_agendada'), true);
    assert.equal(isDealStage('novo-lead'), false);
    assert.equal(isDealStage('1etapa'), false);
    assert.equal(isDealStage(''), false);
  });

  test('interface oferece gerenciamento de etapas apenas quando o servidor autoriza', () => {
    const source = fs.readFileSync(new URL('../src/ui/DealsPipeline.tsx', import.meta.url), 'utf8');
    assert.match(source, /data\.canManageStages === true/);
    assert.match(source, /canManageStages && <button[^>]*Gerenciar etapas/);
    assert.match(source, /api\('\/api\/admin\/pipeline-stages'/);
    assert.match(source, /Arquivar/);
    assert.match(source, /Adicionar etapa/);
  });
});
