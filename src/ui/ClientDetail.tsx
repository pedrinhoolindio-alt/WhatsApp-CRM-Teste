// Página do Cliente (PR 4 e PR 5b do novo layout, issue #128): dados do contato, negócios no
// funil, pendências, notas internas, atividades e uma linha do tempo única com os eventos
// comerciais, as notas e as atividades. Os negócios vêm de /api/deals e as notas/atividades de
// /api/activities?client=…, que já devolvem só o que o atendente pode ver.
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, BriefcaseBusiness, CalendarClock, History, MessageCircle, Phone, RefreshCw } from 'lucide-react';
import { loadActivities } from './activities-api';
import { clientKeyOf, type UiActivity } from './activities-view';
import { labelOf, nextStepText, ownerLabel, type UiDeal, type UiDealOrigin, type UiDealStage } from './deals-view';
import { ClientActivities } from './ClientActivities';
import { activityTimeline, clientName, clientTimeline, dealsOfClient, formatWhen, furthestStage, mergeTimeline, nextClientStep, type UiClient } from './client-view';

type Props = {
  client: UiClient;
  user: { id: string };
  isAdmin?: boolean;
  team?: Array<{ id: string; name: string }>;
  onBack: () => void;
  onChat?: () => void;
  chatDisabled?: boolean;
  onOpenPipeline: () => void;
};

export function ClientDetail({ client, user, isAdmin = false, team = [], onBack, onChat, chatDisabled, onOpenPipeline }: Props) {
  const clientKey = clientKeyOf(client);
  const [activities, setActivities] = useState<UiActivity[]>([]);
  const [deals, setDeals] = useState<UiDeal[]>([]);
  const [stages, setStages] = useState<UiDealStage[]>([]);
  const [origins, setOrigins] = useState<UiDealOrigin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    try {
      const response = await fetch('/api/deals', { credentials: 'same-origin' });
      if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setError(data.error || 'Não foi possível carregar os negócios.'); return; }
      setDeals(Array.isArray(data.deals) ? data.deals : []);
      setStages(Array.isArray(data.stages) ? data.stages : []);
      setOrigins(Array.isArray(data.origins) ? data.origins : []);
      const list = clientKey ? await loadActivities(clientKey) : { ok: true as const, value: [] };
      if (list.ok) { setActivities(list.value); setError(''); }
      else { setActivities([]); setError(list.error); }
    } catch {
      setError('Não foi possível carregar os negócios.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, [client.id]);

  const mine = useMemo(() => dealsOfClient(deals, client), [deals, client]);
  const person = (id: string | null) => !id ? 'ninguém' : id === user.id ? 'Você' : team.find(member => member.id === id)?.name ?? 'Outro atendente';
  const dealName = (id: string | null) => { const deal = mine.find(item => item.id === id); return deal ? deal.course || deal.name : 'Cliente'; };
  const timeline = useMemo(() => mergeTimeline(clientTimeline(mine, stages), activityTimeline(activities, dealName, person)), [mine, stages, activities, team]);
  const pending = activities.filter(item => item.kind === 'task' && !item.doneAt);
  const late = pending.filter(item => item.overdue);
  const next = useMemo(() => nextClientStep(mine), [mine]);
  const nextText = next ? nextStepText(next) : null;
  const stage = useMemo(() => furthestStage(mine, stages), [mine, stages]);
  const name = clientName(client);
  const email = mine.find(deal => deal.email)?.email;

  return <section className="client-page">
    <div className="client-page-head">
      <button type="button" className="client-back" onClick={onBack}><ArrowLeft size={15}/> Clientes</button>
      <button type="button" className="client-refresh" onClick={() => void load()} disabled={loading} title="Atualizar"><RefreshCw size={15}/></button>
    </div>

    <div className="client-hero">
      <div className="client-avatar">{name.slice(0, 1).toUpperCase()}</div>
      <div className="client-hero-main">
        <h2>{name}</h2>
        <p><Phone size={13}/> {client.phone || 'Telefone não identificado'}{client.whatsappName && client.whatsappName !== name ? ` · WhatsApp: ${client.whatsappName}` : ''}{email ? ` · ${email}` : ''}</p>
      </div>
      {onChat && <button type="button" className="client-chat" onClick={onChat} disabled={chatDisabled} title={chatDisabled ? 'Conecte o WhatsApp para conversar' : 'Abrir conversa com este cliente'}><MessageCircle size={15}/> Conversar</button>}
    </div>

    {error && <p className="client-error">{error}</p>}

    <div className="client-kpis">
      <div className="client-kpi"><small>Negócios</small><strong>{loading ? '…' : mine.length}</strong></div>
      <div className="client-kpi"><small>Etapa mais avançada</small><strong>{stage ? stage.label : '—'}</strong></div>
      <div className={`client-kpi${nextText?.late ? ' late' : ''}`}><small><CalendarClock size={13}/> Próximo passo</small><strong>{nextText ? nextText.text : 'Nenhum agendado'}</strong></div>
      <div className={`client-kpi${late.length ? ' late' : ''}`}><small><AlertTriangle size={13}/> Atividades pendentes</small><strong>{loading ? '…' : late.length ? `${pending.length} (${late.length} atrasada${late.length > 1 ? 's' : ''})` : pending.length}</strong></div>
    </div>

    {!loading && clientKey && <ClientActivities key={clientKey} clientKey={clientKey} deals={mine} items={activities} setItems={setActivities} user={user} isAdmin={isAdmin} team={team} person={person}/>}

    <div className="client-grid">
      <div className="client-card">
        <div className="client-card-head"><h3><BriefcaseBusiness size={16}/> Negócios</h3><button type="button" onClick={onOpenPipeline}>Abrir funil</button></div>
        {loading ? <p className="client-empty">Carregando…</p> : mine.length === 0 ? <p className="client-empty">Nenhum negócio com este telefone que você possa ver. Cadastre pelo funil de negócios.</p> :
          <ul className="client-deals">{mine.map(deal => {
            const step = nextStepText(deal);
            return <li key={deal.id}>
              <div><b>{deal.course || 'Curso não informado'}</b><span className="deal-stage-pill">{labelOf(stages, deal.stage)}</span></div>
              <small>{labelOf(origins, deal.origin)}{deal.campaign ? ` · ${deal.campaign}` : ''} · {ownerLabel(deal.ownerId, user.id)}</small>
              {deal.objective && <small>Objetivo: {deal.objective}</small>}
              {step && <small className={step.late ? 'late' : ''}>Próximo passo: {step.text}</small>}
            </li>;
          })}</ul>}
      </div>

      <div className="client-card">
        <div className="client-card-head"><h3><History size={16}/> Linha do tempo</h3></div>
        {loading ? <p className="client-empty">Carregando…</p> : timeline.length === 0 ? <p className="client-empty">Sem movimentações ainda.</p> :
          <ol className="client-timeline">{timeline.map((item, index) => <li key={`${index}-${item.at}-${item.text}`} className={item.kind}>
            <span className="client-timeline-dot"/>
            <div><b>{item.text}</b>{item.detail && <p>{item.detail}</p>}<small>{[item.dealName, item.who, formatWhen(item.at)].filter(Boolean).join(' · ')}</small></div>
          </li>)}</ol>}
      </div>
    </div>
  </section>;
}
