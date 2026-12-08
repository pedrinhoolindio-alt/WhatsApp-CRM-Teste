/**
 * Contrato executável de acesso do ADR-002.
 *
 * Este módulo descreve o modelo futuro sem ativar contas nem alterar o middleware atual.
 * A integração nas rotas e no Socket.IO acontece no PR 4 do plano.
 */

export const PERMISSION_CATALOG = {
  'queue.view': 'Ver a fila de espera',
  'queue.claim': 'Assumir conversas da fila',
  'conversations.view_all': 'Ver conversas de outros atendentes',
  'conversations.reply_any': 'Responder em conversas de outros',
  'conversations.assign': 'Distribuir e transferir conversas',
  'conversations.reopen': 'Reabrir conversas encerradas',
  'contacts.view_all': 'Ver todos os contatos',
  'contacts.edit': 'Editar contatos',
  'reports.view': 'Ver relatórios',
  'alerts.view_all': 'Ver alertas de todos',
} as const;

export type Permission = keyof typeof PERMISSION_CATALOG;
export type AccessActor =
  | { kind: 'owner'; id: 'owner' }
  | { kind: 'user'; id: string; active: boolean; permissions: readonly string[] };

export const ATTENDANT_PRESET: readonly Permission[] = ['queue.view', 'queue.claim'];
export const SUPERVISOR_PRESET: readonly Permission[] = Object.keys(PERMISSION_CATALOG) as Permission[];

export const OWNER_ONLY_CAPABILITIES = [
  'whatsapp.connect',
  'whatsapp.disconnect',
  'whatsapp.qr',
  'diagnostics.view',
  'accounts.manage',
  'alerts.configure',
  'audit.view',
] as const;

export type ConversationState = 'queue' | 'in_progress' | 'waiting' | 'closed';
export type ConversationAccess = 'none' | 'queue_preview' | 'full';

export function isPermission(value: string): value is Permission {
  return Object.prototype.hasOwnProperty.call(PERMISSION_CATALOG, value);
}

export function validatePermissions(values: readonly string[]): { valid: true; permissions: Permission[] } | { valid: false; unknown: string[] } {
  const unknown = [...new Set(values.filter(value => !isPermission(value)))];
  if (unknown.length) return { valid: false, unknown };
  const permissions = [...new Set(values)] as Permission[];
  if (permissions.includes('queue.claim') && !permissions.includes('queue.view')) {
    return { valid: false, unknown: ['queue.claim requires queue.view'] };
  }
  if (permissions.includes('conversations.reply_any') && !permissions.includes('conversations.view_all')) {
    return { valid: false, unknown: ['conversations.reply_any requires conversations.view_all'] };
  }
  return { valid: true, permissions };
}

export function hasPermission(actor: AccessActor, permission: Permission): boolean {
  if (actor.kind === 'owner') return true;
  if (!actor.active) return false;
  return actor.permissions.includes(permission);
}

/** Owner-only actions cannot be granted by a user permission checkbox. */
export function canUseOwnerCapability(actor: AccessActor, capability: typeof OWNER_ONLY_CAPABILITIES[number]): boolean {
  return actor.kind === 'owner' && OWNER_ONLY_CAPABILITIES.includes(capability);
}

/**
 * Queue entries expose only a minimal preview. Full conversation data is available only
 * to the owner, its assignee, or a user with conversations.view_all.
 */
export function conversationAccess(
  actor: AccessActor,
  conversation: { assignedTo: string | null; status: ConversationState },
): ConversationAccess {
  if (actor.kind === 'owner') return 'full';
  if (!actor.active) return 'none';
  if (conversation.assignedTo === actor.id) return 'full';
  if (hasPermission(actor, 'conversations.view_all')) return 'full';
  if (conversation.status === 'queue' && conversation.assignedTo === null && hasPermission(actor, 'queue.view')) {
    return 'queue_preview';
  }
  return 'none';
}

export function canClaimQueue(actor: AccessActor): boolean {
  return actor.kind === 'owner' || hasPermission(actor, 'queue.view') && hasPermission(actor, 'queue.claim');
}

export function canReplyInConversation(
  actor: AccessActor,
  conversation: { assignedTo: string | null; status: ConversationState },
): boolean {
  if (actor.kind === 'owner') return true;
  if (!actor.active || conversationAccess(actor, conversation) !== 'full') return false;
  return conversation.assignedTo === actor.id || hasPermission(actor, 'conversations.reply_any');
}

export function canAssignConversation(actor: AccessActor): boolean {
  return actor.kind === 'owner' || hasPermission(actor, 'conversations.assign');
}

export function canEditContact(actor: AccessActor, contactIsVisible: boolean): boolean {
  if (actor.kind === 'owner') return true;
  return contactIsVisible && hasPermission(actor, 'contacts.edit');
}

const TRANSITIONS: Readonly<Record<ConversationState, readonly ConversationState[]>> = {
  queue: ['in_progress'],
  in_progress: ['waiting', 'closed', 'queue'],
  waiting: ['in_progress', 'closed', 'queue'],
  closed: ['queue'],
};

export function isValidConversationTransition(from: ConversationState, to: ConversationState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function canTransitionConversation(
  actor: AccessActor,
  input: { from: ConversationState; to: ConversationState; assignedTo: string | null },
): boolean {
  if (!isValidConversationTransition(input.from, input.to)) return false;
  if (actor.kind === 'owner') return true;
  if (!actor.active) return false;
  if (input.to === 'queue' && input.from === 'closed') return hasPermission(actor, 'conversations.reopen');
  if (input.from === 'queue' && input.to === 'in_progress') return canClaimQueue(actor);
  // Returning an owned conversation to queue and changing its working status are base access.
  return input.assignedTo === actor.id;
}

/**
 * Declarative access inventory. These entries are the target contract, not active guards.
 * "owner" means the environment-configured owner only; users never inherit it.
 */
export const ROUTE_ACCESS_CONTRACT = [
  { method: 'GET', path: '/api/auth/options', access: 'public' },
  { method: 'POST', path: '/api/auth/login', access: 'public' },
  { method: 'POST', path: '/api/auth/logout', access: 'public' },
  { method: 'GET', path: '/api/auth/me', access: 'authenticated' },
  { method: 'GET', path: '/api/health', access: 'public' },
  { method: 'GET', path: '/api/health/ready', access: 'public' },
  { method: 'GET', path: '/api/health/details', access: 'owner' },
  { method: 'GET', path: '/api/storage/status', access: 'owner' },
  { method: 'GET', path: '/api/whatsapp/status', access: 'owner' },
  { method: 'POST', path: '/api/whatsapp/connect', access: 'owner' },
  { method: 'POST', path: '/api/whatsapp/disconnect', access: 'owner' },
  { method: 'GET', path: '/api/users', access: 'owner' },
  { method: 'POST', path: '/api/users', access: 'owner' },
  { method: 'GET', path: '/api/conversations', access: 'conversation_scope' },
  { method: 'POST', path: '/api/conversations/:id/claim', access: 'queue.claim' },
  { method: 'POST', path: '/api/conversations/:id/assign', access: 'conversations.assign' },
  { method: 'POST', path: '/api/conversations/:id/status', access: 'conversation_scope' },
  { method: 'GET', path: '/api/media/:id', access: 'conversation_scope' },
  { method: 'GET', path: '/api/contacts', access: 'contacts_scope' },
  { method: 'POST', path: '/api/contacts/start', access: 'authenticated' },
  { method: 'PUT', path: '/api/contacts/:id', access: 'contacts_scope' },
  { method: 'POST', path: '/api/messages/send', access: 'conversation_reply' },
  { method: 'POST', path: '/api/messages/send-media', access: 'conversation_reply' },
] as const;

export const SOCKET_EVENT_ACCESS_CONTRACT = [
  { event: 'whatsapp:status', access: 'authenticated' },
  { event: 'whatsapp:connected', access: 'authenticated' },
  { event: 'whatsapp:disconnected', access: 'authenticated' },
  { event: 'whatsapp:error', access: 'authenticated' },
  { event: 'whatsapp:qr', access: 'owner' },
  { event: 'whatsapp:history', access: 'conversation_scope' },
  { event: 'whatsapp:message', access: 'conversation_scope' },
  { event: 'whatsapp:message-updated', access: 'conversation_scope' },
  { event: 'whatsapp:contact-updated', access: 'conversation_scope' },
  { event: 'whatsapp:message-status', access: 'conversation_scope' },
] as const;
