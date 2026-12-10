// Página Atividades (PR 5b do novo layout, issue #128): a agenda de acompanhamento. Tarefas
// dos clientes que o atendente vê, em grupos (atrasadas, hoje, próximas, sem prazo,
// concluídas); por padrão só as que estão com ele. Criar nota, tarefa e cadência fica na página
// do Cliente.
import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, RefreshCw } from 'lucide-react';
import { ActivityItem } from './ActivityItem';
import { loadActivities, setDone } from './activities-api';
import { activityRights, bucketTasks, mergeActivities, type UiActivity } from './activities-view';
import type { UiDeal } from './deals-view';

export function ActivitiesPage({ user, isAdmin, team, onOpenPipeline }: { user: { id: string }; isAdmin: boolean; team: Array<{ id: string; name: string }>; onOpenPipeline: () => void }) {
  const [onlyMine, setOnlyMine] = useState(true);
  const [items, setItems] = useState<UiActivity[]>([]);
  const [deals, setDeals] = useState<Record<string, UiDeal>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showDone, setShowDone] = useState(false);

  async function load() {
    setLoading(true);
    const [list, dealsRes] = await Promise.all([loadActivities(), fetch('/api/deals', { credentials: 'same-origin' }).then(r => r.json().catch(() => ({}))).catch(() => ({}))]);
    setLoading(false);
    if (!list.ok) { setError(list.error); return; }
    setItems(list.value);
    const map: Record<string, UiDeal> = {};
    for (const deal of Array.isArray(dealsRes.deals) ? dealsRes.deals : []) map[deal.id] = deal;
    setDeals(map);
    setError('');
  }
  useEffect(() => { void load(); }, []);

  const person = (id: string | null) => !id ? 'ninguém' : id === user.id ? 'Você' : team.find(member => member.id === id)?.name ?? 'Outro atendente';
  const buckets = useMemo(() => bucketTasks(onlyMine ? items.filter(item => item.assigneeId === user.id) : items), [items, onlyMine, user.id]);
  const contextOf = (item: UiActivity) => { const deal = item.dealId ? deals[item.dealId] : undefined; return deal ? [deal.name, deal.course].filter(Boolean).join(' · ') : `Cliente ${item.clientKey}`; };

  async function toggle(item: UiActivity) {
    setBusy(true); setError('');
    const result = await setDone(item, !item.doneAt);
    setBusy(false);
    if (result.ok) setItems(prev => mergeActivities(prev, [result.value]));
    else { setError(result.error); if (result.current) setItems(prev => mergeActivities(prev, [result.current!])); }
  }

  const groups: Array<{ key: keyof typeof buckets; title: string; empty?: string }> = [
    { key: 'late', title: 'Atrasadas' }, { key: 'today', title: 'Hoje' }, { key: 'upcoming', title: 'Próximas' }, { key: 'noDate', title: 'Sem prazo' }
  ];
  const openCount = buckets.late.length + buckets.today.length + buckets.upcoming.length + buckets.noDate.length;

  return <section className="activities-page">
    <div className="activities-toolbar">
      <div className="activities-summary">
        <span className="late"><b>{buckets.late.length}</b> atrasadas</span>
        <span><b>{buckets.today.length}</b> para hoje</span>
        <span><b>{openCount}</b> abertas</span>
      </div>
      <label className="activities-toggle"><input type="checkbox" checked={onlyMine} onChange={e => setOnlyMine(e.target.checked)}/> Só as minhas</label>
      <label className="activities-toggle"><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)}/> Mostrar concluídas</label>
      <button type="button" className="client-refresh" onClick={() => void load()} disabled={loading} title="Atualizar"><RefreshCw size={15}/></button>
    </div>
    {error && <p className="client-error">{error}</p>}
    {loading ? <p className="client-empty">Carregando…</p> : openCount === 0 && !showDone ? <div className="module-empty"><CalendarClock size={28}/><b>Nenhuma atividade pendente{onlyMine ? ' com você' : ''}</b><span>Crie atividades, notas internas ou a cadência T0 a D+7 na página de cada cliente.</span><button type="button" className="activities-link" onClick={onOpenPipeline}>Abrir funil de negócios</button></div> :
      <div className="activities-groups">
        {groups.filter(group => buckets[group.key].length).map(group => <div key={group.key} className={`activities-group ${group.key}`}>
          <h3>{group.title} <span>{buckets[group.key].length}</span></h3>
          <ul className="activity-list">{buckets[group.key].map(item => <ActivityItem key={item.id} item={item} context={contextOf(item)} people={person} rights={activityRights(item, user.id, isAdmin)} busy={busy} onToggle={toggle}/>)}</ul>
        </div>)}
        {showDone && <div className="activities-group done"><h3>Concluídas <span>{buckets.done.length}</span></h3>
          {buckets.done.length ? <ul className="activity-list">{buckets.done.map(item => <ActivityItem key={item.id} item={item} context={contextOf(item)} people={person} rights={activityRights(item, user.id, isAdmin)} busy={busy} onToggle={toggle}/>)}</ul> : <p className="client-empty">Nenhuma tarefa concluída ainda.</p>}</div>}
      </div>}
  </section>;
}
