// F1.8 (ADR-002, seção 8): o Kanban é uma visão do status do servidor. Não há segunda máquina
// de estados: mover um cartão chama a rota de status, com as mesmas regras de transição e
// permissão (canChangeStatus = decideTransition) e a versão vista (expectedVersion).
import { canChangeStatus, type UiStatus } from './permissions';

export type KanbanStage = 'novo' | 'andamento' | 'aguardando' | 'finalizado';

export const KANBAN_STAGES: ReadonlyArray<{ id: KanbanStage; label: string; status: UiStatus }> = Object.freeze([
  { id: 'novo', label: 'Novo atendimento', status: 'queue' },
  { id: 'andamento', label: 'Em andamento', status: 'in_progress' },
  { id: 'aguardando', label: 'Aguardando cliente', status: 'waiting' },
  { id: 'finalizado', label: 'Finalizado', status: 'closed' }
]);

export const STAGE_OF_STATUS: Readonly<Record<UiStatus, KanbanStage>> = Object.freeze({ queue: 'novo', in_progress: 'andamento', waiting: 'aguardando', closed: 'finalizado' });

export function statusOfStage(stage: KanbanStage): UiStatus {
  return KANBAN_STAGES.find(item => item.id === stage)!.status;
}

type Card = { status?: UiStatus | null; assignedTo?: string | null; preview?: boolean; statusVersion?: number };

export function stageOf(conversation: Card): KanbanStage {
  return STAGE_OF_STATUS[conversation.status ?? 'queue'];
}

/** O cartão pode ir para esta etapa? Mesma regra do seletor de status (e do servidor). */
export function canMoveCard(user: Parameters<typeof canChangeStatus>[0], conversation: Card, stage: KanbanStage): boolean {
  if (stageOf(conversation) === stage) return false;
  return canChangeStatus(user, { ...conversation, status: conversation.status ?? 'queue' } as Parameters<typeof canChangeStatus>[1], statusOfStage(stage));
}

/** Etapas oferecidas no seletor do cartão: a atual e as permitidas. */
export function stageChoices(user: Parameters<typeof canChangeStatus>[0], conversation: Card): KanbanStage[] {
  return KANBAN_STAGES.map(item => item.id).filter(stage => stage === stageOf(conversation) || canMoveCard(user, conversation, stage));
}

/** Corpo do pedido de mudança: status destino + versão que a tela viu. */
export function moveRequestBody(conversation: Card, stage: KanbanStage): { status: UiStatus; expectedVersion: number } {
  return { status: statusOfStage(stage), expectedVersion: conversation.statusVersion ?? 0 };
}

/**
 * Etapas que o quadro mostra. Pedido do Pedro (14/12): atendimento finalizado sai do quadro
 * ativo; continua consultável pelo botão "Ver finalizados" (que mostra só essa coluna).
 */
export function boardStages(view: 'ativos' | 'finalizados'): ReadonlyArray<(typeof KANBAN_STAGES)[number]> {
  return KANBAN_STAGES.filter(stage => (view === 'finalizados') === (stage.id === 'finalizado'));
}
