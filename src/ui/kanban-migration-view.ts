// F1.8 (ADR-002, seção 8, PR 6c): textos e regras da tela de migração do Kanban antigo, sem
// React, para testar. Quem decide de fato é o servidor (rota de status e rota de migração).
import type { MigrationItem, MigrationOutcome } from '../domain/kanban-migration';
import { canMoveCard, KANBAN_STAGES, statusOfStage, type KanbanStage } from './kanban';
import { isGeneralAdmin, type UiUser } from './permissions';

export const UNMATCHED_LABELS: Readonly<Partial<Record<MigrationOutcome, string>>> = Object.freeze({
  no_phone: 'Cartão sem telefone válido',
  ambiguous: 'Telefone com mais de uma conversa',
  not_found: 'Nenhuma conversa com este telefone',
  invalid_stage: 'Etapa desconhecida no quadro antigo'
});

export function stageLabel(stage: string | undefined): string {
  return KANBAN_STAGES.find(item => item.id === stage)?.label ?? (stage || '?');
}

/** A migração só é oferecida ao administrador geral (o proprietário). */
export function migrationOffered(user: UiUser): boolean {
  return isGeneralAdmin(user);
}

/**
 * A sugestão pode ser aplicada? Mesma regra do arraste no Kanban a partir do status atual do
 * servidor (por exemplo, "Novo" não vai direto para "Finalizado").
 */
export function suggestionApplicable(user: UiUser, item: MigrationItem): boolean {
  if (item.outcome !== 'suggestion' || !item.serverStage || !item.conversationId) return false;
  const stage = item.localStage as KanbanStage;
  return canMoveCard(user, { status: statusOfStage(item.serverStage), statusVersion: item.statusVersion }, stage);
}

/** Corpo do pedido de status para aplicar uma sugestão, com a versão vista na prévia. */
export function suggestionRequestBody(item: MigrationItem): { status: string; expectedVersion: number } {
  return { status: statusOfStage(item.localStage as KanbanStage), expectedVersion: item.statusVersion ?? 0 };
}

export function unmatchedItems(items: MigrationItem[]): MigrationItem[] {
  return items.filter(item => item.outcome in UNMATCHED_LABELS);
}
