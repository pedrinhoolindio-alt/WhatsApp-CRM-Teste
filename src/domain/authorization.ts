// Regras de autorização independentes do armazenamento.
//
// canViewConversation reproduz a regra atual de server.ts (o atendente vê conversas sem
// responsável ou atribuídas a ele; supervisor e admin veem todas). O server.ts ainda usa
// a própria cópia; a troca acontece no PR que ligar os repositórios às rotas.
// A verificação de organização é nova: hoje o sistema tem uma organização implícita.
import { CrossOrganizationAccessError, type ActorContext, type CrmRole } from '../persistence/types.js';

export function canViewConversation(actor: { id: string; role: CrmRole }, assignment: { assignedTo?: string | null } | undefined): boolean {
  return actor.role !== 'agent' || !assignment?.assignedTo || assignment.assignedTo === actor.id;
}

export function canTransferConversation(actor: { role: CrmRole }): boolean {
  return actor.role !== 'agent';
}

export function canManageUsers(actor: { role: CrmRole }): boolean {
  return actor.role === 'admin';
}

/**
 * Garante que um registro pertence à organização do ator. O organizationId vem sempre
 * do contexto autenticado no servidor, nunca do corpo da requisição.
 */
export function assertSameOrganization(ctx: ActorContext, record: { organizationId: string }): void {
  if (record.organizationId !== ctx.organizationId) throw new CrossOrganizationAccessError();
}
