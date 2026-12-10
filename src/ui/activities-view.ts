// Atividades do funil (PR 5b do novo layout): regras da tela, sem navegador. Quem decide o que
// cada atendente vê e pode mudar é o servidor (src/crm/routes/activities.ts).

export type UiActivity = {
  id: string; dealId: string; kind: 'task' | 'note'; title: string; body: string | null; dueAt: string | null;
  cadenceStep: string | null; doneAt: string | null; doneBy: string | null; version: number;
  createdAt: string; createdBy: string; updatedAt: string;
};

export type TaskBuckets = { late: UiActivity[]; today: UiActivity[]; upcoming: UiActivity[]; noDate: UiActivity[]; done: UiActivity[] };

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Tarefas em grupos de agenda: atrasadas (prazo já passou), hoje, próximas, sem prazo e feitas (notas ficam de fora). */
export function bucketTasks(list: readonly UiActivity[], now = new Date()): TaskBuckets {
  const out: TaskBuckets = { late: [], today: [], upcoming: [], noDate: [], done: [] };
  for (const item of list) {
    if (item.kind !== 'task') continue;
    if (item.doneAt) { out.done.push(item); continue; }
    if (!item.dueAt) { out.noDate.push(item); continue; }
    const due = new Date(item.dueAt);
    if (due.getTime() < now.getTime()) out.late.push(item);
    else if (sameLocalDay(due, now)) out.today.push(item);
    else out.upcoming.push(item);
  }
  const byDue = (a: UiActivity, b: UiActivity) => (a.dueAt ?? '').localeCompare(b.dueAt ?? '');
  out.late.sort(byDue); out.today.sort(byDue); out.upcoming.sort(byDue);
  out.done.sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''));
  return out;
}

/** Prazo curto (dd/mm HH:mm) e aviso de atraso (só para tarefa aberta). */
export function dueText(item: Pick<UiActivity, 'dueAt' | 'doneAt' | 'kind'>, now = new Date()): { text: string; late: boolean } | null {
  if (item.kind !== 'task' || !item.dueAt) return null;
  const at = new Date(item.dueAt);
  if (Number.isNaN(at.getTime())) return null;
  return {
    text: at.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
    late: !item.doneAt && at.getTime() < now.getTime()
  };
}

/** Há cadência em andamento no negócio? (o servidor recusa outra com 409) */
export function hasOpenCadence(list: readonly UiActivity[], dealId: string): boolean {
  return list.some(item => item.dealId === dealId && item.cadenceStep !== null && !item.doneAt);
}

/** Troca uma atividade pela versão devolvida pelo servidor (ou acrescenta as novas). */
export function mergeActivities(list: readonly UiActivity[], incoming: readonly UiActivity[]): UiActivity[] {
  const byId = new Map(list.map(item => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  return [...byId.values()];
}
