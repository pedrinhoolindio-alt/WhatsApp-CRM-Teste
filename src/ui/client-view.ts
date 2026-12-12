// Página do Cliente (PR 4 do novo layout): regras da tela, sem navegador. Junta o contato do
// WhatsApp com os negócios dele (pelo telefone) e monta a linha do tempo das etapas. Quem decide
// o que cada atendente pode ver é o servidor: aqui só entram os negócios que /api/deals devolveu.
import { labelOf, type UiDeal, type UiDealStage } from './deals-view';
import type { Activity } from './ActivitiesPanel';

export type UiClient = { id: string; jid?: string; phone: string; whatsappName?: string; crmName?: string; name?: string };

export function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/**
 * Mesmo telefone com ou sem DDI: iguais, ou um termina com o outro e o menor tem pelo menos
 * 10 dígitos (DDD + número). Menos que isso não casa, para não juntar clientes diferentes.
 */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = onlyDigits(a);
  const y = onlyDigits(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 10 && long.endsWith(short);
}

export function clientName(client: UiClient): string {
  return client.crmName || client.name || client.whatsappName || client.phone || 'Contato sem nome';
}

/** Negócios do cliente: mesmo telefone ou ligados à conversa dele; mais recente primeiro. */
export function dealsOfClient(deals: readonly UiDeal[], client: UiClient): UiDeal[] {
  return deals
    .filter(deal => samePhone(deal.phone, client.phone) || (!!deal.conversationId && (deal.conversationId === client.id || deal.conversationId === client.jid)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export type TimelineItem = { at: string; dealId: string | null; dealName: string; kind: 'created' | 'stage' | 'note' | 'task' | 'done' | 'updated'; text: string; detail?: string | null; who?: string };

/** Linha do tempo: criação e cada troca de etapa de todos os negócios, mais recente primeiro. */
export function clientTimeline(deals: readonly UiDeal[], stages: readonly UiDealStage[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const deal of deals) {
    deal.stageHistory.forEach((entry, index) => {
      items.push({
        at: entry.at, dealId: deal.id, dealName: deal.course || deal.name,
        kind: index === 0 ? 'created' : 'stage',
        text: index === 0 ? `Negócio criado em ${labelOf(stages, entry.stage)}` : `Passou para ${labelOf(stages, entry.stage)}`
      });
    });
  }
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

/** Junta notas, atualizações/conclusões de atividades e mudanças do funil numa única linha do tempo. */
export function activityTimeline(items: readonly Activity[], dealName: (id: string | null) => string, person: (id: string | null) => string): TimelineItem[] {
  const out: TimelineItem[] = [];
  const fieldLabel: Record<string, string> = {
    title: 'título', body: 'descrição', dueAt: 'prazo', assigneeId: 'responsável', done: 'status'
  };
  for (const item of items) {
    const base = { dealId: item.dealId, dealName: dealName(item.dealId) };
    out.push({
      ...base, at: item.createdAt, kind: item.kind === 'note' ? 'note' : 'task',
      text: item.kind === 'note' ? `Nota: ${item.title}` : `Tarefa criada: ${item.title}`,
      ...(item.kind === 'note' && item.body ? { detail: item.body } : {}),
      who: item.kind === 'note' ? person(item.createdBy) : `${person(item.createdBy)} → ${person(item.assigneeId)}`
    });
    const history = item.history ?? [];
    for (const change of history) {
      const fields = change.fields.map(field => fieldLabel[field] ?? field).join(', ');
      const text = change.action === 'completed' ? `Tarefa concluída: ${item.title}`
        : change.action === 'reopened' ? `Tarefa reaberta: ${item.title}`
        : `${item.kind === 'note' ? 'Nota' : 'Tarefa'} atualizada: ${item.title}`;
      out.push({
        ...base, at: change.at,
        kind: change.action === 'completed' ? 'done' : 'updated',
        text, detail: change.action === 'updated' ? `Campos alterados: ${fields}.` : undefined,
        who: person(change.actorId)
      });
    }
    // Compatibilidade: atividades antigas não possuem histórico detalhado.
    if (history.length === 0 && item.updatedAt > item.createdAt && (!item.doneAt || item.updatedAt !== item.doneAt)) {
      out.push({
        ...base, at: item.updatedAt, kind: 'updated',
        text: `${item.kind === 'note' ? 'Nota' : 'Tarefa'} atualizada: ${item.title}`,
        detail: 'Atualização anterior à ativação do histórico detalhado; autor e campos não disponíveis.'
      });
    }
    if (item.kind === 'task' && item.doneAt && !history.some(change => change.action === 'completed' && change.at === item.doneAt)) {
      out.push({ ...base, at: item.doneAt, kind: 'done', text: `Tarefa concluída: ${item.title}`, who: person(item.doneBy) });
    }
  }
  return out;
}

export function mergeTimeline(...lists: TimelineItem[][]): TimelineItem[] {
  return lists.flat().sort((a, b) => b.at.localeCompare(a.at));
}

/** Próximo passo do cliente: o atrasado mais antigo, senão o próximo com data, senão o primeiro sem data. */
export function nextClientStep(deals: readonly UiDeal[]): UiDeal | null {
  const dated = deals.filter(deal => deal.nextStepAt && !Number.isNaN(new Date(deal.nextStepAt).getTime()))
    .sort((a, b) => new Date(a.nextStepAt!).getTime() - new Date(b.nextStepAt!).getTime());
  if (dated.length) return dated[0];
  return deals.find(deal => deal.nextStep) ?? null;
}

/** Etapa mais avançada entre os negócios do cliente (ordem do funil). */
export function furthestStage(deals: readonly UiDeal[], stages: readonly UiDealStage[]): UiDealStage | null {
  let best = -1;
  for (const deal of deals) best = Math.max(best, stages.findIndex(stage => stage.id === deal.stage));
  return best >= 0 ? stages[best] : null;
}

export function formatWhen(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
