// Pipeline de negócios (PR 3 do novo layout): as 7 etapas do Senac em colunas, com filtros,
// quadro ou lista, cadastro, edição e troca de etapa (arrastar ou escolher). O servidor confere
// permissão e versão em cada mudança; a tela só mostra o que ele devolve.
import { useEffect, useMemo, useState } from 'react';
import { Filter, History, LayoutGrid, List, Plus, RefreshCw, Search, X } from 'lucide-react';
import { ContactAvatar } from './ContactAvatar';
import { SaleDialog } from './SaleDialog';
import { formatBRL } from './finish-dialog';
import {
  changedFields, courseOptions, EMPTY_DEAL_FORM, EMPTY_FILTERS, fieldsOf, filterDeals, formOf, groupByStage,
  labelOf, nextStepText, ownerLabel, revenueOf, type DealFilters, type DealForm, type UiDeal, type UiDealOrigin, type UiDealStage
} from './deals-view';

type Props = {
  user: { id: string };
  onOpenConversation?: (deal: UiDeal) => boolean;
  /** Conversa do WhatsApp deste negócio, para mostrar a foto do cliente no cartão. */
  photoIdOf?: (deal: UiDeal) => string | undefined;
  /** Abre a ficha do cliente (histórico de atendimentos, negócios e atividades). */
  onOpenClient?: (deal: UiDeal) => void;
};
type Editing = { mode: 'new' } | { mode: 'edit'; deal: UiDeal };

async function api(input: string, init: RequestInit = {}) {
  const response = await fetch(input, { ...init, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export function DealsPipeline({ user, onOpenConversation, photoIdOf, onOpenClient }: Props) {
  const [deals, setDeals] = useState<UiDeal[]>([]);
  const [stages, setStages] = useState<UiDealStage[]>([]);
  const [origins, setOrigins] = useState<UiDealOrigin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState<DealFilters>(EMPTY_FILTERS);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [dragged, setDragged] = useState('');
  const [dropTarget, setDropTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [form, setForm] = useState<DealForm>(EMPTY_DEAL_FORM);
  const [formError, setFormError] = useState('');
  const [selling, setSelling] = useState<UiDeal | null>(null);

  async function load() {
    setLoading(true);
    const { response, data } = await api('/api/deals');
    setLoading(false);
    if (!response.ok) { setError(data.error || 'Não foi possível carregar os negócios.'); return; }
    setDeals(Array.isArray(data.deals) ? data.deals : []);
    setStages(Array.isArray(data.stages) ? data.stages : []);
    setOrigins(Array.isArray(data.origins) ? data.origins : []);
    setError('');
  }
  useEffect(() => { void load(); }, []);

  const visible = useMemo(() => filterDeals(deals, filters, user.id), [deals, filters, user.id]);
  const columns = useMemo(() => groupByStage(visible, stages), [visible, stages]);
  const courses = useMemo(() => courseOptions(deals), [deals]);
  const revenue = useMemo(() => revenueOf(visible), [visible]);
  const filtered = filters.text || filters.owner !== 'all' || filters.origin || filters.course;

  function replace(deal: UiDeal) {
    setDeals(prev => prev.some(item => item.id === deal.id) ? prev.map(item => item.id === deal.id ? deal : item) : [deal, ...prev]);
  }

  async function moveTo(deal: UiDeal, stage: string) {
    if (busy || deal.stage === stage) return;
    setBusy(true); setError('');
    const { response, data } = await api(`/api/deals/${encodeURIComponent(deal.id)}/stage`, { method: 'POST', body: JSON.stringify({ stage, expectedVersion: deal.version }) });
    setBusy(false);
    if (response.ok) return replace(data.deal);
    if (response.status === 409 && data.deal) replace(data.deal);
    if (response.status === 404) await load();
    setError(data.error || 'Não foi possível mudar a etapa.');
  }

  function openNew() {
    setForm({ ...EMPTY_DEAL_FORM });
    setFormError('');
    setEditing({ mode: 'new' });
  }
  function openEdit(deal: UiDeal) {
    setForm(formOf(deal));
    setFormError('');
    setEditing({ mode: 'edit', deal });
  }

  async function save() {
    if (!editing || busy) return;
    setBusy(true); setFormError('');
    const request = editing.mode === 'new'
      ? api('/api/deals', { method: 'POST', body: JSON.stringify(fieldsOf(form)) })
      : api(`/api/deals/${encodeURIComponent(editing.deal.id)}`, { method: 'PUT', body: JSON.stringify({ expectedVersion: editing.deal.version, fields: changedFields(editing.deal, form) }) });
    const { response, data } = await request;
    setBusy(false);
    if (response.ok) { replace(data.deal); setEditing(null); return; }
    if (response.status === 409 && data.deal) { replace(data.deal); setEditing({ mode: 'edit', deal: data.deal }); setForm(formOf(data.deal)); }
    setFormError(data.error || 'Não foi possível salvar o negócio.');
  }

  const field = (key: keyof DealForm, label: string, extra: Record<string, unknown> = {}) => (
    <label className="deal-field"><span>{label}</span><input value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })} {...extra}/></label>
  );

  return (
    <section className="deals-page">
      <div className="deals-toolbar">
        <label className="deals-search"><Search size={16}/><input placeholder="Buscar por nome, telefone, e-mail ou curso" value={filters.text} onChange={e => setFilters({ ...filters, text: e.target.value })} aria-label="Buscar negócios"/></label>
        <label className="deals-filter"><span>Responsável</span><select value={filters.owner} onChange={e => setFilters({ ...filters, owner: e.target.value as DealFilters['owner'] })}><option value="all">Todos</option><option value="mine">Meus</option><option value="none">Sem responsável</option></select></label>
        <label className="deals-filter"><span>Origem</span><select value={filters.origin} onChange={e => setFilters({ ...filters, origin: e.target.value })}><option value="">Todas</option>{origins.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label className="deals-filter"><span>Curso</span><select value={filters.course} onChange={e => setFilters({ ...filters, course: e.target.value })}><option value="">Todos</option>{courses.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
        {filtered && <button type="button" className="deals-clear" onClick={() => setFilters(EMPTY_FILTERS)}><Filter size={14}/> Limpar</button>}
        <p className="deals-revenue" aria-live="polite"><b>Faturamento</b> {formatBRL(revenue.cents)} <small>({revenue.count} venda{revenue.count === 1 ? '' : 's'}{filtered ? ', com os filtros' : ''})</small></p>
        <div className="deals-actions">
          <div className="deals-view-toggle" role="group" aria-label="Modo de exibição">
            <button type="button" className={view === 'board' ? 'active' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}><LayoutGrid size={15}/> Quadro</button>
            <button type="button" className={view === 'list' ? 'active' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15}/> Lista</button>
          </div>
          <button type="button" className="deals-new" onClick={openNew}><Plus size={16}/> Novo negócio</button>
        </div>
      </div>
      {error && <div className="error-banner" role="alert">{error}<button type="button" onClick={() => setError('')}>Fechar</button></div>}
      {loading ? <div className="deals-empty"><RefreshCw size={20} className="spin"/> Carregando negócios...</div>
        : view === 'board' ? <div className="deals-board">
          {columns.map(({ stage, deals: cards }) => (
            <div key={stage.id} className={'deals-column' + (dropTarget === stage.id ? ' drop' : '')}
              onDragOver={e => { if (!dragged) return; e.preventDefault(); setDropTarget(stage.id); }}
              onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropTarget(''); }}
              onDrop={e => { e.preventDefault(); const deal = deals.find(d => d.id === dragged); setDragged(''); setDropTarget(''); if (deal) void moveTo(deal, stage.id); }}>
              <div className="deals-column-head"><b>{stage.label}</b><span>{cards.length}</span></div>
              <div className="deals-column-cards">
                {cards.map(deal => {
                  const next = nextStepText(deal);
                  return <div key={deal.id} className={'deal-card' + (dragged === deal.id ? ' dragging' : '')} draggable={!busy}
                    onDragStart={e => { setDragged(deal.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', deal.id); }}
                    onDragEnd={() => { setDragged(''); setDropTarget(''); }}>
                    <button type="button" className="deal-card-open" onClick={() => { if (!onOpenConversation?.(deal)) openEdit(deal); }} aria-label={'Abrir conversa de ' + deal.name} title="Abrir a conversa">
                      <span className="deal-card-top"><ContactAvatar id={photoIdOf?.(deal)} name={deal.name} size={34} className="deal-avatar"/><span><b>{deal.name}</b><small>{deal.course || 'Curso não informado'}</small></span></span>
                      <span className="deal-card-tags"><i>{labelOf(origins, deal.origin)}</i><i className="owner">{ownerLabel(deal.ownerId, user.id)}</i></span>
                      {next && <span className={'deal-card-next' + (next.late ? ' late' : '')}>{next.late ? 'Atrasado: ' : 'Próximo: '}{next.text}</span>}
                      {deal.sale && <span className="deal-card-sale">Venda: {deal.sale.product} · {formatBRL(deal.sale.priceCents)}</span>}
                    </button>
                    <span className="deal-card-buttons">
                      {onOpenClient && <button type="button" className="deal-card-edit" onClick={() => onOpenClient(deal)} aria-label={'Ver ficha e histórico de ' + deal.name}><History size={13}/> Ficha do cliente</button>}
                      <button type="button" className="deal-card-edit" onClick={() => openEdit(deal)}>Editar negócio</button>
                      <button type="button" className="deal-card-edit deal-card-sell" onClick={() => setSelling(deal)} aria-label={(deal.sale ? 'Corrigir venda de ' : 'Registrar venda de ') + deal.name}>{deal.sale ? 'Corrigir venda' : 'Registrar venda'}</button>
                    </span>
                    <label className="deal-card-stage">Etapa
                      <select value={deal.stage} disabled={busy} onChange={e => void moveTo(deal, e.target.value)} aria-label={'Etapa de ' + deal.name}>
                        {stages.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                      </select>
                    </label>
                  </div>;
                })}
                {cards.length === 0 && <p className="deals-column-empty">Nenhum negócio nesta etapa.</p>}
              </div>
            </div>
          ))}
        </div>
        : <div className="deals-list">
          <table>
            <thead><tr><th>Interessado</th><th>Curso</th><th>Etapa</th><th>Origem</th><th>Responsável</th><th>Próximo passo</th><th>Venda</th></tr></thead>
            <tbody>{visible.map(deal => { const next = nextStepText(deal); return (
              <tr key={deal.id} onClick={() => openEdit(deal)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') openEdit(deal); }}>
                <td><b>{deal.name}</b><small>{deal.phone || deal.email || ''}</small></td>
                <td>{deal.course || '—'}</td>
                <td><span className="deal-stage-pill">{labelOf(stages, deal.stage)}</span></td>
                <td>{labelOf(origins, deal.origin)}</td>
                <td>{ownerLabel(deal.ownerId, user.id)}</td>
                <td className={next?.late ? 'late' : ''}>{next?.text || '—'}</td>
                <td>{deal.sale ? `${deal.sale.product} · ${formatBRL(deal.sale.priceCents)}` : '—'}</td>
              </tr>); })}</tbody>
          </table>
          {visible.length === 0 && <div className="deals-empty">{deals.length ? 'Nenhum negócio com esses filtros.' : 'Nenhum negócio cadastrado ainda.'}</div>}
        </div>}
      {!loading && deals.length === 0 && view === 'board' && <p className="deals-hint">Cadastre o primeiro interessado em <b>Novo negócio</b>. Ele entra em "Lead recebido".</p>}

      {selling && <SaleDialog deal={selling} onClose={() => setSelling(null)} onSaved={deal => { replace(deal); setSelling(null); }}/>}
      {editing && <div className="modal-backdrop" role="presentation"><form className="qr-modal deal-modal" role="dialog" aria-modal="true" aria-label={editing.mode === 'new' ? 'Novo negócio' : 'Editar negócio'} onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="deal-modal-head"><h2>{editing.mode === 'new' ? 'Novo negócio' : editing.deal.name}</h2><button type="button" onClick={() => setEditing(null)} aria-label="Fechar"><X size={18}/></button></div>
        {editing.mode === 'edit' && <p className="deal-modal-sub">{labelOf(stages, editing.deal.stage)} · {ownerLabel(editing.deal.ownerId, user.id)} · {editing.deal.stageHistory.length} registro(s) de etapa</p>}
        <div className="deal-form">
          {field('name', 'Nome do interessado *', { required: true, maxLength: 120, autoFocus: true })}
          {field('phone', 'Telefone', { inputMode: 'tel', maxLength: 20 })}
          {field('email', 'E-mail', { type: 'email', maxLength: 160 })}
          {field('course', 'Curso de interesse', { maxLength: 120 })}
          <label className="deal-field"><span>Origem *</span><select value={form.origin} onChange={e => setForm({ ...form, origin: e.target.value })}>{origins.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
          {field('campaign', 'Campanha', { maxLength: 120 })}
          {field('objective', 'Objetivo', { maxLength: 300 })}
          {field('availability', 'Disponibilidade', { maxLength: 200 })}
          {field('admissionType', 'Forma de ingresso', { maxLength: 120 })}
          {field('nextStep', 'Próximo passo combinado', { maxLength: 300 })}
          {field('nextStepAt', 'Data do próximo passo', { type: 'datetime-local' })}
        </div>
        {formError && <p className="deal-form-error" role="alert">{formError}</p>}
        <div className="contact-editor-actions"><button type="button" onClick={() => setEditing(null)}>Cancelar</button><button type="submit" disabled={busy || !form.name.trim()}>{busy ? 'Salvando...' : 'Salvar'}</button></div>
      </form></div>}
    </section>
  );
}
