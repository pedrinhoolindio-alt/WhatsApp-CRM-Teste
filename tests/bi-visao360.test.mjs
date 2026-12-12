// BI da Visão 360 (PR #108, seção 21): regras de cálculo, cruzamento, comparação e a rota de
// análise por IA. Só dados fictícios.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import {
  KPI_CATALOG, kpiById, computeKpi, compareKpi, crossTable, periodRange, previousRange, firstResponseMinutes,
  confirmedAt, formatValue, formatDelta, insights, parseSavedReports, weeklySeries
} from '../src/ui/bi-engine.ts';
import { sampleBiData } from '../src/ui/bi-sample.ts';
import { copilotRoutes } from '../src/ai/routes.ts';
import { createCopilotService, AiDisabledError } from '../src/ai/service.ts';

const NOW = new Date('2026-12-11T15:00:00.000Z');
const day = 86400000;
const iso = daysAgo => new Date(NOW.getTime() - daysAgo * day).toISOString();
const deal = (over = {}) => ({ id: 'd' + Math.random().toString(36).slice(2), name: 'Pessoa Fictícia', course: 'Curso X', origin: 'site', stage: 'lead_recebido', ownerId: 'a1', createdAt: iso(3), updatedAt: iso(3), stageHistory: [], ...over });
const base = (over = {}) => ({ deals: [], activities: [], conversations: [], stages: [{ id: 'lead_recebido', label: 'Lead recebido' }, { id: 'matricula_confirmada', label: 'Matrícula confirmada' }], origins: [{ id: 'site', label: 'Site' }, { id: 'instagram', label: 'Instagram' }], members: [{ id: 'a1', name: 'Atendente 1' }, { id: 'a2', name: 'Atendente 2' }], ...over });

describe('catálogo de KPIs', () => {
  test('todo KPI declara fórmula, versão, fonte, unidade e dimensões', () => {
    const ids = new Set();
    for (const kpi of KPI_CATALOG) {
      assert.ok(kpi.id && !ids.has(kpi.id), kpi.id); ids.add(kpi.id);
      assert.ok(kpi.formula.length > 20, kpi.id);
      assert.ok(Number.isInteger(kpi.version) && kpi.version >= 1);
      assert.ok(['deals', 'activities', 'conversations'].includes(kpi.source));
      assert.ok(['count', 'percent', 'minutes'].includes(kpi.unit));
      assert.ok(kpi.dims.length >= 1);
      if (kpi.snapshot) assert.ok(!kpi.dims.includes('month'), `${kpi.id}: posição atual não tem mês`);
    }
  });
});

describe('cálculo', () => {
  const range = periodRange('30d', NOW);
  test('leads e conversão contam só o período; detalhe reconcilia com o agregado', () => {
    const data = base({ deals: [
      deal({ createdAt: iso(2), stage: 'matricula_confirmada', stageHistory: [{ stage: 'matricula_confirmada', at: iso(1) }] }),
      deal({ createdAt: iso(5) }), deal({ createdAt: iso(10) }), deal({ createdAt: iso(40) })
    ] });
    const leads = computeKpi(kpiById('leads'), data, range, {}, NOW);
    assert.equal(leads.value, 3);
    assert.equal(leads.rows.length, 3);
    const conv = computeKpi(kpiById('conversao'), data, range, {}, NOW);
    assert.equal(conv.numerator, 1); assert.equal(conv.denominator, 3);
    assert.equal(Math.round(conv.value * 10) / 10, 33.3);
    assert.equal(formatValue(conv.kpi, conv.value), '33,3%');
  });
  test('matrícula usa a data em que entrou na etapa, não a criação', () => {
    const d = deal({ createdAt: iso(60), stage: 'matricula_confirmada', stageHistory: [{ stage: 'lead_recebido', at: iso(60) }, { stage: 'matricula_confirmada', at: iso(4) }] });
    assert.equal(confirmedAt(d), iso(4));
    assert.equal(computeKpi(kpiById('matriculas'), base({ deals: [d] }), range, {}, NOW).value, 1);
  });
  test('sem dados: taxa e média ficam indisponíveis, nunca zero inventado', () => {
    assert.equal(computeKpi(kpiById('conversao'), base(), range, {}, NOW).value, null);
    assert.equal(computeKpi(kpiById('primeira_resposta'), base(), range, {}, NOW).value, null);
    assert.equal(formatValue(kpiById('conversao'), null), 'Indisponível');
  });
  test('filtro que não se aplica à fonte devolve "não se aplica"', () => {
    const r = computeKpi(kpiById('tarefas_atrasadas'), base(), range, { course: 'Curso X' }, NOW);
    assert.equal(r.value, null);
    assert.match(r.notApplicable, /curso/);
  });
  test('1ª resposta corrida e útil usam claim e resposta confirmada pelo CRM', () => {
    const conversation = {
      id: 'chat-sla', name: 'Cliente fictício', assignedTo: 'a1', status: 'closed',
      messages: [{ fromMe: false, at: '2026-12-09T18:00:00.000Z' }],
      serviceEvents: [
        { type: 'queue_entered', at: '2026-12-09T18:30:00.000Z' },
        { type: 'claimed', at: '2026-12-09T19:00:00.000Z' },
        { type: 'closed', at: '2026-12-10T14:00:00.000Z' }
      ],
      firstReplyAt: '2026-12-10T13:00:00.000Z'
    };
    const settings = {
      timezone: 'America/Fortaleza',
      businessHours: {
        days: [{ day: 3, start: '08:00', end: '17:00' }, { day: 4, start: '08:00', end: '17:00' }],
        holidays: []
      },
      thresholds: {
        tme: { attention: 5, breach: 15 }, tpr: { attention: 2, breach: 5 },
        tma: { attention: 30, breach: 60 }, noReply: { attention: 5, breach: 15 }
      }
    };
    const data = base({ conversations: [conversation], slaSettings: settings });
    const range = periodRange('30d', NOW);
    const elapsed = computeKpi(kpiById('primeira_resposta'), data, range, {}, NOW);
    const useful = computeKpi(kpiById('primeira_resposta_util'), data, range, {}, NOW);
    assert.equal(elapsed.value, 1080, '18 horas corridas entre claim e primeira resposta');
    assert.equal(useful.value, 180, '3 horas úteis: 1h na quarta e 2h na quinta');
    assert.equal(elapsed.rows[0].at, '2026-12-09T19:00:00.000Z', 'o período usa o início do atendimento');
    assert.equal(useful.rows[0].num, 180);
  });
  test('1ª resposta não infere resposta por fromMe nem cria marco para histórico sem claim', () => {
    const data = base({ conversations: [{
      id: 'legacy', name: 'Histórico antigo', messages: [
        { fromMe: false, at: '2026-12-09T10:00:00.000Z' },
        { fromMe: true, at: '2026-12-09T10:01:00.000Z' }
      ]
    }] });
    assert.equal(computeKpi(kpiById('primeira_resposta'), data, periodRange('30d', NOW), {}, NOW).value, null);
    assert.equal(computeKpi(kpiById('primeira_resposta_util'), data, periodRange('30d', NOW), {}, NOW).value, null);
  });
  test('1ª resposta: minutos entre a 1ª mensagem do cliente e a 1ª resposta depois dela', () => {
    const t0 = NOW.getTime() - 2 * day;
    assert.equal(firstResponseMinutes([{ fromMe: true, at: new Date(t0 - 60000).toISOString() }, { fromMe: false, at: new Date(t0).toISOString() }, { fromMe: true, at: new Date(t0 + 15 * 60000).toISOString() }]), 15);
    assert.equal(firstResponseMinutes([{ fromMe: false, at: new Date(t0).toISOString() }]), null);
    assert.equal(firstResponseMinutes([{ fromMe: false }]), null);
  });
  test('tarefas: atrasadas são posição atual; no prazo compara conclusão com o vencimento', () => {
    const acts = [
      { id: 't1', kind: 'task', dueAt: iso(3), doneAt: iso(4), assigneeId: 'a1' },
      { id: 't2', kind: 'task', dueAt: iso(3), doneAt: iso(1), assigneeId: 'a1' },
      { id: 't3', kind: 'task', dueAt: iso(2), doneAt: null, assigneeId: 'a2' },
      { id: 'n1', kind: 'note', dueAt: null, doneAt: null }
    ];
    const data = base({ activities: acts });
    assert.equal(computeKpi(kpiById('tarefas_atrasadas'), data, range, {}, NOW).value, 1);
    const prazo = computeKpi(kpiById('tarefas_prazo'), data, range, {}, NOW);
    assert.equal(prazo.numerator, 1); assert.equal(prazo.denominator, 3);
  });
});

describe('comparação e cruzamento', () => {
  test('período anterior tem a mesma duração e fica logo antes', () => {
    const r = periodRange('7d', NOW);
    const p = previousRange(r);
    assert.equal(p.end, r.start);
    assert.equal(p.end - p.start, r.end - r.start);
    assert.equal(periodRange('tudo', NOW), null);
  });
  test('variação indica melhor/pior conforme a direção boa do KPI', () => {
    const data = base({ deals: [deal({ createdAt: iso(2) }), deal({ createdAt: iso(3) }), deal({ createdAt: iso(9) })] });
    const d = compareKpi(kpiById('leads'), data, periodRange('7d', NOW), {}, NOW);
    assert.equal(d.current, 2); assert.equal(d.previous, 1); assert.equal(d.trend, 'up'); assert.equal(d.good, true);
    assert.equal(formatDelta(kpiById('leads'), d), '+100% vs. período anterior');
  });
  test('escolher KPIs A, B e E deixando C de fora; colunas não cruzáveis são sinalizadas', () => {
    const data = sampleBiData(NOW);
    const picked = ['leads', 'matriculas', 'tarefas_concluidas'].map(kpiById);
    const t = crossTable(picked, 'course', data, periodRange('90d', NOW), {}, NOW);
    assert.deepEqual(t.columns.map(c => c.kpi.id), ['leads', 'matriculas', 'tarefas_concluidas']);
    assert.ok(!t.columns.some(c => c.kpi.id === 'conversao'));
    assert.equal(t.columns[2].cells, null);
    assert.ok(t.warnings.some(w => /não pode ser cruzado/.test(w)));
    const byOwner = crossTable(picked, 'owner', data, periodRange('90d', NOW), {}, NOW);
    assert.ok(byOwner.columns.every(c => c.cells));
    assert.ok(byOwner.warnings.some(w => /fontes diferentes/.test(w)));
    // Soma das linhas de um KPI de contagem = total.
    const leads = t.columns[0];
    const sum = Object.values(leads.cells).reduce((a, c) => a + c.value, 0);
    assert.equal(sum, leads.total.value);
  });
  test('série semanal tem 8 semanas e reconcilia com o total do período coberto', () => {
    const data = sampleBiData(NOW);
    const s = weeklySeries(kpiById('leads'), data, {}, NOW);
    assert.equal(s.length, 8);
    const total = s.reduce((a, w) => a + w.result.value, 0);
    const range = { start: s[0].start, end: NOW.getTime() + 1 };
    assert.equal(total, computeKpi(kpiById('leads'), data, range, {}, NOW).value);
  });
  test('leitura automática não usa bases pequenas', () => {
    const data = base({ deals: [deal({ createdAt: iso(2) }), deal({ createdAt: iso(9) })] });
    assert.equal(insights(data, periodRange('7d', NOW), {}, NOW).filter(i => i.kpiId === 'leads').length, 0);
  });
  test('dados fictícios são determinísticos e marcados como fictícios', () => {
    const a = sampleBiData(NOW), b = sampleBiData(NOW);
    assert.deepEqual(a.deals.slice(0, 5), b.deals.slice(0, 5));
    assert.ok(a.deals.every(d => /Fictício/.test(d.name)));
    assert.ok(a.members.every(m => /Fictíci/.test(m.name)));
  });
  test('relatórios salvos: ignora formato inválido e KPIs desconhecidos', () => {
    assert.deepEqual(parseSavedReports('lixo'), []);
    const list = parseSavedReports(JSON.stringify([{ id: 'r1', name: 'Meu', kpis: ['leads', 'inexistente'], dim: 'owner', period: '30d', filters: {}, view: 'table', contract: 1 }, { id: 'x' }]));
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].kpis, ['leads']);
  });
});

describe('rota de análise por IA do relatório', () => {
  const ctx = { memberName: id => ({ a1: 'Atendente Um' })[id], courseExists: name => name === 'Curso X' };
  async function serve({ canView = true, service, audit } = {}) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.crmUser = { id: 'u1', role: 'user', active: true }; next(); });
    app.use(copilotRoutes({ conversations: new Map(), access: { access: () => 'none' }, service, getUser: req => req.crmUser, canViewReports: () => canView, reportContext: ctx, audit }));
    const server = createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/api/ai/report-analysis`;
    const post = body => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { post, close: () => new Promise(r => server.close(r)) };
  }
  const seen = [];
  const okService = { suggest: async () => ({}), analyzeReport: async input => { seen.push(input); return { text: 'RESUMO: ok', provider: 'ollama', model: 'm', createdAt: NOW.toISOString() }; } };
  const valid = (over = {}) => ({ period: '30d', sample: false, filters: [], kpis: [{ id: 'leads', value: 10, previous: 8 }, { id: 'conversao', value: 20, previous: 25, numerator: 2, denominator: 10 }], ...over });

  test('sem reports.view: 403 e o provedor não é chamado', async () => {
    let called = false;
    const s = await serve({ canView: false, service: { ...okService, analyzeReport: async () => { called = true; } } });
    try { assert.equal((await s.post({ purpose: 'screen', report: valid() })).status, 403); assert.equal(called, false); } finally { await s.close(); }
  });
  test('texto livre, campos extras e identificadores são recusados (nada chega ao provedor)', async () => {
    seen.length = 0;
    const s = await serve({ service: okService });
    try {
      const bad = [
        { purpose: 'screen', report: 'Cliente Ana Souza, telefone 85999990001' },
        { purpose: 'screen', report: valid(), fallback: 'texto' },
        { purpose: 'screen', report: { ...valid(), notes: 'ana@exemplo.com' } },
        { purpose: 'screen', report: valid({ kpis: [{ id: 'leads', value: 'Ana Souza', previous: 1 }] }) },
        { purpose: 'screen', report: valid({ kpis: [{ id: 'leads', value: 1, previous: 1, label: 'Ana' }] }) },
        { purpose: 'screen', report: valid({ kpis: [{ id: 'inventado', value: 1, previous: 1 }] }) },
        { purpose: 'screen', report: valid({ breakdown: { dim: 'owner', rows: [{ key: 'Ana Souza 85999990001', values: { leads: 1 } }] } }) },
        { purpose: 'screen', report: valid({ breakdown: { dim: 'course', rows: [{ key: 'ana@exemplo.com', values: { leads: 1 } }] } }) },
        { purpose: 'screen', report: valid({ breakdown: { dim: 'channel', rows: [] } }) },
        { purpose: 'screen', report: valid({ breakdown: { dim: 'owner', rows: [{ key: 'a1', values: { leads: 1 }, nome: 'x' }] } }) },
        { purpose: 'screen', report: valid({ breakdown: { dim: 'owner', rows: [{ key: 'a1', values: { tarefas_atrasadas: 1 } }] } }) },
        { purpose: 'outro', report: valid() }
      ];
      for (const body of bad) assert.equal((await s.post(body)).status, 400, JSON.stringify(body).slice(0, 120));
      assert.equal(seen.length, 0);
    } finally { await s.close(); }
  });
  test('agregados válidos: o servidor monta o texto com rótulos próprios', async () => {
    seen.length = 0;
    const s = await serve({ service: okService });
    try {
      const r = await s.post({ purpose: 'screen', report: valid({ breakdown: { dim: 'owner', rows: [{ key: 'a1', values: { leads: 6, conversao: 33.3 } }, { key: '(sem responsável)', values: { leads: 4, conversao: null } }] } }) });
      assert.equal(r.status, 200);
      assert.match((await r.json()).analysis.text, /RESUMO/);
      assert.equal(seen.length, 1);
      assert.match(seen[0].report, /Leads recebidos: 10/);
      assert.match(seen[0].report, /Atendente Um: Leads 6; Conversão 33,3%/);
      assert.match(seen[0].report, /Sem responsável/);
      assert.doesNotMatch(seen[0].report, /a1/);
    } finally { await s.close(); }
  });
  test('IA desligada: 200 com análise por regras montada no servidor', async () => {
    const s = await serve({ service: { suggest: async () => ({}), analyzeReport: async () => { throw new AiDisabledError(); } } });
    try {
      const r = await s.post({ purpose: 'screen', report: valid() });
      assert.equal(r.status, 200);
      const a = (await r.json()).analysis;
      assert.equal(a.provider, 'regras'); assert.equal(a.model, 'ia-desligada');
      assert.match(a.text, /RESUMO: No período, entraram 10 leads/);
    } finally { await s.close(); }
  });
  test('PDF e análise ficam na auditoria, sem números nem nomes; sem auditoria, 503 e nada é gerado', async () => {
    const lines = [];
    const audit = { intent: input => { lines.push({ phase: 'intent', ...input }); return 'r1'; }, outcome: (_id, input) => lines.push({ phase: 'outcome', ...input }), denied() {} };
    const s = await serve({ service: okService, audit });
    try {
      assert.equal((await s.post({ purpose: 'pdf', report: valid() })).status, 200);
      assert.equal(lines[0].action, 'reports.export_pdf');
      assert.deepEqual(lines[0].details.kpis, ['leads', 'conversao']);
      assert.equal(lines[1].result, 'ok');
      assert.doesNotMatch(JSON.stringify(lines), /"value"|10,|Atendente/);
    } finally { await s.close(); }
    seen.length = 0;
    const { AuditUnavailableError } = await import('../src/ops/audit-log.ts');
    const broken = await serve({ service: okService, audit: { intent: () => { throw new AuditUnavailableError(); }, outcome() {}, denied() {} } });
    try { assert.equal((await broken.post({ purpose: 'pdf', report: valid() })).status, 503); assert.equal(seen.length, 0); } finally { await broken.close(); }
  });
  test('serviço: modo demonstração devolve o texto por regras sem chamar provedor', async () => {
    let called = false;
    const provider = name => ({ name, model: 'm', isAvailable: async () => { called = true; return true; }, generate: async () => 'x' });
    const svc = createCopilotService({ config: { enabled: true, demoMode: true, mode: 'auto', gemini: { enabled: false } }, providers: { ollama: provider('ollama'), gemini: provider('gemini') } });
    const a = await svc.analyzeReport({ report: 'r', fallback: 'TEXTO POR REGRAS' });
    assert.equal(a.provider, 'demo'); assert.equal(a.text, 'TEXTO POR REGRAS'); assert.equal(called, false);
  });
  test('serviço: IA ligada manda o relatório ao provedor com a instrução de analista', async () => {
    let seen;
    const provider = { name: 'ollama', model: 'llama', isAvailable: async () => true, generate: async req => { seen = req; return 'RESUMO: tudo certo'; } };
    const svc = createCopilotService({ config: { enabled: true, demoMode: false, mode: 'ollama', gemini: { enabled: false } }, providers: { ollama: provider, gemini: provider } });
    const a = await svc.analyzeReport({ report: 'Leads: 10', fallback: 'x' });
    assert.equal(a.provider, 'ollama');
    assert.match(seen.systemInstruction, /Use SOMENTE os números/);
    assert.equal(seen.messages[0].content, 'Leads: 10');
  });
});
