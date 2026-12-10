// Uma tarefa ou nota na lista (PR 5b, issue #128). Tarefa tem caixa de concluir; nota mostra o
// texto e, para o autor ou o administrador, editar e excluir.
import { useState } from 'react';
import { CheckCircle2, Circle, Pencil, StickyNote, Trash2 } from 'lucide-react';
import { dueText, type UiActivity } from './activities-view';

export function ActivityItem({ item, context, people, rights, busy, onToggle, onEdit, onDelete }: {
  item: UiActivity; context?: string; people?: (id: string | null) => string;
  rights: { edit: boolean; toggle: boolean; remove: boolean }; busy: boolean;
  onToggle: (item: UiActivity) => void;
  onEdit?: (item: UiActivity, fields: { title: string; body: string | null }) => void;
  onDelete?: (item: UiActivity) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [body, setBody] = useState(item.body ?? '');
  const [confirm, setConfirm] = useState(false);
  const due = dueText(item);
  const done = !!item.doneAt;
  const late = item.overdue ?? due?.late ?? false;
  const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const meta = [
    context,
    item.kind === 'task' && people ? `Responsável: ${people(item.assigneeId)}` : null,
    due && `Prazo ${due.text}`,
    item.kind === 'note' ? `${people ? people(item.createdBy) + ' · ' : ''}${when(item.createdAt)}` : null,
    done && item.doneAt ? `Concluída ${when(item.doneAt)}` : null
  ].filter(Boolean).join(' · ');

  return <li className={`activity-item ${item.kind}${done ? ' done' : ''}${late ? ' late' : ''}`}>
    {item.kind === 'task'
      ? <button type="button" className="activity-check" onClick={() => onToggle(item)} disabled={!rights.toggle || busy} title={!rights.toggle ? 'Só o responsável, quem criou ou o administrador' : done ? 'Reabrir tarefa' : 'Concluir tarefa'} aria-label={done ? 'Reabrir tarefa' : 'Concluir tarefa'}>{done ? <CheckCircle2 size={18}/> : <Circle size={18}/>}</button>
      : <span className="activity-note-icon"><StickyNote size={16}/></span>}
    {editing ? <form className="activity-edit" onSubmit={e => { e.preventDefault(); onEdit?.(item, { title, body: body || null }); setEditing(false); }}>
      <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} aria-label="Título"/>
      {item.kind === 'note' && <textarea value={body} onChange={e => setBody(e.target.value)} maxLength={2000} rows={3} aria-label="Texto"/>}
      <span><button type="submit" disabled={busy || !title.trim()}>Salvar</button><button type="button" onClick={() => { setEditing(false); setTitle(item.title); setBody(item.body ?? ''); }}>Cancelar</button></span>
    </form> : <div className="activity-body">
      <b>{item.title}{item.cadenceStep && <i className="activity-step">{item.cadenceStep}</i>}</b>
      {item.body && <p>{item.body}</p>}
      <small>{meta}</small>
    </div>}
    {!editing && <span className="activity-side">
      {late && <span className="activity-late">Atrasada</span>}
      {rights.edit && onEdit && <button type="button" className="activity-icon" onClick={() => setEditing(true)} disabled={busy} title="Editar" aria-label="Editar"><Pencil size={14}/></button>}
      {rights.remove && onDelete && (confirm
        ? <><button type="button" className="activity-danger" onClick={() => { setConfirm(false); onDelete(item); }} disabled={busy}>Excluir</button><button type="button" className="activity-icon" onClick={() => setConfirm(false)}>Não</button></>
        : <button type="button" className="activity-icon" onClick={() => setConfirm(true)} disabled={busy} title="Excluir nota" aria-label="Excluir nota"><Trash2 size={14}/></button>)}
    </span>}
  </li>;
}
