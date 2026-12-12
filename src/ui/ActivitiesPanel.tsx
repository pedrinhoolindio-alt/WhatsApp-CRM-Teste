import { useCallback, useEffect, useMemo, useState } from 'react';
import { deadlineForSave, toDateTimeLocalValue } from './activity-date';
import { AlertCircle, CalendarClock, Check, ChevronRight, ClipboardList, FileText, Plus, RefreshCw, Trash2 } from 'lucide-react';

export type ActivityChange = { at: string; actorId: string; fields: string[]; action: 'updated' | 'completed' | 'reopened' };

export type Activity = {
  id: string; clientKey: string; dealId: string | null; assigneeId: string | null;
  kind: 'task' | 'note'; title: string; body: string | null; dueAt: string | null;
  cadenceStep: string | null; doneAt: string | null; doneBy: string | null;
  version: number; createdAt: string; createdBy: string; updatedAt: string; overdue: boolean; history?: ActivityChange[];
};
type Member = { id: string; name: string };
type DealOption = { id: string; course?: string | null; name?: string | null };
type ClientOption = { id: string; jid?: string; phone?: string; name?: string; whatsappName?: string; crmName?: string };

type Props = {
  clientKey?: string;
  clientName?: string;
  clientDeals?: DealOption[];
  currentUserId: string;
  isAdmin?: boolean;
  members?: Member[];
  clients?: ClientOption[];
  onOpenClient?: (client: ClientOption) => void;
  onItemsChange?: (items: Activity[]) => void;
  defaultDealId?: string;
  focusDealId?: string;
  focusClientKey?: string;
  onClearClientFilter?: () => void;
};

function digits(value: string) { return value.replace(/\D/g, ''); }
function when(value?: string | null) {
  if (!value) return 'Sem prazo';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}
function clientLabel(client?: ClientOption, key?: string) {
  return client ? (client.crmName || client.name || client.whatsappName || client.phone || key || 'Cliente') : (key || 'Cliente');
}

export function ActivitiesPanel({ clientKey, clientName, clientDeals = [], currentUserId, isAdmin = false, members = [], clients = [], onOpenClient, onItemsChange, focusClientKey = '', onClearClientFilter, defaultDealId = '', focusDealId = '' }: Props) {
  const [items, setItems] = useState<Activity[]>([]);
  const [directory, setDirectory] = useState<ClientOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [kind, setKind] = useState<'task' | 'note'>('task');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [assigneeId, setAssigneeId] = useState(currentUserId);
  const [dealId, setDealId] = useState(defaultDealId);
  const [filter, setFilter] = useState<'open' | 'overdue' | 'done' | 'all'>('open');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editDueAt, setEditDueAt] = useState('');
  const [editAssignee, setEditAssignee] = useState(currentUserId);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const url = clientKey ? '/api/activities?client=' + encodeURIComponent(clientKey) : '/api/activities';
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
      if (!response.ok) throw new Error(data.error || 'Não foi possível carregar as atividades.');
      const nextItems = Array.isArray(data.activities) ? data.activities : [];
      setItems(nextItems);
      onItemsChange?.(nextItems);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar atividades.');
    } finally { setLoading(false); }
  }, [clientKey, onItemsChange]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (clientKey) return;
    let active = true;
    fetch('/api/contacts', { credentials: 'same-origin' }).then(async response => {
      if (!response.ok) return [];
      const rows = await response.json().catch(() => []);
      return Array.isArray(rows) ? rows : [];
    }).then(rows => { if (active) setDirectory(rows); }).catch(() => { if (active) setDirectory([]); });
    return () => { active = false; };
  }, [clientKey]);

  const names = useMemo(() => new Map(members.map(member => [member.id, member.name])), [members]);
  const clientByKey = useMemo(() => {
    const map = new Map<string, ClientOption>();
    for (const client of [...clients, ...directory]) {
      const phone = digits(client.phone || '');
      if (phone) map.set(phone, client);
      if (client.jid) map.set(client.jid, client);
      if (client.id) map.set(client.id, client);
    }
    return map;
  }, [clients, directory]);

  const visible = useMemo(() => items.filter(item => {
    if (focusDealId && item.dealId !== focusDealId) return false;
    if (!clientKey && focusClientKey && item.clientKey !== focusClientKey) return false;
    if (!clientKey && filter === 'open' && (item.kind !== 'task' || item.doneAt)) return false;
    if (!clientKey && filter === 'overdue' && !item.overdue) return false;
    if (!clientKey && filter === 'done' && (item.kind !== 'task' || !item.doneAt)) return false;
    const query = search.trim().toLocaleLowerCase();
    if (!query) return true;
    const client = clientByKey.get(item.clientKey);
    return [item.title, item.body || '', item.clientKey, clientLabel(client, item.clientKey), names.get(item.assigneeId || '') || '']
      .some(value => value.toLocaleLowerCase().includes(query));
  }).sort((a, b) => {
    const aOpen = a.kind === 'task' && !a.doneAt;
    const bOpen = b.kind === 'task' && !b.doneAt;
    if (aOpen !== bOpen) return aOpen ? -1 : 1;
    if (aOpen) return (a.dueAt || '9999').localeCompare(b.dueAt || '9999');
    return b.createdAt.localeCompare(a.createdAt);
  }), [items, filter, search, clientByKey, names, clientKey, focusClientKey, focusDealId]);

  async function send(path: string, method: string, payload: unknown) {
    const response = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
    if (!response.ok) {
      if (response.status === 409) await load();
      throw new Error(data.error || (response.status === 409 ? 'O registro foi alterado por outra pessoa. Atualizei a lista; confira e tente novamente.' : 'Não foi possível concluir a operação.'));
    }
    return data;
  }

  async function create() {
    if (!clientKey || !title.trim() || busy) return;
    setBusy(true); setError('');
    try {
      const payload: Record<string, unknown> = { kind, title: title.trim(), body: body.trim() || undefined };
      if (kind === 'task') {
        if (dueAt) payload.dueAt = new Date(dueAt).toISOString();
        if (assigneeId) payload.assigneeId = assigneeId;
      }
      if (dealId) payload.dealId = dealId;
      await send('/api/clients/' + encodeURIComponent(clientKey) + '/activities', 'POST', payload);
      setTitle(''); setBody(''); setDueAt(''); setDealId(defaultDealId); setKind('task'); setAssigneeId(currentUserId);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível salvar.'); }
    finally { setBusy(false); }
  }

  function beginEdit(item: Activity) {
    setEditing(item.id); setEditTitle(item.title); setEditBody(item.body || '');
    setEditDueAt(toDateTimeLocalValue(item.dueAt));
    setEditAssignee(item.assigneeId || currentUserId);
  }

  async function saveEdit(item: Activity) {
    setBusy(true); setError('');
    try {
      const payload: Record<string, unknown> = { expectedVersion: item.version, fields: { title: editTitle.trim(), body: editBody.trim() || null } };
      if (item.kind === 'task') {
        (payload.fields as Record<string, unknown>).dueAt = deadlineForSave(item.dueAt, editDueAt);
        payload.assigneeId = editAssignee;
      }
      await send('/api/activities/' + encodeURIComponent(item.id), 'PUT', payload);
      setEditing(null); await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível atualizar.'); }
    finally { setBusy(false); }
  }

  async function toggleDone(item: Activity) {
    setBusy(true); setError('');
    try {
      await send('/api/activities/' + encodeURIComponent(item.id), 'PUT', { expectedVersion: item.version, done: !item.doneAt });
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível atualizar a tarefa.'); }
    finally { setBusy(false); }
  }

  async function removeNote(item: Activity) {
    if (!window.confirm('Excluir esta nota interna?')) return;
    setBusy(true); setError('');
    try {
      await send('/api/activities/' + encodeURIComponent(item.id), 'DELETE', { expectedVersion: item.version });
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível excluir a nota.'); }
    finally { setBusy(false); }
  }

  return <section className="activity-panel">
    <div className="activity-panel-head">
      <div><h3><ClipboardList size={17}/> {clientKey ? (focusDealId ? 'Atividades do negócio' : 'Notas e atividades') : 'Agenda de atividades'}</h3><p>{clientKey ? (focusDealId ? 'Atividades vinculadas exclusivamente a este negócio.' : 'Acompanhamento interno deste cliente; nada é enviado a ele.') : 'Tarefas e follow-ups dos clientes que você pode acessar.'}</p></div>
      <button type="button" className="client-refresh" onClick={() => void load()} disabled={loading}><RefreshCw size={14}/> Atualizar</button>
    </div>
    {error && <div className="activity-error"><AlertCircle size={15}/>{error}</div>}
    {clientKey && <div className="activity-compose">
      <div className="activity-compose-tabs">
        <button type="button" className={kind === 'task' ? 'active' : ''} onClick={() => setKind('task')}><CalendarClock size={14}/> Tarefa</button>
        <button type="button" className={kind === 'note' ? 'active' : ''} onClick={() => setKind('note')}><FileText size={14}/> Nota interna</button>
      </div>
      <label className="activity-field">Título<input value={title} maxLength={200} onChange={event => setTitle(event.target.value)} placeholder={kind === 'task' ? 'Ex.: Retornar sobre a matrícula' : 'Assunto da nota'}/></label>
      <label className="activity-field">Descrição / conteúdo<textarea value={body} maxLength={2000} rows={3} onChange={event => setBody(event.target.value)} placeholder={kind === 'task' ? 'Detalhes do acompanhamento (opcional)' : 'Registre o contexto interno...'}/></label>
      {kind === 'task' && <div className="activity-form-row">
        <label className="activity-field">Responsável<select value={assigneeId} onChange={event => setAssigneeId(event.target.value)}><option value={currentUserId}>{names.get(currentUserId) || 'Eu (responsável padrão)'}</option>{members.filter(member => member.id !== currentUserId).map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
        <label className="activity-field">Prazo (opcional)<input type="datetime-local" value={dueAt} onChange={event => setDueAt(event.target.value)}/></label>
      </div>}
      {clientDeals.length > 0 && !focusDealId && <label className="activity-field">Vincular ao negócio (opcional)<select value={dealId} onChange={event => setDealId(event.target.value)}><option value="">Sem vínculo</option>{clientDeals.map(deal => <option key={deal.id} value={deal.id}>{deal.course || deal.name || deal.id}</option>)}</select></label>}
      <button type="button" className="activity-primary" onClick={() => void create()} disabled={busy || !title.trim()}><Plus size={15}/> Registrar {kind === 'task' ? 'tarefa' : 'nota'}</button>
    </div>}
    {!clientKey && <div className="activity-toolbar">
      {focusClientKey && <div className="activity-filters"><span>Filtrando cliente: {clientLabel(clientByKey.get(focusClientKey), focusClientKey)}</span><button type="button" onClick={onClearClientFilter}>Mostrar todos</button></div>}
      <div className="activity-filters">{(['open','overdue','done','all'] as const).map(value => <button key={value} type="button" className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{value === 'open' ? 'Pendentes' : value === 'overdue' ? 'Atrasadas' : value === 'done' ? 'Concluídas' : 'Todas'}</button>)}</div>
      <input className="activity-search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar cliente, tarefa ou responsável..."/>
    </div>}
    {loading ? <p className="client-empty">Carregando atividades…</p> : visible.length === 0 ? <div className="activity-empty"><ClipboardList size={24}/><b>{clientKey ? 'Nenhuma nota ou atividade registrada' : 'Nenhuma atividade nesta visão'}</b><span>{clientKey ? 'Registre uma tarefa ou nota para iniciar o acompanhamento.' : 'Quando houver tarefas, elas aparecerão aqui conforme seu acesso.'}</span></div> :
      <div className="activity-list">{visible.map(item => {
        const client = clientByKey.get(item.clientKey);
        return <article className={'activity-item ' + (item.overdue ? 'overdue' : '') + (item.doneAt ? ' completed' : '')} key={item.id}>
          <div className="activity-item-icon">{item.kind === 'note' ? <FileText size={16}/> : <CalendarClock size={16}/>}</div>
          <div className="activity-item-main">
            {editing === item.id ? <>
              <label className="activity-field">Título<input value={editTitle} maxLength={200} onChange={event => setEditTitle(event.target.value)}/></label>
              <label className="activity-field">Descrição<textarea value={editBody} maxLength={2000} rows={3} onChange={event => setEditBody(event.target.value)}/></label>
              {item.kind === 'task' && <div className="activity-form-row">
                <label className="activity-field">Responsável<select value={editAssignee} onChange={event => setEditAssignee(event.target.value)}>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}{!members.some(member => member.id === editAssignee) && <option value={editAssignee}>{names.get(editAssignee) || 'Responsável atual'}</option>}</select></label>
                <label className="activity-field">Prazo<input type="datetime-local" value={editDueAt} onChange={event => setEditDueAt(event.target.value)}/></label>
              </div>}
              <div className="activity-item-actions"><button type="button" onClick={() => void saveEdit(item)} disabled={busy}>Salvar</button><button type="button" className="secondary" onClick={() => setEditing(null)}>Cancelar</button></div>
            </> : <>
              <div className="activity-item-title"><b>{item.title}</b>{item.overdue && <span className="activity-status late">Atrasada</span>}{item.doneAt && <span className="activity-status done">Concluída</span>}{item.kind === 'note' && <span className="activity-status note">Nota interna</span>}</div>
              {item.body && <p className="activity-body">{item.body}</p>}
              <div className="activity-meta">
                {!clientKey && <span>{clientLabel(client, item.clientKey)}</span>}
                <span>{item.kind === 'task' ? 'Responsável: ' + (names.get(item.assigneeId || '') || (item.assigneeId === currentUserId ? 'Você' : item.assigneeId || '—')) : 'Autor: ' + (names.get(item.createdBy) || item.createdBy)}</span>
                <span>Criada: {when(item.createdAt)}</span>
                {item.kind === 'task' && <span>Prazo: {when(item.dueAt)}</span>}
                {item.cadenceStep && <span>Cadência {item.cadenceStep}</span>}
              </div>
              <div className="activity-item-actions">
                {item.kind === 'task' && (isAdmin || item.createdBy === currentUserId || item.assigneeId === currentUserId) && <button type="button" onClick={() => void toggleDone(item)} disabled={busy}><Check size={14}/>{item.doneAt ? 'Reabrir' : 'Concluir'}</button>}
                {(isAdmin || item.createdBy === currentUserId) && <button type="button" className="secondary" onClick={() => beginEdit(item)} disabled={busy}>Editar</button>}
                {item.kind === 'note' && (isAdmin || item.createdBy === currentUserId) && <button type="button" className="danger" onClick={() => void removeNote(item)} disabled={busy}><Trash2 size={14}/> Excluir nota</button>}
                {!clientKey && onOpenClient && client && <button type="button" className="secondary" onClick={() => onOpenClient(client)}>Abrir cliente <ChevronRight size={14}/></button>}
              </div>
            </>}
          </div>
        </article>;
      })}</div>}
  </section>;
}
