// Página do Cliente (PR 4 do novo layout): dados do contato, negócios dele no funil, próximo
// passo e linha do tempo das etapas. Só leitura: os negócios vêm de /api/deals, que já devolve
// apenas o que o atendente pode ver; edição continua no Pipeline.
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, BriefcaseBusiness, CalendarClock, Headset, History, MessageCircle, Phone, RefreshCw } from 'lucide-react';
import { ContactAvatar } from './ContactAvatar';
import { formatBRL } from './finish-dialog';
import { labelOf, nextStepText, ownerLabel, type UiDeal, type UiDealOrigin, type UiDealStage } from './deals-view';
import { activityTimeline, clientName, clientTimeline, dealsOfClient, formatWhen, furthestStage, mergeTimeline, nextClientStep, type UiClient } from './client-view';
import { ActivitiesPanel, type Activity } from './ActivitiesPanel';

type Props = {
  client: UiClient;
  user: { id: string; role?: string; kind?: 'user' };
  members?: Array<{id:string;name:string}>;
  onBack: () => void;
  onChat?: () => void;
  chatDisabled?: boolean;
  onOpenPipeline: () => void;
  /** Conversa do WhatsApp deste cliente: atendimentos anteriores e foto. */
  conversationId?: string;
  onOpenConversation?: (id: string) => void;
};

type ServiceCycle = { openedAt: string; closedAt: string | null; attendants: string[]; closeReason: string | null };

export function ClientDetail({ client, user, members = [], onBack, onChat, chatDisabled, onOpenPipeline, conversationId, onOpenConversation }: Props) {
  const [cycles, setCycles] = useState<ServiceCycle[] | null>(null);
  useEffect(() => {
    let alive = true;
    setCycles(null);
    if (!conversationId) { setCycles([]); return; }
    fetch('/api/conversations/' + encodeURIComponent(conversationId) + '/service-history', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : { cycles: [] })
      .then(data => { if (alive) setCycles(Array.isArray(data.cycles) ? data.cycles : []); })
      .catch(() => { if (alive) setCycles([]); });
    return () => { alive = false; };
  }, [conversationId]);
  const [deals, setDeals] = useState<UiDeal[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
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
      setError('');
    } catch {
      setError('Não foi possível carregar os negócios.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, [client.id]);

  const mine = useMemo(() => dealsOfClient(deals, client), [deals, client]);
  const person = (id: string | null) => !id ? 'ninguém' : id === user.id ? 'Você' : members.find(member => member.id === id)?.name ?? 'Outro atendente';
  const dealName = (id: string | null) => { const deal = mine.find(item => item.id === id); return deal ? deal.course || deal.name : 'Cliente'; };
  const timeline = useMemo(() => mergeTimeline(clientTimeline(mine, stages), activityTimeline(activities, dealName, person)), [mine, stages, activities, members, user.id]);
  const pending = activities.filter(item => item.kind === 'task' && !item.doneAt);
  const overdue = pending.filter(item => item.overdue);
  const next = useMemo(() => nextClientStep(mine), [mine]);
  const nextText = next ? nextStepText(next) : null;
  const stage = useMemo(() => furthestStage(mine, stages), [mine, stages]);
  const name = clientName(client);
  const email = mine.find(deal => deal.email)?.email;
  const clientKey = client.phone?.replace(/\D/g, '') || client.jid || client.id;

  return <section className="client-page">
    <div className="client-page-head">
      <button type="button" className="client-back" onClick={onBack}><ArrowLeft size={15}/> Clientes</button>
      <button type="button" className="client-refresh" onClick={() => void load()} disabled={loading} title="Atualizar"><RefreshCw size={15}/></button>
    </div>

    <div className="client-hero">
      <ContactAvatar id={conversationId} name={name} size={56} className="client-avatar"/>
      <div className="client-hero-main">
        <h2>{name}</h2>
        <p><Phone size={13}/> {client.phone || 'Telefone não identificado'}{client.whatsappName && client.whatsappName !== name ? ` · WhatsApp: ${client.whatsappName}` : ''}{email ? ` · ${email}` : ''}</p>
      </div>
      {conversationId && onOpenConversation && <button type="button" className="client-chat client-history-btn" onClick={() => onOpenConversation(conversationId)} title="Ver todas as mensagens trocadas com este cliente"><History size={15}/> Ver mensagens</button>}
      {onChat && <button type="button" className="client-chat" onClick={onChat} disabled={chatDisabled} title={chatDisabled ? 'Conecte o WhatsApp para conversar' : 'Abrir conversa com este cliente'}><MessageCircle size={15}/> Conversar</button>}
    </div>

    {error && <p className="client-error">{error}</p>}

    <div className="client-kpis">
      <div className="client-kpi"><small>Atendimentos</small><strong>{cycles === null ? '…' : cycles.length}</strong></div>
      <div className="client-kpi"><small>Negócios</small><strong>{loading ? '…' : mine.length}</strong></div>
      <div className="client-kpi"><small>Compras</small><strong>{loading ? '…' : (() => { const sold = mine.filter(deal => deal.sale); return sold.length ? `${sold.length} · ${formatBRL(sold.reduce((sum, deal) => sum + (deal.sale?.priceCents ?? 0), 0))}` : 'Nenhuma'; })()}</strong></div>
      <div className="client-kpi"><small>Etapa mais avançada</small><strong>{stage ? stage.label : '—'}</strong></div>
      <div className={`client-kpi${nextText?.late ? ' late' : ''}`}><small><CalendarClock size={13}/> Próximo passo</small><strong>{nextText ? nextText.text : 'Nenhum agendado'}</strong></div>
      <div className={`client-kpi${overdue.length ? ' late' : ''}`}><small><AlertTriangle size={13}/> Atividades pendentes</small><strong>{loading ? '…' : overdue.length ? `${pending.length} (${overdue.length} atrasada${overdue.length > 1 ? 's' : ''})` : pending.length}</strong></div>
    </div>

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
              {deal.sale && <small className="client-sale">Venda: {deal.sale.product} · {formatBRL(deal.sale.priceCents)} · {formatWhen(deal.sale.at)}</small>}
            </li>;
          })}</ul>}
      </div>

      <div className="client-card">
        <div className="client-card-head"><h3><Headset size={16}/> Atendimentos</h3>{conversationId && onOpenConversation && <button type="button" onClick={() => onOpenConversation(conversationId)}>Ver mensagens</button>}</div>
        {cycles === null ? <p className="client-empty">Carregando…</p> : cycles.length === 0 ? <p className="client-empty">{conversationId ? 'Nenhum atendimento registrado ainda.' : 'Este cliente ainda não conversou pelo WhatsApp do CRM.'}</p> :
          <ol className="client-cycles">{cycles.map((cycle, index) => <li key={cycle.openedAt + index}>
            <div><b>{index === 0 && !cycle.closedAt ? 'Atendimento em aberto' : `Atendimento ${cycles.length - index}`}</b><span className={'cycle-state ' + (cycle.closedAt ? 'closed' : 'open')}>{cycle.closedAt ? 'Encerrado' : 'Em aberto'}</span></div>
            <small>Início: {formatWhen(cycle.openedAt)}{cycle.closedAt ? ` · Fim: ${formatWhen(cycle.closedAt)}` : ''}</small>
            <small>Atendido por: {cycle.attendants.length ? cycle.attendants.join(', ') : 'ninguém assumiu'}</small>
            {cycle.closeReason && <small>Motivo do encerramento: {cycle.closeReason}</small>}
          </li>)}</ol>}
      </div>

      <div className="client-card">
        <div className="client-card-head"><h3><History size={16}/> Linha do tempo</h3></div>
        {loading ? <p className="client-empty">Carregando…</p> : timeline.length === 0 ? <p className="client-empty">Sem movimentações no funil ainda.</p> :
          <ol className="client-timeline">{timeline.map((item, index) => <li key={`${index}-${item.at}-${item.text}`} className={item.kind}>
            <span className="client-timeline-dot"/>
            <div><b>{item.text}</b>{item.detail && <p>{item.detail}</p>}<small>{[item.dealName, item.who, formatWhen(item.at)].filter(Boolean).join(' · ')}</small></div>
          </li>)}</ol>}
      </div>
    </div>
    <ActivitiesPanel clientKey={clientKey} clientName={name} clientDeals={mine.map(deal => ({ id: deal.id, course: deal.course, name: deal.name }))} currentUserId={user.id} isAdmin={user.role === 'admin' && user.kind !== 'user'} members={members} onItemsChange={setActivities}/>
  </section>;
}
