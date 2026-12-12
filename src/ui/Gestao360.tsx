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

const DEFAULT_EXEC = ['leads', 'matriculas', 'conversao', 'primeira_resposta', 'atendimentos', 'tarefas_atrasadas'];
const DEFAULT_BI = ['leads', 'matriculas', 'conversao'];
const PERIOD_SHORT: Record<BiPeriod, string> = { '7d': '7 dias', '30d': '30 dias', '90d': '90 dias', mes: 'Este mês', ano: 'Este ano', tudo: 'Tudo' };

async function readJson(path: string) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Não foi possível carregar os dados do BI.');
  return data;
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
  const [execIds, setExecIds] = useState<string[]>(DEFAULT_EXEC);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [trendId, setTrendId] = useState('leads');
  const [biIds, setBiIds] = useState<string[]>(DEFAULT_BI);
  const [dim, setDim] = useState<BiDimension>('owner');
  const [view, setView] = useState<'table' | 'bars'>('table');
  const [saved, setSaved] = useState<BiSavedReport[]>([]);
  const [reportName, setReportName] = useState('');
  const [notice, setNotice] = useState('');
  const [drill, setDrill] = useState<Drill | null>(null);
  const [openFormula, setOpenFormula] = useState<string | null>(null);
  const [trendHover, setTrendHover] = useState<number | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const preferencesSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const drillHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  async function load() {
    setLoading(true); setError('');
    try {
      const [dealData, activityData] = await Promise.all([readJson('/api/deals'), readJson('/api/activities')]);
      try {
        const preferenceData = await readJson('/api/bi/preferences');
        let preferences = preferenceData.preferences || {};
        // Migração única e conservadora do Meu BI antigo: só ocorre quando ainda não há
        // arquivo do usuário no servidor. O localStorage original não é apagado.
        if (preferenceData.stored === false) {
          let legacyExec: unknown = null;
          let legacyReports: BiSavedReport[] = [];
          try { legacyExec = JSON.parse(localStorage.getItem('pulse.bi.exec.v1') || 'null'); } catch { /* legado inválido */ }
          try { legacyReports = parseSavedReports(localStorage.getItem('pulse.bi.reports.v1')); } catch { /* legado inválido */ }
          const migrated = {
            execIds: isIdList(legacyExec) ? legacyExec : preferences.execIds,
            savedReports: legacyReports.length ? legacyReports : (preferences.savedReports || [])
          };
          if ((isIdList(legacyExec) && legacyExec.length) || legacyReports.length) {
            const savedResponse = await fetch('/api/bi/preferences', {
              method: 'PUT', credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(migrated)
            });
            if (!savedResponse.ok) throw new Error('Não foi possível migrar suas preferências antigas do BI.');
            preferences = (await savedResponse.json()).preferences || migrated;
            setNotice('Preferências anteriores do Meu BI migradas para sua conta. O dado antigo foi preservado no navegador.');
          }
        }
        if (isIdList(preferences.execIds)) setExecIds(preferences.execIds);
        setSaved(parseSavedReports(JSON.stringify(preferences.savedReports || [])));
        setPreferencesReady(true);
      } catch (cause) {
        // A falha nas preferências não deve derrubar os indicadores nem sobrescrever dados salvos.
        setNotice(cause instanceof Error ? cause.message : 'Não foi possível carregar as preferências do BI.');
      }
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
  useEffect(() => {
    if (!preferencesReady) return;
    const snapshot = JSON.stringify({ execIds, savedReports: saved });
    preferencesSaveQueue.current = preferencesSaveQueue.current
      .catch(() => undefined)
      .then(async () => {
        const response = await fetch('/api/bi/preferences', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: snapshot });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || 'Não foi possível salvar as preferências do BI.');
        }
      })
      .catch(cause => setNotice(cause instanceof Error ? cause.message : 'Falha ao salvar preferências do BI.'));
  }, [preferencesReady, execIds, saved]);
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
    setNotice(existing ? `Relatório “${report.name}” atualizado.` : `Relatório “${report.name}” salvo na sua conta.`);
  }
  function openReport(report: BiSavedReport) {
    setBiIds(report.kpis); setDim(report.dim); setPeriod(report.period); setFilters(report.filters || {}); setView(report.view); setReportName(report.name);
    setTab('bi'); setNotice(`Relatório “${report.name}” aberto.`);
  }

  // ------------------------------------------------------------ análise (IA ou regras) e PDF
  /** Payload estruturado para a análise: só ids de KPI, números e chaves de dimensão. */
  function reportPayload() {
    const kpis = [...new Map([...execKpis, ...biKpis].map(k => [k.id, k])).values()].flatMap(kpi => {
      const cur = computeKpi(kpi, data, range, filters, now);
      if (cur.notApplicable) return [];
      const d = compareKpi(kpi, data, range, filters, now);
      return [{ id: kpi.id, value: cur.value, previous: d.previous, ...(cur.numerator !== undefined ? { numerator: cur.numerator } : {}), ...(cur.denominator !== undefined ? { denominator: cur.denominator } : {}) }];
    });
    const allowedDims = ['owner', 'origin', 'stage', 'month', 'course'];
    const cols = table.columns.filter(c => c.cells);
    const breakdown = allowedDims.includes(dim) && cols.length && table.keys.length
      ? { dim, rows: table.keys.slice(0, 30).map(k => ({ key: k.key, values: Object.fromEntries(cols.map(c => [c.kpi.id, c.cells![k.key]?.value ?? (c.kpi.aggregate === 'count' ? 0 : null)])) })) }
      : undefined;
    return {
      period, sample: useSample,
      filters: (['owner', 'origin', 'course'] as const).filter(f => filters[f]),
      kpis,
      ...(breakdown ? { breakdown } : {})
    };
  }
  async function analyze(purpose: 'screen' | 'pdf' = 'screen'): Promise<Analysis | null> {
    setAnalyzing(true);
    try {
      const response = await fetch('/api/ai/report-analysis', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose, report: reportPayload() }) });
      if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.analysis?.text) throw new Error(body.error || 'Não foi possível gerar a análise.');
      const a = body.analysis;
      const providerLabel = a.provider === 'regras' ? `Análise por regras (${a.model === 'ia-desligada' ? 'IA desligada neste ambiente' : 'IA indisponível agora'})`
        : a.provider === 'demo' ? 'Modo demonstração da IA (texto por regras)'
        : `IA: ${a.provider === 'gemini' ? 'Gemini' : 'Ollama (no computador)'} · ${a.model}`;
      const result: Analysis = { text: a.text, origin: a.provider === 'regras' ? 'regras' : a.provider === 'demo' ? 'demo' : 'ia', providerLabel, at: a.createdAt };
      setAnalysis(result);
      return result;
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'Não foi possível gerar a análise.');
      return null;
    } finally { setAnalyzing(false); }
  }
  async function downloadPdf() {
    // Todo PDF passa pelo servidor (fica na auditoria) e leva a análise do momento.
    const result = await analyze('pdf');
    if (result) setPrinting(true);
  }

  // ------------------------------------------------------------ peças visuais
  function deltaLine(kpi: BiKpi) {
    const d = compareKpi(kpi, data, range, filters, now);
    if (kpi.snapshot) return <span className="bi-delta neutral">Posição agora</span>;
    if (d.trend === 'none') return <span className="bi-delta neutral">Sem base de comparação</span>;
    const Icon = d.trend === 'up' ? ArrowUp : d.trend === 'down' ? ArrowDown : Equal;
    const tone = d.good === null ? 'neutral' : d.good ? 'good' : 'bad';
    const main = formatDelta(kpi, d).replace(' vs. período anterior', '');
    return <span className={'bi-delta ' + tone}>
      <span className="bi-delta-chip"><Icon size={13} strokeWidth={2.6} aria-hidden/>{main}</span>
      <span className="bi-delta-text">{d.good === null ? 'vs. período anterior' : d.good ? 'melhor que o anterior' : 'pior que o anterior'}</span>
    </span>;
  }
  function formulaBox(kpi: BiKpi) {
    return <div className="bi-formula" role="note">
      <p><b>O que é.</b> {kpi.description}</p>
      <p><b>Cálculo.</b> {kpi.formula}</p>
      <p className="bi-formula-meta">{SOURCE_LABEL[kpi.source]} · versão {kpi.version} · atualizado às {loadedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</p>
    </div>;
  }
  function sparkline(kpi: BiKpi) {
    if (kpi.snapshot) return null;
    const pts = weeklySeries(kpi, data, filters, now).map(w => w.result.value);
    const vals = pts.map(v => v ?? 0);
    const max = Math.max(...vals), min = Math.min(...vals);
    const W = 120, H = 36, span = max - min || 1;
    const xy = vals.map((v, i) => [i * (W / (vals.length - 1)), H - 4 - ((v - min) / span) * (H - 8)]);
    const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const area = `${line} L${W},${H} L0,${H} Z`;
    const last = xy[xy.length - 1];
    return <svg className="bi-spark" viewBox={`0 0 ${W} ${H}`} aria-hidden focusable="false">
      <path d={area} className="bi-spark-area"/><path d={line} className="bi-spark-line"/><circle cx={last[0]} cy={last[1]} r={3} className="bi-spark-dot"/>
    </svg>;
  }
  function kpiTile(kpi: BiKpi) {
    const r = computeKpi(kpi, data, range, filters, now);
    const open = openFormula === kpi.id;
    return <article className="bi-tile" key={kpi.id}>
      <div className="bi-tile-head"><span>{kpi.label}</span>
        <button type="button" className="bi-icon-btn ghost" aria-expanded={open} aria-label={`Como é calculado: ${kpi.label}`} onClick={() => setOpenFormula(open ? null : kpi.id)}><Info size={15}/></button>
      </div>
      {r.notApplicable ? <><strong className="bi-na">Não se aplica</strong><span className="bi-base">{r.notApplicable}</span></> : <>
        <div className="bi-tile-body">
          <button type="button" className="bi-tile-value" onClick={() => openDrill(kpi.label, kpi, r.rows, `${periodLabel} · ${filterText}`)} aria-label={`${kpi.label}: ${formatValue(kpi, r.value)}. Ver os ${r.rows.length} registros`}>
            <strong>{formatValue(kpi, r.value)}</strong>
          </button>
          {sparkline(kpi)}
        </div>
        {deltaLine(kpi)}
        <span className="bi-base">{kpi.aggregate === 'ratio' ? `${r.numerator} de ${r.denominator} leads` : kpi.aggregate === 'avg' ? `${r.denominator} conversas com resposta` : `${r.rows.length} registros`}</span>
      </>}
      {open && formulaBox(kpi)}
    </article>;
  }

  function niceMax(v: number) {
    if (v <= 5) return 5;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }
  function trendChart() {
    if (trendKpi.snapshot) return <p className="bi-empty">“{trendKpi.label}” é posição atual e não tem tendência semanal.</p>;
    const values = trend.map(t => t.result.value);
    const top = trendKpi.unit === 'percent' ? 100 : niceMax(Math.max(1, ...values.map(v => v ?? 0)));
    const W = 680, H = 330, L = 44, R = 12, T = 14, B = 30;
    const iw = W - L - R, ih = H - T - B, bw = iw / trend.length;
    const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map(f => f * top);
    const y = (v: number) => T + ih - (v / top) * ih;
    const hoverIdx = trendHover;
    return <figure className="bi-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${trendKpi.label} por semana nas últimas 8 semanas`}>
        {ticks.map(t => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className={t === 0 ? 'bi-axis' : 'bi-grid'}/>
          <text x={L - 8} y={y(t) + 4} textAnchor="end" className="bi-tick">{trendKpi.unit === 'minutes' ? Math.round(t) : trendKpi.unit === 'percent' ? `${Math.round(t)}%` : new Intl.NumberFormat('pt-BR', { notation: 'compact' }).format(t)}</text></g>)}
        {trend.map((t, i) => {
          const v = t.result.value;
          const x = L + i * bw + bw * 0.22, w = bw * 0.56;
          const h = v === null ? 0 : Math.max(2, (v / top) * ih);
          const isLast = i === trend.length - 1;
          const show = hoverIdx === i || (hoverIdx === null && isLast);
          const label = `Semana de ${t.label}: ${formatValue(trendKpi, v)}`;
          const open = () => openDrill(`${trendKpi.label} · semana de ${t.label}`, trendKpi, t.result.rows, filterText);
          return <g key={t.start} className={'bi-col' + (hoverIdx === i ? ' on' : '')} tabIndex={0} role="button" aria-label={`${label}. Ver registros`}
            onMouseEnter={() => setTrendHover(i)} onMouseLeave={() => setTrendHover(null)} onFocus={() => setTrendHover(i)} onBlur={() => setTrendHover(null)}
            onClick={open} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}>
            <rect x={L + i * bw} y={T} width={bw} height={ih} className="bi-hit"/>
            {v !== null && <path className={'bi-bar' + (isLast ? ' last' : '')} d={`M${x},${T + ih} V${T + ih - h + 4} Q${x},${T + ih - h} ${x + 4},${T + ih - h} H${x + w - 4} Q${x + w},${T + ih - h} ${x + w},${T + ih - h + 4} V${T + ih} Z`}/>}
            {show && <g className="bi-tip"><rect x={Math.min(Math.max(x + w / 2 - 46, L), W - R - 92)} y={Math.max(T + ih - h - 34, 0)} width={92} height={26} rx={6}/>
              <text x={Math.min(Math.max(x + w / 2, L + 46), W - R - 46)} y={Math.max(T + ih - h - 16, 18)} textAnchor="middle">{formatValue(trendKpi, v)}</text></g>}
            <text x={x + w / 2} y={H - 8} textAnchor="middle" className="bi-lbl">{t.label}</text>
          </g>;
        })}
      </svg>
      <figcaption>Semanas de 7 dias; a última termina hoje. Passe o mouse ou use Tab para ver o valor; clique para abrir os registros.</figcaption>
      <table className="sr-only"><caption>{trendKpi.label} por semana</caption><tbody>{trend.map(t => <tr key={t.start}><th scope="row">{t.label}</th><td>{formatValue(trendKpi, t.result.value)}</td></tr>)}</tbody></table>
    </figure>;
  }

  function bars({ rows, kpi, onPick }: { rows: Array<{ key: string; label: string; value: number | null; n: number }>; kpi: BiKpi; onPick: (key: string) => void }) {
    const max = Math.max(1, ...rows.map(r => r.value ?? 0));
    if (!rows.length) return <p className="bi-empty">Sem registros neste recorte.</p>;
    return <ul className="bi-hbars">
      {rows.map(r => <li key={r.key}>
        <button type="button" onClick={() => onPick(r.key)} aria-label={`${r.label}: ${formatValue(kpi, r.value)}. Ver registros`}>
          <span className="bi-hbar-top"><span className="bi-hbar-label">{r.label}</span><b>{formatValue(kpi, r.value)}</b></span>
          <span className="bi-hbar-track" aria-hidden><i style={{ width: `${r.value === null ? 0 : Math.max(1.5, r.value / max * 100)}%` }}/></span>
        </button>
      </li>)}
    </ul>;
  }
  function funnelView() {
    const col = funnel.columns[0];
    if (!col.cells) return <p className="bi-empty">{col.reason}</p>;
    const rows = data.stages.map(s => ({ id: s.id, label: s.label, n: col.cells![s.id]?.rows.length ?? 0 }));
    // Quantos chegaram até cada etapa (ela ou depois): funil acumulado.
    const reached = rows.map((_, i) => rows.slice(i).reduce((a, r) => a + r.n, 0));
    const total = reached[0] || 0;
    if (!total) return <p className="bi-empty">Sem leads neste período.</p>;
    return <ol className="bi-funnel">
      {rows.map((r, i) => {
        const pct = reached[i] / total * 100;
        const step = i ? (reached[i - 1] ? reached[i] / reached[i - 1] * 100 : 0) : 100;
        return <li key={r.id}>
          <button type="button" onClick={() => openDrill(`Leads parados em “${r.label}”`, col.kpi, col.cells?.[r.id]?.rows ?? [], `${periodLabel} · ${filterText}`)} aria-label={`${r.label}: ${reached[i]} chegaram (${Math.round(pct)}% dos leads), ${r.n} estão nesta etapa agora. Ver registros`}>
            <span className="bi-funnel-label">{r.label}</span>
            <span className="bi-funnel-track" aria-hidden><i style={{ width: `${Math.max(2, pct)}%` }}/></span>
            <span className="bi-funnel-num"><b>{reached[i]}</b><small>{Math.round(pct)}%</small></span>
          </button>
          {i > 0 && <span className="bi-funnel-step">{step.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}% passaram da etapa anterior</span>}
        </li>;
      })}
    </ol>;
  }
  function cellRows(t: BiCrossTable, col: BiCrossTable['columns'][number]) {
    return t.keys.map(k => ({ key: k.key, label: k.label, value: col.cells?.[k.key]?.value ?? (col.kpi.aggregate === 'count' ? 0 : null), n: col.cells?.[k.key]?.rows.length ?? 0 }))
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  }

  const dimLabel = DIMENSIONS.find(d => d.id === dim)?.label ?? dim;
  const grouped = (['deals', 'conversations', 'activities'] as BiSource[]).map(source => ({ source, kpis: KPI_CATALOG.filter(k => k.source === source) }));

  // ------------------------------------------------------------ render
  const updated = loadedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const toolbar = <div className="bi-toolbar" role="group" aria-label="Filtros do BI">
    <div className="bi-periods" role="radiogroup" aria-label="Período">
      {PERIODS.map(p => <button key={p.id} type="button" role="radio" aria-checked={period === p.id} className={period === p.id ? 'on' : ''} onClick={() => setPeriod(p.id)}>{PERIOD_SHORT[p.id]}</button>)}
    </div>
    <select className="bi-chip-select" aria-label="Atendente" value={filters.owner || ''} onChange={e => setFilters(f => ({ ...f, owner: e.target.value || undefined }))}><option value="">Todos os atendentes</option>{ownerOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
    <select className="bi-chip-select" aria-label="Origem" value={filters.origin || ''} onChange={e => setFilters(f => ({ ...f, origin: e.target.value || undefined }))}><option value="">Todas as origens</option>{data.origins.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
    <select className="bi-chip-select" aria-label="Curso" value={filters.course || ''} onChange={e => setFilters(f => ({ ...f, course: e.target.value || undefined }))}><option value="">Todos os cursos</option>{courseOptions.map(c => <option key={c} value={c}>{c}</option>)}</select>
    {(filters.owner || filters.origin || filters.course) && <button type="button" className="bi-link small" onClick={() => setFilters({})}>Limpar filtros</button>}
    <span className="bi-updated">{periodLabel} · atualizado às {updated}</span>
  </div>;

  return <section className={'bi360' + (printing ? ' bi-printing' : '')} aria-label="Visão 360: inteligência e relatórios">
    <div className="bi-topbar">
      <div className="bi-tabs" role="tablist" aria-label="Áreas da Visão 360">
        {([['exec', 'Visão executiva', Sparkles], ['bi', 'Meu BI', ListChecks], ['ops', 'Operação', BarChart3]] as const).map(([id, label, Icon]) =>
          <button key={id} role="tab" type="button" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => { setTab(id); setDrill(null); }}><Icon size={16} aria-hidden/> {label}</button>)}
      </div>
      {tab !== 'ops' && <div className="bi-actions">
        <label className={'bi-sample' + (useSample ? ' on' : '')}><input type="checkbox" checked={useSample} onChange={e => setUseSample(e.target.checked)}/> {useSample ? 'Dados fictícios' : 'Ver com dados fictícios'}</label>
        <button type="button" className="bi-icon-btn" onClick={() => void load()} disabled={loading} aria-label="Atualizar dados" title="Atualizar dados"><RefreshCw size={16} className={loading ? 'spin' : ''}/></button>
        <button type="button" className="bi-btn" onClick={() => void analyze()} disabled={analyzing}><Brain size={16}/> {analyzing ? 'Analisando…' : 'Analisar com IA'}</button>
        <button type="button" className="bi-btn primary" onClick={() => void downloadPdf()} disabled={analyzing}><FileDown size={16}/> Baixar PDF</button>
      </div>}
    </div>
    {tab !== 'ops' && toolbar}
    {useSample && tab !== 'ops' && <p className="bi-sample-banner" role="status"><b>Dados fictícios.</b> Os números abaixo são de exemplo e não vêm do CRM.</p>}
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
        {!useSample && !data.deals.length && !data.conversations.length && <div className="bi-card bi-empty-state"><b>Ainda há poucos dados reais para o BI.</b><span>Veja como o painel fica com volume usando dados fictícios de exemplo.</span><button type="button" className="bi-btn primary" onClick={() => setUseSample(true)}>Ver com dados fictícios</button></div>}
        <div className="bi-section-head"><h3>Indicadores principais</h3>
          <details className="bi-customize"><summary>Personalizar</summary>
            <div className="bi-customize-pop">
              <p className="bi-muted">Escolha os KPIs do painel.</p>
              <div className="bi-check-grid">{KPI_CATALOG.map(k => <label key={k.id}><input type="checkbox" checked={execIds.includes(k.id)} onChange={() => setExecIds(list => toggle(list, k.id))}/> {k.label}</label>)}</div>
              <button type="button" className="bi-btn" onClick={() => setExecIds(DEFAULT_EXEC)}><RotateCcw size={15}/> Restaurar padrão</button>
            </div>
          </details>
        </div>
        <div className="bi-tiles">{execKpis.map(kpi => kpiTile(kpi))}</div>
        <div className="bi-grid2">
          <section className="bi-card">
            <div className="bi-card-title"><div><h3>Tendência semanal</h3><small>Últimas 8 semanas</small></div>
              <select className="bi-chip-select" aria-label="Indicador da tendência" value={trendId} onChange={e => setTrendId(e.target.value)}>{KPI_CATALOG.filter(k => !k.snapshot).map(k => <option key={k.id} value={k.id}>{k.label}</option>)}</select>
            </div>
            {trendChart()}
          </section>
          <section className="bi-card">
            <div className="bi-card-title"><div><h3>Funil de matrícula</h3><small>Leads do período que chegaram a cada etapa</small></div></div>
            {funnelView()}
          </section>
        </div>
        <section className="bi-card">
          <div className="bi-card-title"><div><h3>O que mudou</h3><small>Leitura automática por regras fixas, sem IA</small></div></div>
          {autoInsights.length ? <ul className="bi-insights">{autoInsights.map((i, idx) => <li key={idx} className={i.tone}>
            <span className="bi-insight-icon" aria-hidden>{i.tone === 'good' ? '✓' : i.tone === 'bad' ? '!' : 'i'}</span>
            <span><b className="bi-insight-tag">{i.tone === 'good' ? 'Positivo' : i.tone === 'bad' ? 'Atenção' : 'Observação'}</b>{i.text}</span>
          </li>)}</ul>
            : <p className="bi-empty">Nenhuma variação relevante neste período (10% ou mais, com pelo menos 5 registros no período anterior).</p>}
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
