// Visão 360 com BI integrado (PR #108, seção 21). Três áreas na mesma tela, sem sair do contexto:
// 1) Visão executiva: KPIs escolhidos pelo gestor, comparação com o período anterior, tendência,
//    funil e leitura automática; 2) Meu BI: escolher quais KPIs entram (A, B e E, deixando C de
//    fora), cruzar por dimensão, ver em tabela ou barras, salvar o relatório; 3) Operação: os
//    relatórios que já existiam (mapa de calor e desempenho comercial).
// Todo número abre o detalhe com os registros que o compõem e volta ao mesmo ponto.
// PDF: a tela monta uma versão para impressão com a análise por IA (ou por regras, se a IA
// estiver desligada) e abre "Imprimir > Salvar como PDF" do navegador.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowLeft, ArrowUp, BarChart3, Bookmark, Brain, Equal, FileDown, Info, ListChecks, RefreshCw, RotateCcw, Save, Sparkles, Table2, Trash2 } from 'lucide-react';
import {
  DIMENSIONS, KPI_CATALOG, PERIODS, SOURCE_LABEL, compareKpi, computeKpi, crossTable, dimensionLabel, formatDelta, formatValue,
  insights as buildInsights, kpiById, parseSavedReports, periodRange, weeklySeries,
  type BiCrossTable, type BiData, type BiDimension, type BiFilters, type BiKpi, type BiPeriod, type BiRow, type BiSavedReport, type BiSource
} from './bi-engine';
import { sampleBiData } from './bi-sample';

type Member = { id: string; name: string };
type ConversationLike = BiData['conversations'][number];
type Props = {
  conversations: ConversationLike[];
  members: Member[];
  userName?: string;
  onOpenConversation?: (id: string) => void;
  onOpenDeals?: () => void;
  operation?: ReactNode;
};

const EXEC_KEY = 'pulse.bi.exec.v1';
const REPORTS_KEY = 'pulse.bi.reports.v1';
const DEFAULT_EXEC = ['leads', 'matriculas', 'conversao', 'primeira_resposta', 'atendimentos', 'tarefas_atrasadas'];
const DEFAULT_BI = ['leads', 'matriculas', 'conversao'];

async function readJson(path: string) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Não foi possível carregar os dados do BI.');
  return data;
}
function readLocal<T>(key: string, fallback: T, check: (v: unknown) => v is T): T {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return check(v) ? v : fallback; } catch { return fallback; }
}
const isIdList = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string' && !!kpiById(x));

type Drill = { title: string; kpi: BiKpi; rows: BiRow[]; context: string };
type Analysis = { text: string; origin: 'ia' | 'demo' | 'regras'; providerLabel: string; at: string };

export function Gestao360({ conversations, members, userName, onOpenConversation, onOpenDeals, operation }: Props) {
  const [tab, setTab] = useState<'exec' | 'bi' | 'ops'>('exec');
  const [useSample, setUseSample] = useState(false);
  const [period, setPeriod] = useState<BiPeriod>('30d');
  const [filters, setFilters] = useState<BiFilters>({});
  const [remote, setRemote] = useState<Pick<BiData, 'deals' | 'activities' | 'stages' | 'origins'>>({ deals: [], activities: [], stages: [], origins: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadedAt, setLoadedAt] = useState<Date>(new Date());
  const [execIds, setExecIds] = useState<string[]>(() => readLocal(EXEC_KEY, DEFAULT_EXEC, isIdList));
  const [trendId, setTrendId] = useState('leads');
  const [biIds, setBiIds] = useState<string[]>(DEFAULT_BI);
  const [dim, setDim] = useState<BiDimension>('owner');
  const [view, setView] = useState<'table' | 'bars'>('table');
  const [saved, setSaved] = useState<BiSavedReport[]>(() => parseSavedReports(localStorage.getItem(REPORTS_KEY)));
  const [reportName, setReportName] = useState('');
  const [notice, setNotice] = useState('');
  const [drill, setDrill] = useState<Drill | null>(null);
  const [openFormula, setOpenFormula] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const drillHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  async function load() {
    setLoading(true); setError('');
    try {
      const [dealData, activityData] = await Promise.all([readJson('/api/deals'), readJson('/api/activities')]);
      setRemote({
        deals: Array.isArray(dealData.deals) ? dealData.deals : [],
        stages: Array.isArray(dealData.stages) ? dealData.stages : [],
        origins: Array.isArray(dealData.origins) ? dealData.origins : [],
        activities: Array.isArray(activityData.activities) ? activityData.activities : []
      });
      setLoadedAt(new Date());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao carregar os dados do BI.');
    } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  useEffect(() => { try { localStorage.setItem(EXEC_KEY, JSON.stringify(execIds)); } catch { /* sem armazenamento local */ } }, [execIds]);
  useEffect(() => { try { localStorage.setItem(REPORTS_KEY, JSON.stringify(saved)); } catch { /* idem */ } }, [saved]);
  useEffect(() => { if (drill) drillHeading.current?.focus(); }, [drill]);
  useEffect(() => { setAnalysis(null); }, [useSample, period, filters, biIds, dim, execIds]);
  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    document.body.classList.add('bi-print-mode');
    const previousTitle = document.title;
    // O navegador usa o título como nome sugerido do PDF.
    document.title = `Relatorio-Visao360-${new Date().toISOString().slice(0, 10)}`;
    window.addEventListener('afterprint', done);
    const timer = window.setTimeout(() => window.print(), 150);
    return () => { window.clearTimeout(timer); window.removeEventListener('afterprint', done); document.body.classList.remove('bi-print-mode'); document.title = previousTitle; };
  }, [printing]);

  const now = useMemo(() => new Date(), [loadedAt, useSample, period]);
  const data: BiData = useMemo(() => useSample ? sampleBiData(now) : {
    ...remote, members, conversations
  }, [useSample, remote, members, conversations, now]);
  const range = useMemo(() => periodRange(period, now), [period, now]);
  const periodLabel = PERIODS.find(p => p.id === period)?.label ?? period;
  const execKpis = execIds.map(id => kpiById(id)!).filter(Boolean);
  const biKpis = biIds.map(id => kpiById(id)!).filter(Boolean);
  const table = useMemo(() => crossTable(biKpis, dim, data, range, filters, now), [biIds, dim, data, range, filters, now]);
  const autoInsights = useMemo(() => buildInsights(data, range, filters, now), [data, range, filters, now]);
  const trendKpi = kpiById(trendId) ?? KPI_CATALOG[0];
  const trend = useMemo(() => trendKpi.snapshot ? [] : weeklySeries(trendKpi, data, filters, now), [trendKpi, data, filters, now]);
  const funnel = useMemo(() => crossTable([kpiById('leads')!], 'stage', data, range, filters, now), [data, range, filters, now]);

  const ownerOptions = useMemo(() => {
    const ids = new Set<string>(data.deals.map(d => d.ownerId || '(sem responsável)'));
    data.members.forEach(m => ids.add(m.id));
    return [...ids].map(id => ({ id, label: dimensionLabel('owner', id, data) })).sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  }, [data]);
  const courseOptions = useMemo(() => [...new Set(data.deals.map(d => d.course?.trim() || '(curso não informado)'))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [data]);
  const filterText = [
    filters.owner && `Atendente: ${dimensionLabel('owner', filters.owner, data)}`,
    filters.origin && `Origem: ${dimensionLabel('origin', filters.origin, data)}`,
    filters.course && `Curso: ${filters.course}`
  ].filter(Boolean).join(' · ') || 'Sem filtros';
  const sourceText = useSample ? 'DADOS FICTÍCIOS de exemplo' : 'Dados do CRM que sua conta pode ver';

  function openDrill(title: string, kpi: BiKpi, rows: BiRow[], context: string) {
    returnFocus.current = document.activeElement as HTMLElement | null;
    setDrill({ title, kpi, rows, context });
  }
  function closeDrill() {
    setDrill(null);
    window.setTimeout(() => returnFocus.current?.focus(), 0);
  }
  function toggle(list: string[], id: string) { return list.includes(id) ? list.filter(x => x !== id) : [...list, id]; }

  function saveReport() {
    const name = reportName.trim();
    if (!name) { setNotice('Dê um nome ao relatório para salvar.'); return; }
    if (!biIds.length) { setNotice('Escolha pelo menos um KPI.'); return; }
    const at = new Date().toISOString();
    const existing = saved.find(r => r.name.toLowerCase() === name.toLowerCase());
    const report: BiSavedReport = { id: existing?.id ?? `r${Date.now()}`, name: name.slice(0, 80), kpis: biIds, dim, period, filters, view, createdAt: existing?.createdAt ?? at, updatedAt: at, contract: 1 };
    setSaved(list => [report, ...list.filter(r => r.id !== report.id)].slice(0, 50));
    setNotice(existing ? `Relatório “${report.name}” atualizado.` : `Relatório “${report.name}” salvo neste navegador.`);
  }
  function openReport(report: BiSavedReport) {
    setBiIds(report.kpis); setDim(report.dim); setPeriod(report.period); setFilters(report.filters || {}); setView(report.view); setReportName(report.name);
    setTab('bi'); setNotice(`Relatório “${report.name}” aberto.`);
  }

  // ------------------------------------------------------------ análise (IA ou regras) e PDF
  function reportText(): string {
    const lines: string[] = [];
    lines.push(`RELATÓRIO BI — Visão 360`, `Período: ${periodLabel}${range ? ` (${new Date(range.start).toLocaleDateString('pt-BR')} a ${now.toLocaleDateString('pt-BR')})` : ''}`, `Filtros: ${filterText}`, `Fonte: ${sourceText}`, '');
    lines.push('INDICADORES (valor atual | período anterior | variação):');
    const kpis = [...new Map([...execKpis, ...biKpis].map(k => [k.id, k])).values()];
    for (const kpi of kpis) {
      const d = compareKpi(kpi, data, range, filters, now);
      const cur = computeKpi(kpi, data, range, filters, now);
      if (cur.notApplicable) { lines.push(`- ${kpi.label}: não se aplica (${cur.notApplicable})`); continue; }
      const base = kpi.aggregate === 'ratio' ? ` [base: ${cur.numerator}/${cur.denominator}]` : kpi.aggregate === 'avg' ? ` [base: ${cur.denominator} conversas]` : '';
      lines.push(`- ${kpi.label}: ${formatValue(kpi, d.current)}${kpi.snapshot ? ' (posição atual)' : ` | anterior ${formatValue(kpi, d.previous)} | ${formatDelta(kpi, d) || 'sem comparação'}`}${base}. Fórmula: ${kpi.formula}`);
    }
    if (table.keys.length && table.columns.some(c => c.cells)) {
      lines.push('', `CRUZAMENTO POR ${DIMENSIONS.find(x => x.id === dim)?.label.toUpperCase()}:`);
      for (const key of table.keys.slice(0, 20)) {
        lines.push(`- ${key.label}: ` + table.columns.filter(c => c.cells).map(c => `${c.kpi.short} ${formatValue(c.kpi, c.cells![key.key]?.value ?? (c.kpi.aggregate === 'count' ? 0 : null))}`).join('; '));
      }
    }
    if (autoInsights.length) lines.push('', 'OBSERVAÇÕES CALCULADAS:', ...autoInsights.map(i => `- ${i.text}`));
    return lines.join('\n').slice(0, 12000);
  }
  function rulesAnalysis(): string {
    const good = autoInsights.filter(i => i.tone === 'good').map(i => `- ${i.text}`);
    const bad = autoInsights.filter(i => i.tone === 'bad').map(i => `- ${i.text}`);
    const info = autoInsights.filter(i => i.tone === 'info').map(i => `- ${i.text}`);
    const leads = computeKpi(kpiById('leads')!, data, range, filters, now);
    const conv = computeKpi(kpiById('conversao')!, data, range, filters, now);
    const resumo = leads.notApplicable ? 'Os filtros escolhidos não se aplicam aos negócios.' : `No período (${periodLabel.toLowerCase()}), entraram ${formatValue(leads.kpi, leads.value)} leads, com conversão em matrícula de ${formatValue(conv.kpi, conv.value)}.`;
    return [
      `RESUMO: ${resumo}`,
      `DESTAQUES:\n${[...good, ...info].join('\n') || '- Nenhuma variação relevante (10% ou mais, com base mínima de 5 registros) em relação ao período anterior.'}`,
      `PONTOS DE ATENÇÃO:\n${bad.join('\n') || '- Nenhum ponto crítico identificado pelas regras.'}`,
      'RECOMENDAÇÕES:\n- Abra o detalhe dos indicadores que pioraram para ver os registros que explicam o resultado.\n- Compare atendentes e origens em “Meu BI” antes de mudar a distribuição de leads.\n- Mantenha as tarefas de follow-up em dia: atrasos costumam travar o funil.'
    ].join('\n\n');
  }
  async function analyze(): Promise<Analysis> {
    setAnalyzing(true);
    const fallback = rulesAnalysis();
    try {
      const response = await fetch('/api/ai/report-analysis', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ report: reportText(), fallback }) });
      if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.analysis?.text) throw new Error(body.error || 'IA indisponível');
      const a = body.analysis;
      const result: Analysis = a.provider === 'demo'
        ? { text: a.text, origin: 'demo', providerLabel: 'Modo demonstração da IA (texto por regras)', at: a.createdAt }
        : { text: a.text, origin: 'ia', providerLabel: `IA: ${a.provider === 'gemini' ? 'Gemini' : 'Ollama (no computador)'} · ${a.model}`, at: a.createdAt };
      setAnalysis(result);
      return result;
    } catch (cause) {
      const result: Analysis = { text: fallback, origin: 'regras', providerLabel: `Análise por regras (IA indisponível: ${cause instanceof Error ? cause.message : 'erro'})`, at: new Date().toISOString() };
      setAnalysis(result);
      return result;
    } finally { setAnalyzing(false); }
  }
  async function downloadPdf() {
    if (!analysis) await analyze();
    setPrinting(true);
  }

  // ------------------------------------------------------------ peças visuais
  function deltaLine(kpi: BiKpi) {
    const d = compareKpi(kpi, data, range, filters, now);
    if (kpi.snapshot) return <small className="bi-delta neutral"><Info size={14} aria-hidden/> Posição atual</small>;
    if (d.trend === 'none') return <small className="bi-delta neutral">Sem base para comparar</small>;
    const Icon = d.trend === 'up' ? ArrowUp : d.trend === 'down' ? ArrowDown : Equal;
    const tone = d.good === null ? 'neutral' : d.good ? 'good' : 'bad';
    const word = d.good === null ? '' : d.good ? ' · melhor' : ' · pior';
    return <small className={'bi-delta ' + tone}><Icon size={14} aria-hidden/>{formatDelta(kpi, d)}{word}</small>;
  }
  function formulaBox(kpi: BiKpi) {
    return <div className="bi-formula" role="note">
      <p><b>O que é:</b> {kpi.description}</p>
      <p><b>Como é calculado:</b> {kpi.formula}</p>
      <p><b>Fonte:</b> {SOURCE_LABEL[kpi.source]} · <b>Versão:</b> {kpi.version} · <b>Atualizado:</b> {loadedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</p>
    </div>;
  }
  function kpiTile(kpi: BiKpi) {
    const r = computeKpi(kpi, data, range, filters, now);
    const open = openFormula === kpi.id;
    return <article className="bi-tile" key={kpi.id}>
      <div className="bi-tile-head"><span>{kpi.label}</span>
        <button type="button" className="bi-icon-btn" aria-expanded={open} aria-label={`Como é calculado: ${kpi.label}`} onClick={() => setOpenFormula(open ? null : kpi.id)}><Info size={16}/></button>
      </div>
      {r.notApplicable ? <><strong className="bi-na">Não se aplica</strong><small className="bi-delta neutral">{r.notApplicable}</small></> : <>
        <button type="button" className="bi-tile-value" onClick={() => openDrill(kpi.label, kpi, r.rows, `${periodLabel} · ${filterText}`)} aria-label={`${kpi.label}: ${formatValue(kpi, r.value)}. Ver os ${r.rows.length} registros`}>
          <strong>{formatValue(kpi, r.value)}</strong>
        </button>
        {deltaLine(kpi)}
        <small className="bi-base">{kpi.aggregate === 'ratio' ? `${r.numerator} de ${r.denominator}` : kpi.aggregate === 'avg' ? `${r.denominator} conversas com resposta` : `${r.rows.length} registros`} · ver detalhe</small>
      </>}
      {open && formulaBox(kpi)}
    </article>;
  }

  function trendChart() {
    if (trendKpi.snapshot) return <p className="bi-empty">“{trendKpi.label}” é posição atual e não tem tendência semanal.</p>;
    const values = trend.map(t => t.result.value);
    const max = Math.max(1, ...values.map(v => v ?? 0));
    const W = 640, H = 220, pad = 28, bw = (W - pad * 2) / trend.length;
    return <figure className="bi-chart">
      <svg viewBox={`0 0 ${W} ${H + 34}`} role="img" aria-label={`${trendKpi.label} por semana, últimas 8 semanas`}>
        <line x1={pad} x2={W - pad} y1={H} y2={H} className="bi-axis"/>
        {trend.map((t, i) => {
          const v = t.result.value;
          const h = v === null ? 0 : Math.max(2, (v / max) * (H - 36));
          const x = pad + i * bw + bw * 0.18, w = bw * 0.64;
          return <g key={t.start} className="bi-col" tabIndex={0} role="button" aria-label={`Semana de ${t.label}: ${formatValue(trendKpi, v)}. Ver registros`}
            onClick={() => openDrill(`${trendKpi.label} · semana de ${t.label}`, trendKpi, t.result.rows, filterText)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrill(`${trendKpi.label} · semana de ${t.label}`, trendKpi, t.result.rows, filterText); } }}>
            <title>{`Semana de ${t.label}: ${formatValue(trendKpi, v)}`}</title>
            <rect x={pad + i * bw} y={0} width={bw} height={H} className="bi-hit"/>
            {v !== null && <rect x={x} y={H - h} width={w} height={h} rx={4} className="bi-bar"/>}
            <text x={x + w / 2} y={v === null ? H - 6 : H - h - 7} textAnchor="middle" className="bi-val">{v === null ? '—' : formatValue(trendKpi, v)}</text>
            <text x={x + w / 2} y={H + 22} textAnchor="middle" className="bi-lbl">{t.label}</text>
          </g>;
        })}
      </svg>
      <figcaption>Cada coluna é uma semana (7 dias), a última termina hoje. Clique numa coluna para ver os registros.</figcaption>
    </figure>;
  }

  function bars({ rows, kpi, onPick }: { rows: Array<{ key: string; label: string; value: number | null; n: number }>; kpi: BiKpi; onPick: (key: string) => void }) {
    const max = Math.max(1, ...rows.map(r => r.value ?? 0));
    if (!rows.length) return <p className="bi-empty">Sem registros neste recorte.</p>;
    return <ul className="bi-hbars">
      {rows.map(r => <li key={r.key}>
        <button type="button" onClick={() => onPick(r.key)} aria-label={`${r.label}: ${formatValue(kpi, r.value)}. Ver registros`}>
          <span className="bi-hbar-label">{r.label}</span>
          <span className="bi-hbar-track" aria-hidden><i style={{ width: `${r.value === null ? 0 : Math.max(1.5, r.value / max * 100)}%` }}/></span>
          <b>{formatValue(kpi, r.value)}</b>
        </button>
      </li>)}
    </ul>;
  }
  function cellRows(t: BiCrossTable, col: BiCrossTable['columns'][number]) {
    return t.keys.map(k => ({ key: k.key, label: k.label, value: col.cells?.[k.key]?.value ?? (col.kpi.aggregate === 'count' ? 0 : null), n: col.cells?.[k.key]?.rows.length ?? 0 }))
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  }

  const dimLabel = DIMENSIONS.find(d => d.id === dim)?.label ?? dim;
  const grouped = (['deals', 'conversations', 'activities'] as BiSource[]).map(source => ({ source, kpis: KPI_CATALOG.filter(k => k.source === source) }));

  // ------------------------------------------------------------ render
  const toolbar = <div className="bi-toolbar" role="group" aria-label="Filtros do BI">
    <label>Período<select value={period} onChange={e => setPeriod(e.target.value as BiPeriod)}>{PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
    <label>Atendente<select value={filters.owner || ''} onChange={e => setFilters(f => ({ ...f, owner: e.target.value || undefined }))}><option value="">Todos</option>{ownerOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
    <label>Origem<select value={filters.origin || ''} onChange={e => setFilters(f => ({ ...f, origin: e.target.value || undefined }))}><option value="">Todas</option>{data.origins.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
    <label>Curso<select value={filters.course || ''} onChange={e => setFilters(f => ({ ...f, course: e.target.value || undefined }))}><option value="">Todos</option>{courseOptions.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
    <label className="bi-switch"><input type="checkbox" checked={useSample} onChange={e => setUseSample(e.target.checked)}/> Usar dados fictícios de exemplo</label>
    <span className="bi-toolbar-actions">
      <button type="button" className="bi-btn" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Atualizar</button>
      <button type="button" className="bi-btn" onClick={() => void analyze()} disabled={analyzing}><Brain size={15}/> {analyzing ? 'Analisando…' : 'Analisar com IA'}</button>
      <button type="button" className="bi-btn primary" onClick={() => void downloadPdf()} disabled={analyzing}><FileDown size={15}/> Baixar PDF</button>
    </span>
  </div>;

  return <section className={'bi360' + (printing ? ' bi-printing' : '')} aria-label="Visão 360: inteligência e relatórios">
    <div className="bi-head">
      <div><h2>Inteligência e relatórios</h2><p>{sourceText}. Atualizado às {loadedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}. Cada número abre os registros que o compõem.</p></div>
      {useSample && <span className="bi-sample-tag" role="status">DADOS FICTÍCIOS</span>}
    </div>
    <div className="bi-tabs" role="tablist" aria-label="Áreas da Visão 360">
      {([['exec', 'Visão executiva', Sparkles], ['bi', 'Meu BI', ListChecks], ['ops', 'Operação', BarChart3]] as const).map(([id, label, Icon]) =>
        <button key={id} role="tab" type="button" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => { setTab(id); setDrill(null); }}><Icon size={16} aria-hidden/> {label}</button>)}
    </div>
    {tab !== 'ops' && toolbar}
    {error && <div className="error-banner" role="alert">{error}<button type="button" onClick={() => void load()}>Tentar novamente</button></div>}
    {notice && <p className="bi-notice" role="status">{notice} <button type="button" className="bi-link" onClick={() => setNotice('')}>Fechar</button></p>}

    {analysis && tab !== 'ops' && <section className="bi-card bi-analysis" aria-label="Análise do relatório">
      <div className="bi-card-title"><h3><Brain size={17} aria-hidden/> Análise do relatório</h3><small>{analysis.providerLabel}</small></div>
      <AnalysisText text={analysis.text}/>
      <p className="bi-footnote">A análise interpreta só os números acima; ela não calcula indicadores. Revise antes de tomar decisões.</p>
    </section>}

    {drill ? <section className="bi-card bi-drill" aria-labelledby="bi-drill-title">
      <div className="bi-card-title">
        <h3 id="bi-drill-title" tabIndex={-1} ref={drillHeading}>{drill.title}</h3>
        <button type="button" className="bi-btn" onClick={closeDrill}><ArrowLeft size={15}/> Voltar ao relatório</button>
      </div>
      <p className="bi-drill-meta">{drill.context} · {drill.rows.length} registros · resultado: <b>{formatValue(drill.kpi, computeKpiFromRows(drill.kpi, drill.rows))}</b></p>
      {drill.rows.length ? <div className="bi-table-wrap"><table className="bi-table">
        <thead><tr><th scope="col">Registro</th><th scope="col">Detalhe</th>{drill.kpi.aggregate === 'ratio' && <th scope="col">Entra no resultado?</th>}<th scope="col">Abrir</th></tr></thead>
        <tbody>{drill.rows.slice(0, 300).map(r => <tr key={r.id}>
          <td>{r.label}</td><td>{r.detail}</td>
          {drill.kpi.aggregate === 'ratio' && <td>{r.hit ? <span className="bi-yes">✓ Sim</span> : <span className="bi-no">✗ Não</span>}</td>}
          <td>{r.ref.kind === 'conversation' && onOpenConversation && !useSample ? <button type="button" className="bi-link" onClick={() => onOpenConversation(r.ref.id)}>Abrir conversa</button>
            : r.ref.kind === 'deal' && onOpenDeals && !useSample ? <button type="button" className="bi-link" onClick={onOpenDeals}>Ver em Negócios</button> : <span className="bi-muted">—</span>}</td>
        </tr>)}</tbody>
      </table>{drill.rows.length > 300 && <p className="bi-footnote">Mostrando os primeiros 300 de {drill.rows.length} registros.</p>}</div> : <p className="bi-empty">Nenhum registro neste recorte.</p>}
    </section>

    : tab === 'exec' ? <>
      {loading && !useSample ? <p className="bi-empty"><RefreshCw size={16} className="spin"/> Carregando indicadores…</p> : <>
        {!useSample && !data.deals.length && !data.conversations.length && <div className="bi-card bi-empty-state"><b>Ainda há poucos dados reais para o BI.</b><span>Marque “Usar dados fictícios de exemplo” para ver como o painel fica com volume.</span><button type="button" className="bi-btn primary" onClick={() => setUseSample(true)}>Ver com dados fictícios</button></div>}
        <div className="bi-tiles">{execKpis.map(kpi => kpiTile(kpi))}</div>
        <details className="bi-customize">
          <summary>Personalizar painel (escolha os KPIs que aparecem)</summary>
          <div className="bi-check-grid">
            {KPI_CATALOG.map(k => <label key={k.id}><input type="checkbox" checked={execIds.includes(k.id)} onChange={() => setExecIds(list => toggle(list, k.id))}/> {k.label}</label>)}
          </div>
          <button type="button" className="bi-btn" onClick={() => setExecIds(DEFAULT_EXEC)}><RotateCcw size={15}/> Restaurar padrão</button>
        </details>
        <div className="bi-grid2">
          <section className="bi-card">
            <div className="bi-card-title"><h3>Tendência semanal</h3>
              <label className="bi-inline">Indicador <select value={trendId} onChange={e => setTrendId(e.target.value)}>{KPI_CATALOG.filter(k => !k.snapshot).map(k => <option key={k.id} value={k.id}>{k.label}</option>)}</select></label>
            </div>
            {trendChart()}
          </section>
          <section className="bi-card">
            <div className="bi-card-title"><h3>Funil de matrícula</h3><small>Leads do período por etapa atual</small></div>
            {bars({ kpi: funnel.columns[0].kpi, rows: (funnel.columns[0].cells ? data.stages.map(s => ({ key: s.id, label: s.label, value: funnel.columns[0].cells![s.id]?.value ?? 0, n: funnel.columns[0].cells![s.id]?.rows.length ?? 0 })) : []),
              onPick: key => openDrill(`Leads em “${dimensionLabel('stage', key, data)}”`, funnel.columns[0].kpi, funnel.columns[0].cells?.[key]?.rows ?? [], `${periodLabel} · ${filterText}`) })}
            {funnel.columns[0].reason && <p className="bi-empty">{funnel.columns[0].reason}</p>}
          </section>
        </div>
        <section className="bi-card">
          <div className="bi-card-title"><h3>Leitura automática</h3><small>Regras fixas sobre os números acima, sem IA. Para uma análise por IA, use “Analisar com IA”.</small></div>
          {autoInsights.length ? <ul className="bi-insights">{autoInsights.map((i, idx) => <li key={idx} className={i.tone}><span className="bi-insight-tag">{i.tone === 'good' ? '✓ Positivo' : i.tone === 'bad' ? '! Atenção' : 'i Observação'}</span> {i.text}</li>)}</ul>
            : <p className="bi-empty">Nenhuma variação relevante neste período (regra: 10% ou mais, com pelo menos 5 registros no período anterior).</p>}
        </section>
      </>}
    </>

    : tab === 'bi' ? <div className="bi-builder">
      <aside className="bi-card bi-picker" aria-label="Montar relatório">
        <h3>1. Escolha os KPIs</h3>
        <p className="bi-muted">Marque os que entram no relatório. Os desmarcados ficam de fora.</p>
        {grouped.map(g => <fieldset key={g.source}><legend>{SOURCE_LABEL[g.source]}</legend>
          {g.kpis.map(k => <label key={k.id} className="bi-check"><input type="checkbox" checked={biIds.includes(k.id)} onChange={() => setBiIds(list => toggle(list, k.id))}/> <span>{k.label}{k.snapshot && <small> (posição atual)</small>}</span></label>)}
        </fieldset>)}
        <h3>2. Cruzar por</h3>
        <select value={dim} onChange={e => setDim(e.target.value as BiDimension)} aria-label="Dimensão do cruzamento">{DIMENSIONS.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}</select>
        <h3>3. Ver como</h3>
        <div className="bi-seg" role="radiogroup" aria-label="Visualização">
          <button type="button" role="radio" aria-checked={view === 'table'} className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}><Table2 size={15}/> Tabela</button>
          <button type="button" role="radio" aria-checked={view === 'bars'} className={view === 'bars' ? 'on' : ''} onClick={() => setView('bars')}><BarChart3 size={15}/> Barras</button>
        </div>
        <h3>4. Salvar</h3>
        <div className="bi-save"><input value={reportName} onChange={e => setReportName(e.target.value)} placeholder="Nome do relatório" aria-label="Nome do relatório" maxLength={80}/><button type="button" className="bi-btn primary" onClick={saveReport}><Save size={15}/> Salvar</button></div>
        {saved.length > 0 && <div className="bi-saved"><h4><Bookmark size={14} aria-hidden/> Meus relatórios</h4><ul>{saved.map(r => <li key={r.id}>
          <button type="button" className="bi-link" onClick={() => openReport(r)}>{r.name}</button>
          <small>{r.kpis.length} KPIs · por {DIMENSIONS.find(d => d.id === r.dim)?.label.toLowerCase()}</small>
          <button type="button" className="bi-icon-btn" aria-label={`Excluir relatório ${r.name}`} onClick={() => setSaved(list => list.filter(x => x.id !== r.id))}><Trash2 size={15}/></button>
        </li>)}</ul><p className="bi-footnote">Salvos só neste navegador, para sua conta. Ao abrir, os números são recalculados com os dados de agora.</p></div>}
      </aside>
      <section className="bi-card bi-result" aria-label="Resultado do relatório">
        <div className="bi-card-title"><h3>{reportName.trim() || 'Relatório personalizado'}</h3><small>{periodLabel} · {filterText} · por {dimLabel.toLowerCase()}</small></div>
        {table.warnings.length > 0 && <ul className="bi-warnings">{table.warnings.map((w, i) => <li key={i}><span aria-hidden>!</span> {w}</li>)}</ul>}
        {!biKpis.length ? <p className="bi-empty">Escolha pelo menos um KPI à esquerda.</p>
        : view === 'table' ? <div className="bi-table-wrap"><table className="bi-table bi-cross">
          <caption className="sr-only">KPIs por {dimLabel}</caption>
          <thead><tr><th scope="col">{dimLabel}</th>{table.columns.map(c => <th scope="col" key={c.kpi.id}>{c.kpi.label}</th>)}</tr></thead>
          <tbody>
            {table.keys.map(k => <tr key={k.key}><th scope="row">{k.label}</th>{table.columns.map(c => {
              if (!c.cells) return <td key={c.kpi.id} className="bi-na-cell" title={c.reason}>não cruzável</td>;
              const cell = c.cells[k.key];
              const value = cell?.value ?? (c.kpi.aggregate === 'count' ? 0 : null);
              const colMax = Math.max(1, ...Object.values(c.cells).map(x => x.value ?? 0));
              return <td key={c.kpi.id}><button type="button" className="bi-cell" disabled={!cell} onClick={() => cell && openDrill(`${c.kpi.label} · ${k.label}`, c.kpi, cell.rows, `${periodLabel} · ${filterText}`)} aria-label={`${c.kpi.label}, ${k.label}: ${formatValue(c.kpi, value)}${cell ? '. Ver registros' : ''}`}>
                <span className="bi-cell-bar" aria-hidden><i style={{ width: `${value === null ? 0 : value / colMax * 100}%` }}/></span><b>{formatValue(c.kpi, value)}</b>
                {c.kpi.aggregate === 'ratio' && cell && <small>{cell.numerator}/{cell.denominator}</small>}
              </button></td>;
            })}</tr>)}
            {!table.keys.length && <tr><td colSpan={table.columns.length + 1} className="bi-empty">Sem registros neste recorte.</td></tr>}
          </tbody>
          <tfoot><tr><th scope="row">Total</th>{table.columns.map(c => <td key={c.kpi.id}>{c.total.notApplicable ? 'não se aplica' : <button type="button" className="bi-cell total" onClick={() => openDrill(`${c.kpi.label} · total`, c.kpi, c.total.rows, `${periodLabel} · ${filterText}`)}><b>{formatValue(c.kpi, c.total.value)}</b></button>}</td>)}</tr></tfoot>
        </table></div>
        : <div className="bi-multiples">{table.columns.map(c => <section key={c.kpi.id} className="bi-multiple"><h4>{c.kpi.label}</h4>
            {c.cells ? bars({ kpi: c.kpi, rows: cellRows(table, c), onPick: key => openDrill(`${c.kpi.label} · ${dimensionLabel(dim, key, data)}`, c.kpi, c.cells?.[key]?.rows ?? [], `${periodLabel} · ${filterText}`) }) : <p className="bi-empty">{c.reason}</p>}
          </section>)}</div>}
        <details className="bi-glossary"><summary>Como cada KPI deste relatório é calculado</summary>{biKpis.map(k => <div key={k.id}><h4>{k.label}</h4>{formulaBox(k)}</div>)}</details>
      </section>
    </div>

    : <div className="bi-ops">{operation}</div>}

    {/* Versão para impressão / PDF: só aparece ao imprimir. */}
    {printing && createPortal(<div className="bi-print">
      <header><h1>PULSE CRM · Visão 360 — Relatório</h1>
        <p>Emitido em {new Date().toLocaleString('pt-BR')}{userName ? ` por ${userName}` : ''} · Período: {periodLabel}{range ? ` (${new Date(range.start).toLocaleDateString('pt-BR')} a ${now.toLocaleDateString('pt-BR')})` : ''}</p>
        <p>Filtros: {filterText} · Fonte: {sourceText}</p></header>
      <h2>Indicadores</h2>
      <table><thead><tr><th>KPI</th><th>Valor</th><th>Período anterior</th><th>Variação</th></tr></thead>
        <tbody>{[...new Map([...execKpis, ...biKpis].map(k => [k.id, k])).values()].map(k => { const d = compareKpi(k, data, range, filters, now); const r = computeKpi(k, data, range, filters, now); return <tr key={k.id}><td>{k.label}</td><td>{r.notApplicable ? 'Não se aplica' : formatValue(k, r.value)}</td><td>{k.snapshot ? 'posição atual' : formatValue(k, d.previous)}</td><td>{formatDelta(k, d) || '—'}{d.good === null ? '' : d.good ? ' (melhor)' : ' (pior)'}</td></tr>; })}</tbody></table>
      {biKpis.length > 0 && <><h2>{reportName.trim() || 'Relatório personalizado'} — por {dimLabel.toLowerCase()}</h2>
        <table><thead><tr><th>{dimLabel}</th>{table.columns.map(c => <th key={c.kpi.id}>{c.kpi.label}</th>)}</tr></thead>
          <tbody>{table.keys.map(k => <tr key={k.key}><td>{k.label}</td>{table.columns.map(c => <td key={c.kpi.id}>{!c.cells ? 'não cruzável' : formatValue(c.kpi, c.cells[k.key]?.value ?? (c.kpi.aggregate === 'count' ? 0 : null))}</td>)}</tr>)}</tbody>
          <tfoot><tr><td>Total</td>{table.columns.map(c => <td key={c.kpi.id}>{c.total.notApplicable ? '—' : formatValue(c.kpi, c.total.value)}</td>)}</tr></tfoot></table>
        {table.warnings.map((w, i) => <p key={i} className="bi-print-warn">Atenção: {w}</p>)}</>}
      <h2>Análise</h2>
      <p className="bi-print-meta">{analysis?.providerLabel ?? 'Análise por regras'}</p>
      <AnalysisText text={analysis?.text ?? ''}/>
      <h2>Como os KPIs são calculados</h2>
      {[...new Map([...execKpis, ...biKpis].map(k => [k.id, k])).values()].map(k => <p key={k.id} className="bi-print-formula"><b>{k.label} (v{k.version}):</b> {k.formula}</p>)}
      <footer>Números calculados pelo CRM a partir dos dados que a conta emissora pode ver. A análise interpreta esses números e não substitui a conferência humana.</footer>
    </div>, document.body)}
  </section>;
}

function computeKpiFromRows(kpi: BiKpi, rows: BiRow[]): number | null {
  if (kpi.aggregate === 'count') return rows.length;
  if (kpi.aggregate === 'ratio') return rows.length ? rows.filter(r => r.hit).length / rows.length * 100 : null;
  const nums = rows.map(r => r.num).filter((n): n is number => typeof n === 'number');
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

/** Mostra a análise com títulos e listas, sem interpretar HTML do texto. */
function AnalysisText({ text }: { text: string }) {
  const blocks = text.split(/\n(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ ]{4,}:)/);
  return <div className="bi-analysis-text">{blocks.map((block, i) => {
    const m = block.match(/^([A-ZÁÉÍÓÚÂÊÔÃÕÇ ]{4,}):\s*([\s\S]*)$/);
    const title = m?.[1]; const body = (m?.[2] ?? block).trim();
    const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
    const bullets = lines.filter(l => l.startsWith('- '));
    return <div key={i}>{title && <h4>{title.charAt(0) + title.slice(1).toLowerCase()}</h4>}
      {bullets.length === lines.length && bullets.length ? <ul>{bullets.map((l, j) => <li key={j}>{l.slice(2)}</li>)}</ul> : lines.map((l, j) => <p key={j}>{l.replace(/^- /, '• ')}</p>)}</div>;
  })}</div>;
}
