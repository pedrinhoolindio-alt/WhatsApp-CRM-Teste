// Tarefas, notas e cadência do cliente (PR 5b), dentro da página do Cliente. Tudo vai para o
// servidor, que confere se a conta pode editar o negócio; aqui só se mostra o resultado.
import { useEffect, useMemo, useState } from 'react';
import { ListChecks, Plus, Repeat } from 'lucide-react';
import { ActivityItem } from './ActivityItem';
import { createActivity, createCadence, loadActivities, setDone } from './activities-api';
import { hasOpenCadence, mergeActivities, type UiActivity } from './activities-view';
import { fromLocalInput, type UiDeal } from './deals-view';

export function ClientActivities({ deals }: { deals: UiDeal[] }) {
  const [items, setItems] = useState<UiActivity[]>([]);
  const [dealId, setDealId] = useState('');
  const [kind, setKind] = useState<'task' | 'note'>('task');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dealIds = useMemo(() => deals.map(deal => deal.id).join(','), [deals]);

  useEffect(() => {
    setDealId(current => deals.some(deal => deal.id === current) ? current : deals[0]?.id ?? '');
    let alive = true;
    void loadActivities().then(result => {
      if (!alive) return;
      if (result.ok) { const ids = new Set(deals.map(deal => deal.id)); setItems(result.value.filter(item => ids.has(item.dealId))); setError(''); }
      else setError(result.error);
    });
    return () => { alive = false; };
  }, [dealIds]);

  const nameOf = (id: string) => { const deal = deals.find(item => item.id === id); return deal ? deal.course || deal.name : undefined; };
  const sorted = useMemo(() => [...items].sort((a, b) => {
    const openA = a.kind === 'task' && !a.doneAt; const openB = b.kind === 'task' && !b.doneAt;
    if (openA !== openB) return openA ? -1 : 1;
    if (openA) return (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999');
    return b.createdAt.localeCompare(a.createdAt);
  }), [items]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (!dealId || !title.trim()) return;
    setBusy(true); setError('');
    const result = await createActivity(dealId, { kind, title, body: body || null, dueAt: kind === 'task' ? fromLocalInput(due) : null });
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    setItems(prev => mergeActivities(prev, [result.value]));
    setTitle(''); setBody(''); setDue('');
  }

  async function cadence() {
    if (!dealId) return;
    setBusy(true); setError('');
    const result = await createCadence(dealId);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    setItems(prev => mergeActivities(prev, result.value));
  }

  async function toggle(item: UiActivity) {
    setBusy(true); setError('');
    const result = await setDone(item, !item.doneAt);
    setBusy(false);
    if (result.ok) setItems(prev => mergeActivities(prev, [result.value]));
    else { setError(result.error); if (result.current) setItems(prev => mergeActivities(prev, [result.current!])); }
  }

  if (!deals.length) return null;
  const cadenceOpen = hasOpenCadence(items, dealId);

  return <div className="client-card client-activities">
    <div className="client-card-head">
      <h3><ListChecks size={16}/> Tarefas e notas</h3>
      <button type="button" onClick={() => void cadence()} disabled={busy || cadenceOpen} title={cadenceOpen ? 'Já existe uma cadência em andamento neste negócio' : 'Cria 5 tarefas: T0, D+1, D+3, D+5 e D+7'}><Repeat size={14}/> {cadenceOpen ? 'Cadência em andamento' : 'Criar cadência T0 a D+7'}</button>
    </div>
    <form className="activity-form" onSubmit={add}>
      {deals.length > 1 && <select value={dealId} onChange={e => setDealId(e.target.value)} aria-label="Negócio">{deals.map(deal => <option key={deal.id} value={deal.id}>{deal.course || deal.name}</option>)}</select>}
      <div className="activity-kind" role="group" aria-label="Tipo">
        <button type="button" className={kind === 'task' ? 'active' : ''} onClick={() => setKind('task')}>Tarefa</button>
        <button type="button" className={kind === 'note' ? 'active' : ''} onClick={() => setKind('note')}>Nota</button>
      </div>
      <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder={kind === 'task' ? 'Ex.: Ligar para confirmar a inscrição' : 'Ex.: Conversa por telefone'} aria-label="Título"/>
      {kind === 'task' ? <input type="datetime-local" value={due} onChange={e => setDue(e.target.value)} aria-label="Prazo"/> : <textarea value={body} onChange={e => setBody(e.target.value)} maxLength={2000} rows={2} placeholder="O que foi conversado" aria-label="Texto da nota"/>}
      <button type="submit" className="activity-add" disabled={busy || !title.trim()}><Plus size={15}/> Adicionar</button>
    </form>
    {error && <p className="client-error">{error}</p>}
    {sorted.length === 0 ? <p className="client-empty">Nenhuma tarefa ou nota ainda.</p> :
      <ul className="activity-list">{sorted.map(item => <ActivityItem key={item.id} item={item} context={deals.length > 1 ? nameOf(item.dealId) : undefined} canToggle busy={busy} onToggle={toggle}/>)}</ul>}
  </div>;
}
