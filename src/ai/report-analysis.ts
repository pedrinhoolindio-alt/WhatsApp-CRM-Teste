// Análise por IA do relatório do BI (Visão 360): o servidor NÃO aceita texto livre.
//
// A tela manda só um payload estruturado (allowlist): ids de KPI do catálogo, números e, no
// cruzamento, CHAVES de dimensão (id de conta, id de origem/etapa, mês AAAA-MM, curso existente).
// O servidor valida cada campo, recusa qualquer campo extra, resolve os rótulos por conta própria
// e monta aqui o texto que vai ao provedor. Assim nenhum nome de cliente, telefone, e-mail ou
// mensagem chega à IA, mesmo que alguém altere a requisição no navegador.
// Funções puras, sem E/S.
import { DEAL_ORIGINS, DEAL_STAGES } from '../domain/deals.js';
import { KPI_CATALOG, PERIODS, formatValue, type BiKpi, type BiPeriod } from '../ui/bi-engine.js';

export type ReportKpiInput = { id: string; value: number | null; previous: number | null; numerator?: number; denominator?: number };
export type ReportRowInput = { key: string; values: Record<string, number | null> };
export type ReportPayload = {
  period: BiPeriod;
  sample: boolean;
  filters: Array<'owner' | 'origin' | 'course'>;
  kpis: ReportKpiInput[];
  breakdown?: { dim: 'owner' | 'origin' | 'stage' | 'month' | 'course'; rows: ReportRowInput[] };
};
export type ReportContext = {
  /** Nome de uma conta do CRM pelo id; undefined = conta desconhecida (recusa). */
  memberName: (id: string) => string | undefined;
  /** O curso existe em algum negócio guardado no servidor? */
  courseExists: (name: string) => boolean;
};
type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_KPIS = KPI_CATALOG.length;
const MAX_ROWS = 30;
const PERIOD_IDS = new Set(PERIODS.map(p => p.id));
const KPI_IDS = new Set(KPI_CATALOG.map(k => k.id));
const ORIGIN_IDS = new Set<string>(DEAL_ORIGINS.map(o => o.id));
const STAGE_IDS = new Set<string>(DEAL_STAGES.map(s => s.id));
const BREAKDOWN_DIMS = new Set(['owner', 'origin', 'stage', 'month', 'course']);
const FILTER_KINDS = new Set(['owner', 'origin', 'course']);
const NO_OWNER = '(sem responsável)';
const NO_INFO = '(sem informação)';
const NO_COURSE = '(curso não informado)';
const SAMPLE_OWNER = /^ficticio-[a-z]{1,20}$/;
const SAMPLE_COURSE = /^Curso Exemplo [A-E]$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}
function onlyKeys(obj: Record<string, unknown>, allowed: string[], where: string): string | null {
  const extra = Object.keys(obj).filter(k => !allowed.includes(k));
  return extra.length ? `Campo não permitido em ${where}: ${extra[0].slice(0, 40)}.` : null;
}
function num(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9; }
function numOrNull(v: unknown): boolean { return v === null || num(v); }
function count(v: unknown): boolean { return v === undefined || (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e7); }

/** Rótulo seguro de uma chave de dimensão, ou null se a chave não for permitida. */
export function labelForKey(dim: string, key: string, sample: boolean, ctx: ReportContext): string | null {
  if (typeof key !== 'string' || key.length > 80) return null;
  if (key === NO_INFO) return 'Sem informação';
  if (dim === 'owner') {
    if (key === NO_OWNER) return 'Sem responsável';
    if (sample) { const m = key.match(SAMPLE_OWNER); return m ? `Atendente fictício (${key.slice(9)})` : null; }
    const name = ctx.memberName(key);
    return name ? name.slice(0, 60) : null;
  }
  if (dim === 'origin') return ORIGIN_IDS.has(key) ? DEAL_ORIGINS.find(o => o.id === key)!.label : null;
  if (dim === 'stage') return STAGE_IDS.has(key) ? DEAL_STAGES.find(s => s.id === key)!.label : null;
  if (dim === 'month') {
    const m = key.match(/^(\d{4})-(\d{2})$/);
    return m && Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[2]}/${m[1]}` : null;
  }
  if (dim === 'course') {
    if (key === NO_COURSE) return 'Curso não informado';
    if (sample) return SAMPLE_COURSE.test(key) ? key : null;
    return ctx.courseExists(key) ? key.slice(0, 80) : null;
  }
  return null;
}

export function validateReportPayload(raw: unknown, ctx: ReportContext): Checked<ReportPayload> {
  if (!isPlainObject(raw)) return { ok: false, error: 'Relatório inválido para análise.' };
  const extra = onlyKeys(raw, ['period', 'sample', 'filters', 'kpis', 'breakdown'], 'relatório');
  if (extra) return { ok: false, error: extra };
  if (typeof raw.period !== 'string' || !PERIOD_IDS.has(raw.period as BiPeriod)) return { ok: false, error: 'Período inválido.' };
  if (typeof raw.sample !== 'boolean') return { ok: false, error: 'Indique se os dados são fictícios.' };
  const sample = raw.sample;
  if (!Array.isArray(raw.filters) || raw.filters.length > 3 || raw.filters.some(f => typeof f !== 'string' || !FILTER_KINDS.has(f)) || new Set(raw.filters).size !== raw.filters.length) return { ok: false, error: 'Filtros inválidos.' };
  if (!Array.isArray(raw.kpis) || !raw.kpis.length || raw.kpis.length > MAX_KPIS) return { ok: false, error: 'Lista de KPIs inválida.' };
  const seen = new Set<string>();
  const kpis: ReportKpiInput[] = [];
  for (const k of raw.kpis) {
    if (!isPlainObject(k)) return { ok: false, error: 'KPI inválido.' };
    const e = onlyKeys(k, ['id', 'value', 'previous', 'numerator', 'denominator'], 'KPI');
    if (e) return { ok: false, error: e };
    if (typeof k.id !== 'string' || !KPI_IDS.has(k.id) || seen.has(k.id)) return { ok: false, error: 'KPI desconhecido ou repetido.' };
    if (!numOrNull(k.value) || !numOrNull(k.previous) || !count(k.numerator) || !count(k.denominator)) return { ok: false, error: 'Valores do KPI precisam ser números.' };
    seen.add(k.id);
    kpis.push({ id: k.id, value: k.value as number | null, previous: k.previous as number | null, ...(k.numerator !== undefined ? { numerator: k.numerator as number } : {}), ...(k.denominator !== undefined ? { denominator: k.denominator as number } : {}) });
  }
  let breakdown: ReportPayload['breakdown'];
  if (raw.breakdown !== undefined) {
    const b = raw.breakdown;
    if (!isPlainObject(b)) return { ok: false, error: 'Cruzamento inválido.' };
    const e = onlyKeys(b, ['dim', 'rows'], 'cruzamento');
    if (e) return { ok: false, error: e };
    if (typeof b.dim !== 'string' || !BREAKDOWN_DIMS.has(b.dim)) return { ok: false, error: 'Dimensão do cruzamento não permitida.' };
    if (!Array.isArray(b.rows) || b.rows.length > MAX_ROWS) return { ok: false, error: 'Linhas do cruzamento inválidas.' };
    const rows: ReportRowInput[] = [];
    for (const r of b.rows) {
      if (!isPlainObject(r)) return { ok: false, error: 'Linha do cruzamento inválida.' };
      const er = onlyKeys(r, ['key', 'values'], 'linha do cruzamento');
      if (er) return { ok: false, error: er };
      if (typeof r.key !== 'string' || labelForKey(b.dim, r.key, sample, ctx) === null) return { ok: false, error: 'Chave do cruzamento não permitida.' };
      if (!isPlainObject(r.values)) return { ok: false, error: 'Valores da linha inválidos.' };
      for (const [id, v] of Object.entries(r.values)) {
        if (!seen.has(id) || !numOrNull(v)) return { ok: false, error: 'Valores da linha precisam ser números de KPIs do relatório.' };
      }
      rows.push({ key: r.key, values: r.values as Record<string, number | null> });
    }
    breakdown = { dim: b.dim as NonNullable<ReportPayload['breakdown']>['dim'], rows };
  }
  return { ok: true, value: { period: raw.period as BiPeriod, sample, filters: raw.filters as ReportPayload['filters'], kpis, ...(breakdown ? { breakdown } : {}) } };
}

const kpi = (id: string) => KPI_CATALOG.find(k => k.id === id) as BiKpi;
const FILTER_LABEL = { owner: 'atendente', origin: 'origem', course: 'curso' } as const;
const DIM_LABEL = { owner: 'atendente', origin: 'origem do lead', stage: 'etapa do funil', month: 'mês', course: 'curso' } as const;

function variation(k: BiKpi, cur: number | null, prev: number | null): { text: string; pct: number | null; good: boolean | null } {
  if (k.snapshot) return { text: 'posição atual', pct: null, good: null };
  if (cur === null || prev === null) return { text: 'sem comparação', pct: null, good: null };
  const diff = cur - prev;
  const pct = prev === 0 ? null : diff / prev * 100;
  const good = k.better === 'neutral' || diff === 0 ? null : (diff > 0) === (k.better === 'up');
  const main = k.unit === 'percent' ? `${diff >= 0 ? '+' : '−'}${Math.abs(diff).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} p.p.` : pct === null ? `${diff >= 0 ? '+' : '−'}${formatValue(k, Math.abs(diff))}` : `${diff >= 0 ? '+' : '−'}${Math.abs(pct).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%`;
  return { text: `${main} vs. período anterior (${formatValue(k, prev)})`, pct, good };
}

/** Texto enviado ao provedor: montado só a partir do payload validado. */
export function buildReportText(p: ReportPayload, ctx: ReportContext): string {
  const lines: string[] = [];
  lines.push('RELATÓRIO BI — Visão 360', `Período: ${PERIODS.find(x => x.id === p.period)!.label}`, `Filtros aplicados: ${p.filters.length ? p.filters.map(f => FILTER_LABEL[f]).join(', ') : 'nenhum'}`, `Fonte: ${p.sample ? 'dados fictícios de exemplo' : 'dados do CRM visíveis para a conta'}`, '', 'INDICADORES:');
  for (const item of p.kpis) {
    const k = kpi(item.id);
    const base = item.denominator !== undefined ? ` [base: ${item.numerator !== undefined ? `${item.numerator}/` : ''}${item.denominator}]` : '';
    lines.push(`- ${k.label}: ${formatValue(k, item.value)} | ${variation(k, item.value, item.previous).text}${base}. Fórmula: ${k.formula}`);
  }
  if (p.breakdown && p.breakdown.rows.length) {
    lines.push('', `CRUZAMENTO POR ${DIM_LABEL[p.breakdown.dim].toUpperCase()}:`);
    for (const row of p.breakdown.rows) {
      const label = labelForKey(p.breakdown.dim, row.key, p.sample, ctx)!;
      lines.push(`- ${label}: ` + Object.entries(row.values).map(([id, v]) => `${kpi(id).short} ${formatValue(kpi(id), v)}`).join('; '));
    }
  }
  return lines.join('\n').slice(0, 12000);
}

/** Análise por regras (IA desligada ou indisponível), também só a partir do payload validado. */
export function rulesAnalysis(p: ReportPayload): string {
  const good: string[] = [], bad: string[] = [];
  for (const item of p.kpis) {
    const k = kpi(item.id);
    const v = variation(k, item.value, item.previous);
    if (v.good === null || v.pct === null || Math.abs(v.pct) < 10) continue;
    (v.good ? good : bad).push(`- ${k.label}: ${formatValue(k, item.value)} (${v.text}).`);
  }
  const leads = p.kpis.find(k => k.id === 'leads');
  const conv = p.kpis.find(k => k.id === 'conversao');
  const resumo = leads || conv
    ? `No período, ${leads ? `entraram ${formatValue(kpi('leads'), leads.value)} leads` : ''}${leads && conv ? ', com ' : ''}${conv ? `conversão em matrícula de ${formatValue(kpi('conversao'), conv.value)}` : ''}.`
    : `O relatório traz ${p.kpis.length} indicadores do período.`;
  return [
    `RESUMO: ${resumo}`,
    `DESTAQUES:\n${good.join('\n') || '- Nenhuma melhora de 10% ou mais em relação ao período anterior.'}`,
    `PONTOS DE ATENÇÃO:\n${bad.join('\n') || '- Nenhuma piora de 10% ou mais em relação ao período anterior.'}`,
    'RECOMENDAÇÕES:\n- Abra o detalhe dos indicadores que pioraram para ver os registros que explicam o resultado.\n- Compare atendentes e origens em “Meu BI” antes de mudar a distribuição de leads.\n- Mantenha as tarefas de follow-up em dia: atrasos costumam travar o funil.'
  ].join('\n\n');
}
