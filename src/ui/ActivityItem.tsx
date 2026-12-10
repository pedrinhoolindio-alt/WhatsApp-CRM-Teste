// Uma tarefa ou nota na lista (PR 5b). Tarefa tem caixa de "feita"; nota mostra o texto.
import { CheckCircle2, Circle, StickyNote } from 'lucide-react';
import { dueText, type UiActivity } from './activities-view';

export function ActivityItem({ item, context, canToggle, busy, onToggle }: {
  item: UiActivity; context?: string; canToggle: boolean; busy: boolean; onToggle: (item: UiActivity) => void;
}) {
  const due = dueText(item);
  const done = !!item.doneAt;
  return <li className={`activity-item ${item.kind}${done ? ' done' : ''}`}>
    {item.kind === 'task'
      ? <button type="button" className="activity-check" onClick={() => onToggle(item)} disabled={!canToggle || busy} title={done ? 'Reabrir tarefa' : 'Marcar como feita'} aria-label={done ? 'Reabrir tarefa' : 'Marcar como feita'}>{done ? <CheckCircle2 size={18}/> : <Circle size={18}/>}</button>
      : <span className="activity-note-icon"><StickyNote size={16}/></span>}
    <div className="activity-body">
      <b>{item.title}{item.cadenceStep && <i className="activity-step">{item.cadenceStep}</i>}</b>
      {item.body && <p>{item.body}</p>}
      <small>{[context, due && `Prazo ${due.text}`, item.kind === 'note' ? new Date(item.createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : null].filter(Boolean).join(' · ')}</small>
    </div>
    {due?.late && <span className="activity-late">Atrasada</span>}
  </li>;
}
