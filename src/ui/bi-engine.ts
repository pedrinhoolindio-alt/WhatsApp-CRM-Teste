// BI da Visão 360 (PR #108, seção 21): catálogo versionado de KPIs + cálculo por período,
// filtros, cruzamento por dimensão, comparação com o período anterior e detalhamento até o
// registro. Funções puras, sem estado e sem E/S: a tela entrega os dados que o servidor já
// filtrou pelas permissões de quem consulta (/api/deals, /api/activities, conversas da sessão).
//
// Regras do documento seguidas aqui:
// - todo número tem fórmula, versão, fonte e unidade (21.3);
// - KPI que não pode ser cruzado ou filtrado por uma dimensão diz "não se aplica" em vez de
//   inventar valor (21.4);
// - sem dados suficientes o valor é null ("indisponível"), nunca estimativa (21.3);
// - a soma do detalhe reconcilia com o agregado: o agregado é calculado a partir das mesmas
//   linhas que o detalhe mostra (21.7).

export type BiStageChange = { stage: string; at: string };
export type BiDeal = {
  id: string; name: string; course: string | null; origin: string; stage: string;
  ownerId: string | null; createdAt: string; updatedAt: string; stageHistory?: BiStageChange[];
  conversationId?: string | null; phone?: string | null;
};
export type BiActivity = {
  id: string; kind: string; title?: string; doneAt: string | null; dueAt: string | null;
  assigneeId?: string | null; createdAt?: string;
};
import { businessSecondsBetween } from '../domain/sla-engine';
import type { SlaSettings } from '../domain/sla-settings';

export type BiMessage = { fromMe: boolean; at?: string };
export type BiServiceEvent = { type: string; at: string; assignedTo?: string | null };
export type BiConversation = {
  id: string; name: string; assignedTo?: string | null; status?: string; channel?: string;
  messages: BiMessage[]; preview?: boolean;
  serviceEvents?: BiServiceEvent[]; firstReplyAt?: string | null;
};
export type BiData = {
  deals: BiDeal[]; activities: BiActivity[]; conversations: BiConversation[];
  stages: Array<{ id: string; label: string }>; origins: Array<{ id: string; label: string }>;
  members: Array<{ id: string; name: string }>;
  slaSettings?: SlaSettings;
};

export type BiDimension = 'owner' | 'course' | 'origin' | 'stage' | 'channel' | 'month';
export type BiSource = 'deals' | 'activities' | 'conversations';
export type BiUnit = 'count' | 'percent' | 'minutes';

export const DIMENSIONS: Array<{ id: BiDimension; label: string }> = [
  { id: 'owner', label: 'Atendente' },
  { id: 'course', label: 'Curso' },
  { id: 'origin', label: 'Origem do lead' },
  { id: 'stage', label: 'Etapa do funil' },
  { id: 'channel', label: 'Canal da conversa' },
  { id: 'month', label: 'Mês' }
];
export const SOURCE_LABEL: Record<BiSource, string> = {
  deals: 'Negócios (funil de matrícula)',
  activities: 'Atividades (tarefas)',
  conversations: 'Conversas do WhatsApp'
};

/** Uma linha que compõe um indicador. O detalhe mostra exatamente estas linhas. */
export type BiRow = {
  id: string;
  label: string;
  /** Instante que coloca a linha no período; null = indicador de posição atual. */
  at: string | null;
  dims: Partial<Record<BiDimension, string>>;
  /** Indicadores de taxa: a linha entra no numerador? */
  hit?: boolean;
  /** Indicadores de média: valor da linha. */
  num?: number;
  detail: string;
  ref: { kind: 'deal' | 'activity' | 'conversation'; id: string };
};

export type BiKpi = {
  id: string;
  version: number;
  label: string;
  short: string;
  description: string;
  formula: string;
  source: BiSource;
  unit: BiUnit;
  /** Qual direção é boa. 'neutral' = sem juízo (ex.: volume de conversas). */
  better: 'up' | 'down' | 'neutral';
  aggregate: 'count' | 'ratio' | 'avg';
  /** Indicador de posição atual (estoque): não usa período nem comparação. */
  snapshot: boolean;
  dims: BiDimension[];
  rows: (data: BiData, now: Date) => BiRow[];
};

const CONFIRMED = 'matricula_confirmada';
const QUALIFIED_FROM = ['interesse_qualificado', 'inscricao_iniciada', 'inscricao_concluida', 'selecao_aprovacao', CONFIRMED];

function ms(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}
function monthKey(value: string | null | undefined): string | undefined {
  const t = ms(value);
  if (t === null) return undefined;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function courseOf(deal: BiDeal) { return deal.course?.trim() || '(curso não informado)'; }
function ownerKey(id: string | null | undefined) { return id || '(sem responsável)'; }
function dateBr(value: string | null | undefined) {
  const t = ms(value);
  return t === null ? 'sem data' : new Date(t).toLocaleDateString('pt-BR');
}

/** Quando o negócio chegou em matrícula confirmada (histórico; sem histórico, última alteração). */
export function confirmedAt(deal: BiDeal): string | null {
  if (deal.stage !== CONFIRMED) return null;
  const hist = (deal.stageHistory || []).filter(change => change.stage === CONFIRMED);
  return hist.length ? hist[hist.length - 1].at : deal.updatedAt;
}

function dealDims(deal: BiDeal, at: string | null): BiRow['dims'] {
  return { owner: ownerKey(deal.ownerId), course: courseOf(deal), origin: deal.origin, stage: deal.stage, month: monthKey(at) };
}

/** Início do relógio humano: quando o atendente assumiu o ciclo atual. */
function firstReplyCycle(c: BiConversation): { start: string; end: string; ownerId: string | null } | null {
  const events = [...(c.serviceEvents ?? [])].filter(e => ms(e.at) !== null).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastQueue = [...events].reverse().find(e => e.type === 'queue_entered');
  const claim = [...events].reverse().find(e => e.type === 'claimed' && (!lastQueue || Date.parse(e.at) >= Date.parse(lastQueue.at)));
  const end = c.firstReplyAt;
  if (!claim || !end || ms(end) === null || Date.parse(end) < Date.parse(claim.at)) return null;
  return { start: claim.at, end, ownerId: claim.assignedTo ?? null };
}
function firstReplyMinutes(c: BiConversation): number | null {
  const cycle = firstReplyCycle(c);
  if (!cycle) return null;
  return Math.max(0, (Date.parse(cycle.end) - Date.parse(cycle.start)) / 60000);
}
function firstReplyBusinessMinutes(c: BiConversation, settings?: SlaSettings): number | null {
  const cycle = firstReplyCycle(c);
  if (!cycle || !settings) return null;
  return businessSecondsBetween(cycle.start, cycle.end, settings) / 60;
}
function firstInboundAt(messages: BiMessage[]): string | null {
  return messages.find(m => !m.fromMe && ms(m.at) !== null)?.at ?? null;
}
function convDims(c: BiConversation, at: string | null): BiRow['dims'] {
  return { owner: ownerKey(c.assignedTo), channel: c.channel?.trim() || 'WhatsApp', month: monthKey(at) };
}
const realConversations = (data: BiData) => data.conversations.filter(c => !c.preview && c.id !== 'demo-1');
const tasks = (data: BiData) => data.activities.filter(a => a.kind === 'task');

export const KPI_CATALOG: BiKpi[] = [
  {
    id: 'leads', version: 1, label: 'Leads recebidos', short: 'Leads',
    description: 'Novos negócios (interessados) cadastrados no funil.',
    formula: 'Quantidade de negócios com data de criação dentro do período.',
    source: 'deals', unit: 'count', better: 'up', aggregate: 'count', snapshot: false,
    dims: ['owner', 'course', 'origin', 'stage', 'month'],
    rows: data => data.deals.map(d => ({ id: d.id, label: d.name, at: d.createdAt, dims: dealDims(d, d.createdAt), detail: `Criado em ${dateBr(d.createdAt)}`, ref: { kind: 'deal' as const, id: d.id } }))
  },
  {
    id: 'matriculas', version: 1, label: 'Matrículas confirmadas', short: 'Matrículas',
    description: 'Negócios que chegaram à etapa “Matrícula confirmada”.',
    formula: 'Quantidade de negócios cuja entrada em “Matrícula confirmada” ocorreu no período (histórico de etapas; sem histórico, data da última alteração).',
    source: 'deals', unit: 'count', better: 'up', aggregate: 'count', snapshot: false,
    dims: ['owner', 'course', 'origin', 'month'],
    rows: data => data.deals.filter(d => d.stage === CONFIRMED).map(d => { const at = confirmedAt(d); return { id: d.id, label: d.name, at, dims: dealDims(d, at), detail: `Confirmada em ${dateBr(at)}`, ref: { kind: 'deal' as const, id: d.id } }; })
  },
  {
    id: 'conversao', version: 1, label: 'Conversão em matrícula', short: 'Conversão',
    description: 'Dos leads que chegaram no período, quantos já confirmaram matrícula.',
    formula: 'Leads criados no período que estão em “Matrícula confirmada” ÷ leads criados no período × 100.',
    source: 'deals', unit: 'percent', better: 'up', aggregate: 'ratio', snapshot: false,
    dims: ['owner', 'course', 'origin', 'month'],
    rows: data => data.deals.map(d => ({ id: d.id, label: d.name, at: d.createdAt, dims: dealDims(d, d.createdAt), hit: d.stage === CONFIRMED, detail: d.stage === CONFIRMED ? 'Confirmou matrícula' : 'Ainda não confirmou', ref: { kind: 'deal' as const, id: d.id } }))
  },
  {
    id: 'qualificacao', version: 1, label: 'Taxa de qualificação', short: 'Qualificação',
    description: 'Dos leads do período, quantos já passaram de “Interesse qualificado”.',
    formula: 'Leads criados no período em “Interesse qualificado” ou etapa posterior ÷ leads criados no período × 100.',
    source: 'deals', unit: 'percent', better: 'up', aggregate: 'ratio', snapshot: false,
    dims: ['owner', 'course', 'origin', 'month'],
    rows: data => data.deals.map(d => { const ok = QUALIFIED_FROM.includes(d.stage); return { id: d.id, label: d.name, at: d.createdAt, dims: dealDims(d, d.createdAt), hit: ok, detail: ok ? 'Qualificado' : 'Ainda não qualificado', ref: { kind: 'deal' as const, id: d.id } }; })
  },
  {
    id: 'abertos', version: 1, label: 'Negócios em andamento', short: 'Em andamento',
    description: 'Negócios que ainda não chegaram à matrícula, agora.',
    formula: 'Quantidade de negócios fora de “Matrícula confirmada” no momento da consulta (posição atual, sem período).',
    source: 'deals', unit: 'count', better: 'neutral', aggregate: 'count', snapshot: true,
    dims: ['owner', 'course', 'origin', 'stage'],
    rows: data => data.deals.filter(d => d.stage !== CONFIRMED).map(d => ({ id: d.id, label: d.name, at: null, dims: dealDims(d, null), detail: `Etapa atual: ${data.stages.find(s => s.id === d.stage)?.label ?? d.stage}`, ref: { kind: 'deal' as const, id: d.id } }))
  },
  {
    id: 'atendimentos', version: 1, label: 'Conversas iniciadas', short: 'Conversas',
    description: 'Conversas em que o cliente escreveu pela primeira vez no período.',
    formula: 'Quantidade de conversas cuja primeira mensagem do cliente (com data) está no período. Só conta conversas carregadas nesta sessão.',
    source: 'conversations', unit: 'count', better: 'neutral', aggregate: 'count', snapshot: false,
    dims: ['owner', 'channel', 'month'],
    rows: data => realConversations(data).map(c => { const at = firstInboundAt(c.messages); return { id: c.id, label: c.name, at, dims: convDims(c, at), detail: at ? `Primeira mensagem em ${dateBr(at)}` : 'Sem mensagem do cliente com data', ref: { kind: 'conversation' as const, id: c.id } }; }).filter(r => r.at)
  },
  {
    id: 'primeira_resposta', version: 2, label: 'Tempo médio da 1ª resposta (corrido)', short: '1ª resposta corrida',
    description: 'Tempo entre o atendente assumir a conversa e enviar a primeira resposta confirmada pelo CRM, sem descontar períodos fora do expediente.',
    formula: 'Média, em minutos corridos, entre o evento claimed do ciclo atual e firstReplyAt confirmado pelo CRM. A mensagem automática anterior ao claim não encerra o indicador.',
    source: 'conversations', unit: 'minutes', better: 'down', aggregate: 'avg', snapshot: false,
    dims: ['owner', 'channel', 'month'],
    rows: data => realConversations(data).flatMap(c => { const cycle = firstReplyCycle(c); const min = firstReplyMinutes(c); if (!cycle || min === null) return []; return [{ id: c.id, label: c.name, at: cycle.start, dims: { ...convDims(c, cycle.start), owner: ownerKey(cycle.ownerId) }, num: min, detail: `1ª resposta humana em ${formatMinutes(min)} (tempo corrido)`, ref: { kind: 'conversation' as const, id: c.id } }]; })
  },
  {
    id: 'primeira_resposta_util', version: 1, label: 'Tempo médio da 1ª resposta (útil)', short: '1ª resposta útil',
    description: 'Tempo entre o atendente assumir a conversa e enviar a primeira resposta confirmada pelo CRM, descontando noites, fins de semana e feriados conforme o expediente configurado.',
    formula: 'Média, em minutos úteis, entre o evento claimed do ciclo atual e firstReplyAt confirmado pelo CRM, calculada pelo motor oficial de expediente (America/Fortaleza). Sem expediente configurado, conta 24x7. Registros sem marcos confiáveis não entram.',
    source: 'conversations', unit: 'minutes', better: 'down', aggregate: 'avg', snapshot: false,
    dims: ['owner', 'channel', 'month'],
    rows: data => realConversations(data).flatMap(c => { const cycle = firstReplyCycle(c); const min = firstReplyBusinessMinutes(c, data.slaSettings); if (!cycle || min === null) return []; return [{ id: c.id, label: c.name, at: cycle.start, dims: { ...convDims(c, cycle.start), owner: ownerKey(cycle.ownerId) }, num: min, detail: `1ª resposta humana em ${formatMinutes(min)} (tempo útil)`, ref: { kind: 'conversation' as const, id: c.id } }]; })
  },
  {
    id: 'aguardando', version: 1, label: 'Aguardando o cliente', short: 'Aguardando',
    description: 'Conversas paradas esperando retorno do cliente, agora.',
    formula: 'Quantidade de conversas com status “Aguardando cliente” no momento da consulta (posição atual).',
    source: 'conversations', unit: 'count', better: 'down', aggregate: 'count', snapshot: true,
    dims: ['owner', 'channel'],
    rows: data => realConversations(data).filter(c => c.status === 'waiting').map(c => ({ id: c.id, label: c.name, at: null, dims: convDims(c, null), detail: 'Status: aguardando cliente', ref: { kind: 'conversation' as const, id: c.id } }))
  },
  {
    id: 'tarefas_concluidas', version: 1, label: 'Tarefas concluídas', short: 'Concluídas',
    description: 'Follow-ups e tarefas marcados como feitos no período.',
    formula: 'Quantidade de tarefas com data de conclusão dentro do período.',
    source: 'activities', unit: 'count', better: 'up', aggregate: 'count', snapshot: false,
    dims: ['owner', 'month'],
    rows: data => tasks(data).filter(a => a.doneAt).map(a => ({ id: a.id, label: a.title || 'Tarefa', at: a.doneAt, dims: { owner: ownerKey(a.assigneeId), month: monthKey(a.doneAt) }, detail: `Concluída em ${dateBr(a.doneAt)}`, ref: { kind: 'activity' as const, id: a.id } }))
  },
  {
    id: 'tarefas_prazo', version: 1, label: 'Tarefas feitas no prazo', short: 'No prazo',
    description: 'Das tarefas que venceram no período, quantas foram feitas até o prazo.',
    formula: 'Tarefas com prazo no período (já vencido) concluídas até o prazo ÷ tarefas com prazo no período já vencido × 100.',
    source: 'activities', unit: 'percent', better: 'up', aggregate: 'ratio', snapshot: false,
    dims: ['owner', 'month'],
    rows: (data, now) => tasks(data).filter(a => { const due = ms(a.dueAt); return due !== null && due <= now.getTime(); }).map(a => { const ok = !!a.doneAt && (ms(a.doneAt) ?? Infinity) <= (ms(a.dueAt) ?? 0); return { id: a.id, label: a.title || 'Tarefa', at: a.dueAt, dims: { owner: ownerKey(a.assigneeId), month: monthKey(a.dueAt) }, hit: ok, detail: ok ? `Feita no prazo (${dateBr(a.dueAt)})` : a.doneAt ? `Feita com atraso (prazo ${dateBr(a.dueAt)})` : `Não feita (prazo ${dateBr(a.dueAt)})`, ref: { kind: 'activity' as const, id: a.id } }; })
  },
  {
    id: 'tarefas_atrasadas', version: 1, label: 'Tarefas atrasadas', short: 'Atrasadas',
    description: 'Tarefas em aberto com prazo vencido, agora.',
    formula: 'Quantidade de tarefas não concluídas com prazo anterior ao momento da consulta (posição atual).',
    source: 'activities', unit: 'count', better: 'down', aggregate: 'count', snapshot: true,
    dims: ['owner'],
    rows: (data, now) => tasks(data).filter(a => !a.doneAt && (ms(a.dueAt) ?? Infinity) < now.getTime()).map(a => ({ id: a.id, label: a.title || 'Tarefa', at: null, dims: { owner: ownerKey(a.assigneeId) }, detail: `Venceu em ${dateBr(a.dueAt)}`, ref: { kind: 'activity' as const, id: a.id } }))
  }
];

export function kpiById(id: string): BiKpi | undefined { return KPI_CATALOG.find(k => k.id === id); }

// ---------------------------------------------------------------- período e filtros

export type BiPeriod = '7d' | '30d' | '90d' | 'mes' | 'ano' | 'tudo';
export const PERIODS: Array<{ id: BiPeriod; label: string }> = [
  { id: '7d', label: 'Últimos 7 dias' },
  { id: '30d', label: 'Últimos 30 dias' },
  { id: '90d', label: 'Últimos 90 dias' },
  { id: 'mes', label: 'Este mês' },
  { id: 'ano', label: 'Este ano' },
  { id: 'tudo', label: 'Todo o histórico' }
];
export type BiRange = { start: number; end: number } | null;

/** Intervalo [início, fim) no fuso do navegador. 'tudo' = sem limite (null). */
export function periodRange(period: BiPeriod, now: Date): BiRange {
  const end = now.getTime() + 1;
  const day = 86400000;
  if (period === '7d') return { start: end - 7 * day, end };
  if (period === '30d') return { start: end - 30 * day, end };
  if (period === '90d') return { start: end - 90 * day, end };
  if (period === 'mes') return { start: new Date(now.getFullYear(), now.getMonth(), 1).getTime(), end };
  if (period === 'ano') return { start: new Date(now.getFullYear(), 0, 1).getTime(), end };
  return null;
}
/** Período anterior de mesma duração, imediatamente antes. */
export function previousRange(range: BiRange): BiRange {
  if (!range) return null;
  const len = range.end - range.start;
  return { start: range.start - len, end: range.start };
}

export type BiFilters = Partial<Record<'owner' | 'origin' | 'course', string>>;

export type BiResult = {
  kpi: BiKpi;
  /** null = indisponível (sem dados para calcular). */
  value: number | null;
  rows: BiRow[];
  numerator?: number;
  denominator?: number;
  /** Algum filtro escolhido não se aplica a este KPI: nada é calculado. */
  notApplicable?: string;
};

function inRange(row: BiRow, range: BiRange, snapshot: boolean) {
  if (snapshot || !range) return true;
  const t = ms(row.at);
  return t !== null && t >= range.start && t < range.end;
}

export function filterProblem(kpi: BiKpi, filters: BiFilters): string | undefined {
  for (const [key, value] of Object.entries(filters)) {
    if (!value) continue;
    if (!kpi.dims.includes(key as BiDimension)) {
      const name = DIMENSIONS.find(d => d.id === key)?.label.toLowerCase() ?? key;
      return `O filtro de ${name} não se aplica a ${SOURCE_LABEL[kpi.source].toLowerCase()}.`;
    }
  }
  return undefined;
}

export function aggregateRows(kpi: BiKpi, rows: BiRow[]): Pick<BiResult, 'value' | 'numerator' | 'denominator'> {
  if (kpi.aggregate === 'count') return { value: rows.length };
  if (kpi.aggregate === 'ratio') {
    const numerator = rows.filter(r => r.hit).length;
    return { value: rows.length ? numerator / rows.length * 100 : null, numerator, denominator: rows.length };
  }
  const nums = rows.map(r => r.num).filter((n): n is number => typeof n === 'number');
  return { value: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null, denominator: nums.length };
}

export function computeKpi(kpi: BiKpi, data: BiData, range: BiRange, filters: BiFilters, now: Date): BiResult {
  const problem = filterProblem(kpi, filters);
  if (problem) return { kpi, value: null, rows: [], notApplicable: problem };
  const rows = kpi.rows(data, now).filter(row => inRange(row, range, kpi.snapshot)).filter(row =>
    Object.entries(filters).every(([key, value]) => !value || row.dims[key as BiDimension] === value));
  return { kpi, rows, ...aggregateRows(kpi, rows) };
}

export type BiDelta = { current: number | null; previous: number | null; diff: number | null; pct: number | null; trend: 'up' | 'down' | 'flat' | 'none'; good: boolean | null };

export function compareKpi(kpi: BiKpi, data: BiData, range: BiRange, filters: BiFilters, now: Date): BiDelta {
  const cur = computeKpi(kpi, data, range, filters, now);
  if (kpi.snapshot || !range || cur.notApplicable) return { current: cur.value, previous: null, diff: null, pct: null, trend: 'none', good: null };
  const prev = computeKpi(kpi, data, previousRange(range), filters, now);
  if (cur.value === null || prev.value === null) return { current: cur.value, previous: prev.value, diff: null, pct: null, trend: 'none', good: null };
  const diff = cur.value - prev.value;
  const pct = prev.value === 0 ? null : diff / prev.value * 100;
  const trend = Math.abs(diff) < 1e-9 ? 'flat' : diff > 0 ? 'up' : 'down';
  const good = kpi.better === 'neutral' || trend === 'flat' ? null : (trend === 'up') === (kpi.better === 'up');
  return { current: cur.value, previous: prev.value, diff, pct, trend, good };
}

// ---------------------------------------------------------------- cruzamento

export function dimensionLabel(dim: BiDimension, key: string, data: BiData): string {
  if (dim === 'owner') return key === '(sem responsável)' ? 'Sem responsável' : data.members.find(m => m.id === key)?.name ?? 'Atendente sem nome';
  if (dim === 'origin') return data.origins.find(o => o.id === key)?.label ?? key;
  if (dim === 'stage') return data.stages.find(s => s.id === key)?.label ?? key;
  if (dim === 'month') {
    const [y, m] = key.split('-').map(Number);
    if (!y || !m) return key;
    return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace('.', '');
  }
  return key;
}

export type BiCell = { value: number | null; rows: BiRow[]; numerator?: number; denominator?: number };
export type BiCrossTable = {
  dim: BiDimension;
  keys: Array<{ key: string; label: string }>;
  columns: Array<{ kpi: BiKpi; total: BiResult; cells: Record<string, BiCell> | null; reason?: string }>;
  warnings: string[];
};

/** Tabela: linhas = valores da dimensão, colunas = KPIs escolhidos. */
export function crossTable(kpis: BiKpi[], dim: BiDimension, data: BiData, range: BiRange, filters: BiFilters, now: Date): BiCrossTable {
  const keys = new Set<string>();
  const warnings: string[] = [];
  const columns = kpis.map(kpi => {
    const total = computeKpi(kpi, data, range, filters, now);
    if (total.notApplicable) return { kpi, total, cells: null, reason: total.notApplicable };
    if (!kpi.dims.includes(dim)) return { kpi, total, cells: null, reason: `${kpi.label} não pode ser cruzado por ${DIMENSIONS.find(d => d.id === dim)?.label.toLowerCase()}.` };
    const groups = new Map<string, BiRow[]>();
    for (const row of total.rows) {
      const key = row.dims[dim] ?? '(sem informação)';
      keys.add(key);
      groups.set(key, [...(groups.get(key) || []), row]);
    }
    const cells: Record<string, BiCell> = {};
    for (const [key, rows] of groups) cells[key] = { rows, ...aggregateRows(kpi, rows) };
    return { kpi, total, cells };
  });
  const blocked = columns.filter(c => !c.cells);
  if (blocked.length) warnings.push(...blocked.map(c => c.reason!));
  const sources = new Set(columns.filter(c => c.cells).map(c => c.kpi.source));
  if (sources.size > 1) warnings.push('Os KPIs escolhidos vêm de fontes diferentes (negócios, conversas, tarefas). Compare cada coluna separadamente: elas não se somam entre si.');
  if (columns.some(c => c.kpi.snapshot) && columns.some(c => !c.kpi.snapshot)) warnings.push('Há KPIs de posição atual (sem período) junto com KPIs do período escolhido.');
  const sorted = [...keys].map(key => ({ key, label: dimensionLabel(dim, key, data) }));
  sorted.sort(dim === 'month' ? (a, b) => a.key.localeCompare(b.key) : (a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  return { dim, keys: sorted, columns, warnings };
}

/** Série semanal (8 semanas até agora) para o gráfico de tendência de um KPI de período. */
export function weeklySeries(kpi: BiKpi, data: BiData, filters: BiFilters, now: Date, weeks = 8): Array<{ label: string; start: number; result: BiResult }> {
  const day = 86400000;
  const end = now.getTime() + 1;
  return Array.from({ length: weeks }, (_, i) => {
    const s = end - (weeks - i) * 7 * day;
    const range = { start: s, end: s + 7 * day };
    const label = new Date(s).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    return { label, start: s, result: computeKpi(kpi, data, range, filters, now) };
  });
}

// ---------------------------------------------------------------- leitura automática (regras, sem IA)

export type BiInsight = { tone: 'good' | 'bad' | 'info'; text: string; kpiId: string };

export function insights(data: BiData, range: BiRange, filters: BiFilters, now: Date): BiInsight[] {
  const out: BiInsight[] = [];
  if (range) {
    for (const kpi of KPI_CATALOG.filter(k => !k.snapshot)) {
      const d = compareKpi(kpi, data, range, filters, now);
      if (d.good === null || d.pct === null || Math.abs(d.pct) < 10) continue;
      const prev = computeKpi(kpi, data, previousRange(range), filters, now);
      if (prev.rows.length < 5) continue; // base pequena: variação não é informativa
      out.push({ tone: d.good ? 'good' : 'bad', kpiId: kpi.id, text: `${kpi.label} ${d.trend === 'up' ? 'subiu' : 'caiu'} ${Math.abs(d.pct).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}% em relação ao período anterior (${formatValue(kpi, d.previous)} → ${formatValue(kpi, d.current)}).` });
    }
  }
  const conv = kpiById('conversao')!;
  if (!filters.owner) {
    const table = crossTable([conv], 'owner', data, range, filters, now);
    const cells = table.columns[0].cells || {};
    const ranked = table.keys.map(k => ({ ...k, cell: cells[k.key] })).filter(k => k.cell && (k.cell.denominator ?? 0) >= 5 && k.cell.value !== null);
    if (ranked.length >= 2) {
      ranked.sort((a, b) => b.cell!.value! - a.cell!.value!);
      const best = ranked[0], worst = ranked[ranked.length - 1];
      if (best.cell!.value! - worst.cell!.value! >= 10) out.push({ tone: 'info', kpiId: 'conversao', text: `Maior conversão: ${best.label} (${formatValue(conv, best.cell!.value)}). Menor: ${worst.label} (${formatValue(conv, worst.cell!.value)}). Só entram atendentes com 5 leads ou mais.` });
    }
  }
  const late = computeKpi(kpiById('tarefas_atrasadas')!, data, range, filters, now);
  if (!late.notApplicable && late.rows.length) out.push({ tone: 'bad', kpiId: 'tarefas_atrasadas', text: `${late.rows.length} ${late.rows.length === 1 ? 'tarefa está atrasada' : 'tarefas estão atrasadas'} agora.` });
  return out;
}

// ---------------------------------------------------------------- formatação

export function formatMinutes(min: number): string {
  if (min < 1) return 'menos de 1 min';
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  if (h < 24) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}
export function formatValue(kpi: BiKpi, value: number | null | undefined): string {
  if (value === null || value === undefined) return 'Indisponível';
  if (kpi.unit === 'percent') return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  if (kpi.unit === 'minutes') return formatMinutes(value);
  return new Intl.NumberFormat('pt-BR').format(Math.round(value));
}
export function formatDelta(kpi: BiKpi, delta: BiDelta): string {
  if (delta.trend === 'none' || delta.diff === null) return '';
  if (delta.trend === 'flat') return 'Igual ao período anterior';
  const sign = delta.diff > 0 ? '+' : '−';
  const abs = Math.abs(delta.diff);
  const main = kpi.unit === 'percent' ? `${sign}${abs.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} p.p.` : kpi.unit === 'minutes' ? `${sign}${formatMinutes(abs)}` : delta.pct !== null ? `${sign}${Math.abs(delta.pct).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%` : `${sign}${new Intl.NumberFormat('pt-BR').format(Math.round(abs))}`;
  return `${main} vs. período anterior`;
}

// ---------------------------------------------------------------- relatórios salvos (pessoais, no navegador)

export type BiSavedReport = {
  id: string; name: string; kpis: string[]; dim: BiDimension; period: BiPeriod; filters: BiFilters;
  view: 'table' | 'bars'; createdAt: string; updatedAt: string; contract: 1;
};
export function parseSavedReports(raw: string | null): BiSavedReport[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter(r => r && typeof r.id === 'string' && typeof r.name === 'string' && Array.isArray(r.kpis) && r.contract === 1)
      .map(r => ({ ...r, kpis: r.kpis.filter((id: unknown) => typeof id === 'string' && kpiById(id as string)) }))
      .slice(0, 50);
  } catch { return []; }
}
