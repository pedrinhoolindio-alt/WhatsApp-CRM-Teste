// F1.8 (ADR-002, PR 4): o que a tela mostra para cada conta. Só esconde controles; quem decide
// de fato é o servidor (src/crm/access.ts + src/domain/access-contract.ts).
//
// O contrato de domínio usa node:crypto e não entra no pacote do navegador, então a tabela de
// transições está repetida aqui. tests/f18-matriz-permissoes.test.mjs compara as duas em todas
// as combinações, para que a tela nunca ofereça o que o servidor recusa (nem o contrário).

export type UiUser = { id: string; role: string; kind?: 'user'; permissions?: string[] };
export type UiConversation = { assignedTo?: string | null; status?: 'queue' | 'in_progress' | 'waiting' | 'closed' | null; preview?: boolean };
export type UiStatus = 'queue' | 'in_progress' | 'waiting' | 'closed';
export type UiModule = 'inbox' | 'conversations' | 'contacts' | 'kanban' | 'dashboard' | 'tasks' | 'reports' | 'businesses' | 'automation' | 'settings';

export const UI_STATUSES: readonly UiStatus[] = ['queue', 'in_progress', 'waiting', 'closed'];

export function isGeneralAdmin(user: UiUser): boolean {
  return user.role === 'admin' && user.kind !== 'user';
}

/** Administrador da empresa: conta com role admin, que administra só a própria empresa. */
export function isCompanyAdmin(user: UiUser): boolean {
  return user.role === 'admin' && user.kind === 'user';
}

/** Administrador (geral ou da empresa): dentro da empresa em uso, pode tudo. */
export function isAnyAdmin(user: UiUser): boolean {
  return user.role === 'admin';
}

export function can(user: UiUser, permission: string): boolean {
  return isAnyAdmin(user) || Boolean(user.permissions?.includes(permission));
}

/**
 * Módulos só do administrador geral (decisão do Pedro, 14/12/2026): o atendente fica com o
 * atendimento e os próprios resultados de vendas. Relatórios/Visão 360/BI, automações e
 * configurações não aparecem para ele, e o servidor recusa as rotas correspondentes.
 */
export const ADMIN_ONLY_MODULES: readonly UiModule[] = ['reports', 'automation', 'settings'];

export function moduleAllowed(user: UiUser, module: UiModule): boolean {
  if (ADMIN_ONLY_MODULES.includes(module)) return isAnyAdmin(user);
  return true;
}

export function canEditContacts(user: UiUser): boolean {
  return can(user, 'contacts.edit');
}

function isOwn(user: UiUser, conversation: UiConversation): boolean {
  return !!conversation.assignedTo && conversation.assignedTo === user.id;
}

/** Mesma tabela de transitionKind (src/domain/access-contract.ts). */
function transitionKind(from: UiStatus, to: UiStatus): 'claim' | 'status' | 'close' | 'reopen' | 'return' | null {
  if (from === to) return null;
  if (from === 'queue' && to === 'in_progress') return 'claim';
  if ((from === 'in_progress' && to === 'waiting') || (from === 'waiting' && to === 'in_progress')) return 'status';
  if ((from === 'in_progress' || from === 'waiting') && to === 'closed') return 'close';
  if (from === 'closed' && (to === 'queue' || to === 'in_progress')) return 'reopen';
  if (to === 'queue') return 'return';
  return null;
}

/** Mesma decisão de decideTransition, do ponto de vista da tela. */
export function canChangeStatus(user: UiUser, conversation: UiConversation, to: UiStatus): boolean {
  if (conversation.preview) return false;
  const from: UiStatus = conversation.status ?? 'queue';
  const kind = transitionKind(from, to);
  if (!kind) return false;
  if (isAnyAdmin(user)) return true;
  switch (kind) {
    case 'claim':
      return !conversation.assignedTo && can(user, 'queue.view') && can(user, 'queue.claim');
    case 'reopen':
      return can(user, 'conversations.reopen') || (to === 'in_progress' && isOwn(user, conversation));
    case 'status':
    case 'close':
    case 'return':
      if (isOwn(user, conversation)) return true;
      return kind !== 'status' && can(user, 'conversations.assign');
  }
}

/** Opções do seletor de status: o status atual e só as mudanças que esta conta pode fazer. */
export function statusChoices(user: UiUser, conversation: UiConversation): UiStatus[] {
  const current: UiStatus = conversation.status ?? 'queue';
  return UI_STATUSES.filter(status => status === current || canChangeStatus(user, conversation, status));
}
