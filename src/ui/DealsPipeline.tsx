// Pipeline comercial genérico: etapas padrão independentes do segmento da empresa, com filtros,
// quadro ou lista, cadastro, edição e troca de etapa (arrastar ou escolher). O servidor confere
// permissão e versão em cada mudança; a tela só mostra o que ele devolve.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivitiesPanel, type Activity } from './ActivitiesPanel';
import { Filter, LayoutGrid, List, Plus, RefreshCw, Search, X } from 'lucide-react';
import {
  changedFields, courseOptions, EMPTY_DEAL_FORM, EMPTY_FILTERS, fieldsOf, filterDeals, formOf, groupByStage,
  labelOf, nextStepText, nextDealTask, activityDueText, activityAssigneeLabel, ownerLabel, type DealFilters, type DealForm, type UiDeal, type UiDealOrigin, type UiDealStage
} from './deals-view';

type Props = {
  user: { id: string };
  members?: Array<{ id: string; name: string }>;
  initialDealPrefill?: { name: string; phone: string } | null;
  onInitialDealPrefillConsumed?: () => void;
};
type Editing = { mode: 'new' } | { mode: 'edit'; deal: UiDeal };

async function api(input: string, init: RequestInit = {}) {
  const response = await fetch(input, { ...init, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export function DealsPipeline({ user, members = [], initialDealPrefill = null, onInitialDealPrefillConsumed }: Props) {
  const [deals, setDeals] = useState<UiDeal[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [activityLoadError, setActivityLoadError] = useState('');
  const activityRequestId = useRef(0);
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
  const [canManageStages, setCanManageStages] = useState(false);
  const [managingStages, setManagingStages] = useState(false);
  const [stageDraft, setStageDraft] = useState<UiDealStage[]>([]);
  const [newStageName, setNewStageName] = useState('');
  const [stageError, setStageError] = useState('');
  const [savingStages, setSavingStages] = useState(false);

  async function load() {
    setLoading(true);
    const { response, data } = await api('/api/deals');
    setLoading(false);
    if (!response.ok) { setError(data.error || 'Não foi possível carregar os negócios.'); return; }
    setDeals(Array.isArray(data.deals) ? data.deals : []);
    setStages(Array.isArray(data.stages) ? data.stages : []);
    setOrigins(Array.isArray(data.origins) ? data.origins : []);
    setCanManageStages(data.canManageStages === true);
    setError('');
  }
  useEffect(() => { void load(); }, []);

  // A agenda continua sendo a fonte operacional: o pipeline apenas lê as tarefas
  // vinculadas aos negócios e nunca grava uma cópia em nextStep/nextStepAt.
  // Cada leitura recebe uma sequência; respostas antigas não podem sobrescrever uma
  // atualização mais recente feita localmente ou após recuperar o foco da tela.
  const loadActivities = useCallback(async () => {
    const requestId = ++activityRequestId.current;
    try {
      const { response, data } = await api('/api/activities', { cache: 'no-store' });
      if (requestId !== activityRequestId.current) return;
      if (!response.ok) {
        setActivityLoadError(data.error || 'Não foi possível carregar a agenda vinculada aos negócios.');
        return;
      }
      setActivities(Array.isArray(data.activities) ? data.activities : []);
      setActivityLoadError('');
    } catch {
      if (requestId === activityRequestId.current) {
        setActivityLoadError('Falha de conexão ao carregar a agenda vinculada aos negócios.');
      }
    }
  }, []);

  useEffect(() => {
    const refreshOnFocus = () => { void loadActivities(); };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshOnFocus();
    };
    refreshOnFocus();
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      activityRequestId.current += 1;
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadActivities]);

  const handleActivityItemsChange = useCallback((items: Activity[]) => {
    if (editing?.mode !== 'edit') return;
    const clientKey = (editing.deal.phone || '').replace(/\D/g, '');
    if (!clientKey) return;
    activityRequestId.current += 1;
    setActivities(previous => [...previous.filter(item => item.clientKey !== clientKey), ...items]);
    setActivityLoadError('');
  }, [editing]);

  useEffect(() => {
    if (!initialDealPrefill) return;
    setForm({ ...EMPTY_DEAL_FORM, name: initialDealPrefill.name, phone: initialDealPrefill.phone });
    setFormError('');
    setEditing({ mode: 'new' });
    onInitialDealPrefillConsumed?.();
  }, [initialDealPrefill, onInitialDealPrefillConsumed]);

  const visible = useMemo(() => filterDeals(deals, filters, user.id), [deals, filters, user.id]);
  const columns = useMemo(() => groupByStage(visible, stages), [visible, stages]);
  const courses = useMemo(() => courseOptions(deals), [deals]);
  const filtered = filters.text || filters.owner !== 'all' || filters.origin || filters.course;

  function openStageManager() {
    setStageDraft(stages.map(stage => ({ ...stage })));
    setNewStageName('');
    setStageError('');
    setManagingStages(true);
  }

  function stageIdFromLabel(label: string) {
    return label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  }

  function addStage() {
    const label = newStageName.trim();
    if (!label) return setStageError('Informe o nome da nova etapa.');
    if (label.length > 40) return setStageError('Use até 40 caracteres no nome da etapa.');
    if (stageDraft.length >= 20) return setStageError('O funil permite até 20 etapas ativas.');
    if (stageDraft.some(stage => stage.label.trim().toLocaleLowerCase('pt-BR') === label.toLocaleLowerCase('pt-BR'))) return setStageError('Já existe uma etapa com esse nome.');
    const rawBase = stageIdFromLabel(label) || 'etapa';
    const base = rawBase.length < 2 ? 'etapa_' + rawBase : rawBase;
    let id = base;
    let suffix = 2;
    while (stageDraft.some(stage => stage.id === id) || ['ganho', 'perdido'].includes(id)) id = base.slice(0, 28) + '_' + suffix++;
    setStageDraft(prev => [...prev, { id, label }]);
    setNewStageName('');
    setStageError('');
  }

  async function saveStageDraft() {
    if (savingStages) return;
    setSavingStages(true);
    setStageError('');
    try {
      const { response, data } = await api('/api/admin/pipeline-stages', { method: 'PUT', body: JSON.stringify({ stages: stageDraft }) });
      if (!response.ok) {
        const occupied = Array.isArray(data.occupiedStages) ? data.occupiedStages.join(', ') : '';
        setStageError(occupied ? (data.error + ' Etapas ocupadas: ' + occupied) : (data.error || 'Não foi possível salvar as etapas.'));
        return;
      }
      setStages(Array.isArray(data.stages) ? data.stages : stageDraft);
      setManagingStages(false);
    } catch {
      setStageError('Falha de conexão ao salvar as etapas.');
    } finally {
      setSavingStages(false);
    }
  }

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
        <label className="deals-search"><Search size={16}/><input placeholder="Buscar por nome, telefone, e-mail ou produto/serviço" value={filters.text} onChange={e => setFilters({ ...filters, text: e.target.value })} aria-label="Buscar negócios"/></label>
        <label className="deals-filter"><span>Responsável</span><select value={filters.owner} onChange={e => setFilters({ ...filters, owner: e.target.value as DealFilters['owner'] })}><option value="all">Todos</option><option value="mine">Meus</option><option value="none">Sem responsável</option></select></label>
        <label className="deals-filter"><span>Origem</span><select value={filters.origin} onChange={e => setFilters({ ...filters, origin: e.target.value })}><option value="">Todas</option>{origins.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label className="deals-filter"><span>Produto/serviço</span><select value={filters.course} onChange={e => setFilters({ ...filters, course: e.target.value })}><option value="">Todos</option>{courses.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
        {filtered && <button type="button" className="deals-clear" onClick={() => setFilters(EMPTY_FILTERS)}><Filter size={14}/> Limpar</button>}
        <div className="deals-actions">
          <div className="deals-view-toggle" role="group" aria-label="Modo de exibição">
            <button type="button" className={view === 'board' ? 'active' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}><LayoutGrid size={15}/> Quadro</button>
            <button type="button" className={view === 'list' ? 'active' : ''} aria-pressed={view === 'list'} onClick={() => setView('list')}><List size={15}/> Lista</button>
          </div>
          {canManageStages && <button type="button" className="deals-clear" onClick={openStageManager}>Gerenciar etapas</button>}
          <button type="button" className="deals-new" onClick={openNew}><Plus size={16}/> Novo negócio</button>
        </div>
      </div>
      {error && <div className="error-banner" role="alert">{error}<button type="button" onClick={() => setError('')}>Fechar</button></div>}
      {activityLoadError && <div className="error-banner" role="status">A agenda não pôde ser sincronizada: {activityLoadError}</div>}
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
                  const task = nextDealTask(activities, deal.id);
                  return <div key={deal.id} className={'deal-card' + (dragged === deal.id ? ' dragging' : '')} draggable={!busy}
                    onDragStart={e => { setDragged(deal.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', deal.id); }}
                    onDragEnd={() => { setDragged(''); setDropTarget(''); }}>
                    <button type="button" className="deal-card-open" onClick={() => openEdit(deal)} aria-label={'Abrir negócio de ' + deal.name}>
                      <span className="deal-card-top"><span className="avatar deal-avatar">{deal.name.slice(0, 1).toUpperCase()}</span><span><b>{deal.name}</b><small>{deal.course || 'Produto/serviço não informado'}</small></span></span>
                      <span className="deal-card-tags"><i>{labelOf(origins, deal.origin)}</i><i className="owner">{ownerLabel(deal.ownerId, user.id)}</i></span>
                      {next && <span className={'deal-card-next' + (next.late ? ' late' : '')}>Combinado: {next.text}{next.late ? ' · Atrasado' : ''}</span>}
                      {task && <span className={'deal-card-next' + (task.overdue ? ' late' : '')}>Agenda: {task.title} · {activityDueText(task.dueAt)} · Responsável: {activityAssigneeLabel(task, members, user.id)}{task.overdue ? ' · Atrasada' : ''}</span>}
                    </button>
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
            <thead><tr><th>Interessado</th><th>Produto/serviço</th><th>Etapa</th><th>Origem</th><th>Responsável</th><th>Próximo passo / agenda</th></tr></thead>
            <tbody>{visible.map(deal => { const next = nextStepText(deal); const task = nextDealTask(activities, deal.id); return (
              <tr key={deal.id} onClick={() => openEdit(deal)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') openEdit(deal); }}>
                <td><b>{deal.name}</b><small>{deal.phone || deal.email || ''}</small></td>
                <td>{deal.course || '—'}</td>
                <td><span className="deal-stage-pill">{labelOf(stages, deal.stage)}</span></td>
                <td>{labelOf(origins, deal.origin)}</td>
                <td>{ownerLabel(deal.ownerId, user.id)}</td>
                <td className={next?.late || task?.overdue ? 'late' : ''}>{next && <div>Combinado: {next.text}{next.late ? ' · Atrasado' : ''}</div>}{task && <div>Agenda: {task.title} · {activityDueText(task.dueAt)} · Responsável: {activityAssigneeLabel(task, members, user.id)}{task.overdue ? ' · Atrasada' : ''}</div>}{!next && !task ? '—' : null}</td>
              </tr>); })}</tbody>
          </table>
          {visible.length === 0 && <div className="deals-empty">{deals.length ? 'Nenhum negócio com esses filtros.' : 'Nenhum negócio cadastrado ainda.'}</div>}
        </div>}
      {!loading && deals.length === 0 && view === 'board' && <p className="deals-hint">Cadastre a primeira oportunidade em <b>Novo negócio</b>. Ela entra em "Novo lead".</p>}


      {managingStages && <div className="modal-backdrop" role="presentation"><section className="qr-modal deal-modal" role="dialog" aria-modal="true" aria-label="Gerenciar etapas do funil">
        <div className="deal-modal-head"><h2>Etapas do funil</h2><button type="button" onClick={() => setManagingStages(false)} aria-label="Fechar"><X size={18}/></button></div>
        <p className="deal-modal-sub">Altere nomes e ordem. Para arquivar, remova uma etapa; etapas com negócios ativos não podem ser arquivadas.</p>
        <div className="deal-form">
          {stageDraft.map((stage, index) => <div className="deal-stage-editor" key={stage.id}>
            <input aria-label={'Nome da etapa ' + stage.label} maxLength={40} value={stage.label} onChange={e => setStageDraft(prev => prev.map(item => item.id === stage.id ? { ...item, label: e.target.value } : item))}/>
            <button type="button" disabled={index === 0 || savingStages} onClick={() => setStageDraft(prev => { const next = [...prev]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })} aria-label={'Mover ' + stage.label + ' para cima'}>↑</button>
            <button type="button" disabled={index === stageDraft.length - 1 || savingStages} onClick={() => setStageDraft(prev => { const next = [...prev]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; return next; })} aria-label={'Mover ' + stage.label + ' para baixo'}>↓</button>
            <button type="button" disabled={['ganho', 'perdido'].includes(stage.id) || savingStages} onClick={() => setStageDraft(prev => prev.filter(item => item.id !== stage.id))} aria-label={'Arquivar ' + stage.label}>Arquivar</button>
          </div>)}
          <label className="deal-field"><span>Nova etapa</span><input maxLength={40} value={newStageName} onChange={e => setNewStageName(e.target.value)} placeholder="Ex.: Demonstração agendada"/></label>
          <button type="button" className="deals-clear" onClick={addStage} disabled={savingStages}>Adicionar etapa</button>
        </div>
        {stageError && <p className="deal-form-error" role="alert">{stageError}</p>}
        <div className="contact-editor-actions"><button type="button" onClick={() => setManagingStages(false)} disabled={savingStages}>Cancelar</button><button type="button" onClick={saveStageDraft} disabled={savingStages}>{savingStages ? 'Salvando...' : 'Salvar etapas'}</button></div>
      </section></div>}

      {editing && <div className="modal-backdrop" role="presentation"><form className="qr-modal deal-modal" role="dialog" aria-modal="true" aria-label={editing.mode === 'new' ? 'Novo negócio' : 'Editar negócio'} onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="deal-modal-head"><h2>{editing.mode === 'new' ? 'Novo negócio' : editing.deal.name}</h2><button type="button" onClick={() => setEditing(null)} aria-label="Fechar"><X size={18}/></button></div>
        {editing.mode === 'edit' && <p className="deal-modal-sub">{labelOf(stages, editing.deal.stage)} · {ownerLabel(editing.deal.ownerId, user.id)} · {editing.deal.stageHistory.length} registro(s) de etapa</p>}
        <div className="deal-form">
          {field('name', 'Nome do interessado *', { required: true, maxLength: 120, autoFocus: true })}
          {field('phone', 'Telefone', { inputMode: 'tel', maxLength: 20 })}
          {field('email', 'E-mail', { type: 'email', maxLength: 160 })}
          {field('course', 'Produto/serviço de interesse', { maxLength: 120 })}
          <label className="deal-field"><span>Origem *</span><select value={form.origin} onChange={e => setForm({ ...form, origin: e.target.value })}>{origins.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
          {field('campaign', 'Campanha', { maxLength: 120 })}
          {field('objective', 'Objetivo', { maxLength: 300 })}
          {field('availability', 'Disponibilidade', { maxLength: 200 })}
          {field('admissionType', 'Modalidade/condição', { maxLength: 120 })}
          {field('nextStep', 'Próximo passo combinado', { maxLength: 300 })}
          {field('nextStepAt', 'Data do próximo passo', { type: 'datetime-local' })}
        </div>
        {editing.mode === 'edit' && (editing.deal.phone || '').replace(/\D/g, '').length >= 8
          ? <ActivitiesPanel key={editing.deal.id} clientKey={(editing.deal.phone || '').replace(/\D/g, '')} clientName={editing.deal.name}
              clientDeals={[{ id: editing.deal.id, course: editing.deal.course, name: editing.deal.name }]}
              defaultDealId={editing.deal.id} focusDealId={editing.deal.id} currentUserId={user.id} onItemsChange={handleActivityItemsChange}/>
          : editing.mode === 'edit' ? <p className="deal-modal-sub">Para registrar atividades neste negócio, cadastre primeiro um telefone válido para o cliente.</p> : null}
        {formError && <p className="deal-form-error" role="alert">{formError}</p>}
        <div className="contact-editor-actions"><button type="button" onClick={() => setEditing(null)}>Cancelar</button><button type="submit" disabled={busy || !form.name.trim()}>{busy ? 'Salvando...' : 'Salvar'}</button></div>
      </form></div>}
    </section>
  );
}
