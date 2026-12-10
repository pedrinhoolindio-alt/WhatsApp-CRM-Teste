// Notas internas e atividades do cliente (PR 5b, issue #128), dentro da página do Cliente.
// A lista vem da página (que também a usa na linha do tempo); tudo é conferido no servidor.
import { useState } from 'react';
import { ListChecks, Plus, Repeat } from 'lucide-react';
import { ActivityItem } from './ActivityItem';
import { createActivity, createCadence, deleteNote, setDone, updateActivity } from './activities-api';
import { activityRights, hasOpenCadence, mergeActivities, removeActivity, type UiActivity } from './activities-view';
import { fromLocalInput, type UiDeal } from './deals-view';

type Props = {
  clientKey: string;
  deals: UiDeal[];
  items: UiActivity[];
  setItems: (update: (prev: UiActivity[]) => UiActivity[]) => void;
  user: { id: string };
  isAdmin: boolean;
  team: Array<{ id: string; name: string }>;
  person: (id: string | null) => string;
};

export function ClientActivities({ clientKey, deals, items, setItems, user, isAdmin, team, person }: Props) {
  const [dealId, setDealId] = useState<string>(deals[0]?.id ?? '');
  const [kind, setKind] = useState<'task' | 'note'>('task');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [due, setDue] = useState('');
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showDone, setShowDone] = useState(false);
  const deal = deals.some(item => item.id === dealId) ? dealId : '';
  const nameOf = (id: string | null) => { const found = deals.find(item => item.id === id); return found ? found.course || found.name : undefined; };

  const sorted = [...items].sort((a, b) => {
    const openA = a.kind === 'task' && !a.doneAt; const openB = b.kind === 'task' && !b.doneAt;
    if (openA !== openB) return openA ? -1 : 1;
    if (openA) return (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999');
    return b.createdAt.localeCompare(a.createdAt);
  });
  const visible = showDone ? sorted : sorted.filter(item => !(item.kind === 'task' && item.doneAt));
  const doneCount = sorted.length - sorted.filter(item => !(item.kind === 'task' && item.doneAt)).length;

  async function run<T>(work: () => Promise<{ ok: true; value: T } | { ok: false; error: string; current?: UiActivity }>, apply: (value: T) => void) {
    setBusy(true); setError('');
    const result = await work();
    setBusy(false);
    if (result.ok) apply(result.value);
    else { setError(result.error); if (result.current) setItems(prev => mergeActivities(prev, [result.current!])); }
  }

  function add(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    void run(() => createActivity(clientKey, {
      kind, title, body: kind === 'note' ? body || null : null, dueAt: kind === 'task' ? fromLocalInput(due) : null,
      dealId: deal || null, ...(kind === 'task' && assignee ? { assigneeId: assignee } : {})
    }), value => { setItems(prev => mergeActivities(prev, [value])); setTitle(''); setBody(''); setDue(''); });
  }

  const cadenceOpen = hasOpenCadence(items, deal || null);

  return <div className="client-card client-activities">
    <div className="client-card-head">
      <h3><ListChecks size={16}/> Notas e atividades</h3>
      <span className="client-card-actions">
        {doneCount > 0 && <label className="activities-toggle"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)}/> Concluídas ({doneCount})</label>}
        <button type="button" onClick={() => void run(() => createCadence(clientKey, deal || null, assignee || undefined), value => setItems(prev => mergeActivities(prev, value)))} disabled={busy || cadenceOpen} title={cadenceOpen ? 'Já existe uma cadência em andamento' : 'Cria 5 tarefas: T0, D+1, D+3, D+5 e D+7'}><Repeat size={14}/> {cadenceOpen ? 'Cadência em andamento' : 'Criar cadência T0 a D+7'}</button>
      </span>
    </div>
    <form className="activity-form" onSubmit={add}>
      <div className="activity-kind" role="group" aria-label="Tipo">
        <button type="button" className={kind === 'task' ? 'active' : ''} onClick={() => setKind('task')}>Atividade</button>
        <button type="button" className={kind === 'note' ? 'active' : ''} onClick={() => setKind('note')}>Nota interna</button>
      </div>
      {deals.length > 0 && <select value={deal} onChange={e => setDealId(e.target.value)} aria-label="Negócio">
        <option value="">Sem negócio</option>
        {deals.map(item => <option key={item.id} value={item.id}>{item.course || item.name}</option>)}
      </select>}
      <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder={kind === 'task' ? 'Ex.: Ligar para confirmar a inscrição' : 'Ex.: Conversa por telefone'} aria-label="Título"/>
      {kind === 'task' ? <>
        <input type="datetime-local" value={due} onChange={e => setDue(e.target.value)} aria-label="Prazo"/>
        {team.length > 0 && <select value={assignee} onChange={e => setAssignee(e.target.value)} aria-label="Responsável">
          <option value="">Responsável: eu</option>
          {team.filter(member => member.id !== user.id).map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select>}
      </> : <textarea value={body} onChange={e => setBody(e.target.value)} maxLength={2000} rows={2} placeholder="O que foi conversado (fica só na equipe)" aria-label="Texto da nota"/>}
      <button type="submit" className="activity-add" disabled={busy || !title.trim()}><Plus size={15}/> Adicionar</button>
    </form>
    {error && <p className="client-error">{error}</p>}
    {visible.length === 0 ? <p className="client-empty">{items.length ? 'Nenhuma pendência. Marque “Concluídas” para ver o histórico.' : 'Nenhuma nota ou atividade ainda.'}</p> :
      <ul className="activity-list">{visible.map(item => <ActivityItem key={item.id} item={item} context={nameOf(item.dealId)} people={person}
        rights={activityRights(item, user.id, isAdmin)} busy={busy}
        onToggle={target => void run(() => setDone(target, !target.doneAt), value => setItems(prev => mergeActivities(prev, [value])))}
        onEdit={(target, fields) => void run(() => updateActivity(target, fields), value => setItems(prev => mergeActivities(prev, [value])))}
        onDelete={target => void run(() => deleteNote(target), () => setItems(prev => removeActivity(prev, target.id)))}/>)}</ul>}
  </div>;
}
