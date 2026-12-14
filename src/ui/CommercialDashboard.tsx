import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, Clock3, RefreshCw, TrendingUp, Users } from 'lucide-react';

type Deal = {
  id: string; name: string; course: string | null; origin: string; stage: string;
  ownerId: string | null; createdAt: string; updatedAt: string; nextStepAt: string | null;
};
type Activity = { id: string; kind: 'task' | 'note'; doneAt: string | null; overdue?: boolean; dueAt: string | null; assigneeId?: string | null };
type Stage = { id: string; label: string };
type Origin = { id: string; label: string };

const STAGE_ORDER = ['lead_recebido', 'contato_realizado', 'interesse_qualificado', 'inscricao_iniciada', 'inscricao_concluida', 'selecao_aprovacao', 'matricula_confirmada'];

async function readJson(path: string) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Não foi possível carregar os indicadores.');
  return data;
}

function countLabel(value: number) {
  return new Intl.NumberFormat('pt-BR').format(value);
}

/**
 * personal: visão do atendente ("Meus resultados", decisão do Pedro de 14/12/2026). Conta só os
 * negócios em que ele é o responsável e as tarefas atribuídas a ele, mesmo que a conta tenha
 * caixas para ver os de outros, e não mostra o ranking por atendente.
 */
export function CommercialDashboard({ members = [], personal = false, currentUserId = '' }: { members?: Array<{ id: string; name: string }>; personal?: boolean; currentUserId?: string }) {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [stages, setStages] = useState<Stage[]>([]);
  const [origins, setOrigins] = useState<Origin[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [dealData, activityData] = await Promise.all([readJson('/api/deals'), readJson('/api/activities')]);
      const allDeals: Deal[] = Array.isArray(dealData.deals) ? dealData.deals : [];
      const allActivities: Activity[] = Array.isArray(activityData.activities) ? activityData.activities : [];
      setDeals(personal ? allDeals.filter(deal => deal.ownerId === currentUserId) : allDeals);
      setStages(Array.isArray(dealData.stages) ? dealData.stages : []);
      setOrigins(Array.isArray(dealData.origins) ? dealData.origins : []);
      setActivities(personal ? allActivities.filter(item => item.assigneeId === currentUserId) : allActivities);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao carregar os indicadores.');
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [personal, currentUserId]);

  const metrics = useMemo(() => {
    const confirmed = deals.filter(deal => deal.stage === 'matricula_confirmada').length;
    const open = deals.length - confirmed;
    const pending = activities.filter(item => item.kind === 'task' && !item.doneAt);
    const overdue = pending.filter(item => item.overdue);
    const conversion = deals.length ? confirmed / deals.length * 100 : 0;
    const byStage = STAGE_ORDER.map(id => {
      const stage = stages.find(item => item.id === id);
      return { id, label: stage?.label ?? id, count: deals.filter(deal => deal.stage === id).length };
    });
    const byCourse = new Map<string, number>();
    const byOrigin = new Map<string, number>();
    const byOwner = new Map<string, number>();
    for (const deal of deals) {
      const course = deal.course?.trim() || 'Curso não informado';
      byCourse.set(course, (byCourse.get(course) || 0) + 1);
      byOrigin.set(deal.origin, (byOrigin.get(deal.origin) || 0) + 1);
      const owner = deal.ownerId ?? 'unassigned';
      byOwner.set(owner, (byOwner.get(owner) || 0) + 1);
    }
    const maxStage = Math.max(1, ...byStage.map(item => item.count));
    const originRows = [...byOrigin.entries()].map(([id, count]) => ({ label: origins.find(item => item.id === id)?.label ?? id, count })).sort((a,b) => b.count-a.count);
    const courseRows = [...byCourse.entries()].map(([label,count]) => ({label,count})).sort((a,b) => b.count-a.count).slice(0,5);
    const ownerRows = [...byOwner.entries()].map(([id,count]) => ({ id, label: id === 'unassigned' ? 'Sem responsável' : members.find(member => member.id === id)?.name ?? 'Atendente', count })).sort((a,b) => b.count-a.count).slice(0,8);
    return { confirmed, open, pending: pending.length, overdue: overdue.length, conversion, byStage, maxStage, originRows, courseRows, ownerRows };
  }, [deals, stages, origins, activities, members]);

  return <section className="commercial-dashboard" aria-label="Indicadores comerciais">
    <div className="commercial-head">
      {personal ? <div><h2>Minhas vendas</h2><p>Indicadores dos negócios em que você é o responsável e das tarefas atribuídas a você.</p></div> : <div><h2>Desempenho comercial</h2><p>Indicadores calculados a partir dos negócios e atividades que sua conta tem permissão para visualizar.</p></div>}
      <button type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/> Atualizar</button>
    </div>
    {error && <div className="error-banner" role="alert">{error}<button type="button" onClick={() => void load()}>Tentar novamente</button></div>}
    {loading ? <div className="deals-empty"><RefreshCw size={18} className="spin"/> Atualizando indicadores…</div> : <>
      <div className="commercial-kpis">
        <article><span><Users size={17}/> Leads no funil</span><strong>{countLabel(deals.length)}</strong><small>{countLabel(metrics.open)} em andamento</small></article>
        <article><span><CheckCircle2 size={17}/> Matrículas confirmadas</span><strong>{countLabel(metrics.confirmed)}</strong><small>{metrics.conversion.toLocaleString('pt-BR',{maximumFractionDigits:1})}% {personal ? 'dos seus negócios' : 'dos negócios visíveis'}</small></article>
        <article><span><TrendingUp size={17}/> Conversão acumulada</span><strong>{metrics.conversion.toLocaleString('pt-BR',{maximumFractionDigits:1})}%</strong><small>Confirmadas ÷ total de negócios</small></article>
        <article className={metrics.overdue ? 'is-alert' : ''}><span><AlertTriangle size={17}/> Tarefas atrasadas</span><strong>{countLabel(metrics.overdue)}</strong><small>{countLabel(metrics.pending)} tarefas pendentes</small></article>
      </div>
      <div className="commercial-grid">
        <section className="commercial-card commercial-funnel">
          <div className="commercial-card-title"><div><h3>Funil de matrícula</h3><p>Quantidade de negócios em cada etapa</p></div><BookOpen size={18}/></div>
          {metrics.byStage.map(item => <div className="funnel-row" key={item.id}><div><span>{item.label}</span><b>{countLabel(item.count)}</b></div><div className="funnel-track"><i style={{width: (item.count / metrics.maxStage * 100) + '%'}}/></div></div>)}
          {!deals.length && <p className="commercial-empty">Ainda não há negócios visíveis para gerar o funil.</p>}
        </section>
        <section className="commercial-card">
          <div className="commercial-card-title"><div><h3>Interesse por curso</h3><p>Cursos com mais leads</p></div><BookOpen size={18}/></div>
          {metrics.courseRows.length ? metrics.courseRows.map(item => <div className="commercial-rank" key={item.label}><span>{item.label}</span><b>{countLabel(item.count)}</b></div>) : <p className="commercial-empty">Sem cursos informados.</p>}
        </section>
        <section className="commercial-card">
          <div className="commercial-card-title"><div><h3>Origem dos leads</h3><p>Distribuição por canal de entrada</p></div><Users size={18}/></div>
          {metrics.originRows.length ? metrics.originRows.map(item => <div className="commercial-rank" key={item.label}><span>{item.label}</span><b>{countLabel(item.count)}</b></div>) : <p className="commercial-empty">Sem origens registradas.</p>}
        </section>
        {!personal && <section className="commercial-card">
          <div className="commercial-card-title"><div><h3>Negócios por atendente</h3><p>Responsável atual de cada oportunidade</p></div><Users size={18}/></div>
          {metrics.ownerRows.length ? metrics.ownerRows.map(item => <div className="commercial-rank" key={item.id}><span>{item.label}</span><b>{countLabel(item.count)}</b></div>) : <p className="commercial-empty">Sem responsáveis registrados.</p>}
        </section>}
        <section className="commercial-card commercial-followup">
          <div className="commercial-card-title"><div><h3>Acompanhamento</h3><p>Atividades registradas no CRM</p></div><Clock3 size={18}/></div>
          <div className="followup-stat"><strong>{countLabel(metrics.pending)}</strong><span>Tarefas em aberto</span></div>
          <div className={'followup-stat ' + (metrics.overdue ? 'late' : '')}><strong>{countLabel(metrics.overdue)}</strong><span>Precisam de atenção por atraso</span></div>
          <p className="commercial-footnote">Os dados respeitam as permissões individuais. Não são estimativas de faturamento nem matrículas importadas de sistemas externos.</p>
        </section>
      </div>
    </>}
  </section>;
}
