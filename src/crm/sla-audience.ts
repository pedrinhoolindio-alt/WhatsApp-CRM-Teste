// F1.8 — filtra alertas pela autorização da conversa e evita expor ids reais na prévia da fila.
import type { CrmUser } from '../auth.js';
import { actorOf, type ConversationAccessControl } from './access.js';
import { has } from '../domain/access-contract.js';
import type { AssignmentRecord, StoredConversation } from './types.js';
import type { SlaAlert } from '../domain/sla-engine.js';

export function visibleSlaAlerts(input: {
  alerts: SlaAlert[];
  user: CrmUser;
  conversations: Map<string, StoredConversation>;
  assignments: Map<string, AssignmentRecord>;
  access: Pick<ConversationAccessControl, 'access' | 'previewIdOf'>;
}): SlaAlert[] {
  const { alerts, user, conversations, assignments, access } = input;
  const actor = actorOf(user);
  const canSeeAll = actor.kind === 'admin' || has(actor, 'alerts.view_all');
  const visible: SlaAlert[] = [];
  for (const alert of alerts) {
    const conversation = conversations.get(alert.conversationId);
    if (!conversation) continue;
    const level = access.access(user, conversation);
    if (level === 'none') continue;
    if (!canSeeAll && assignments.get(conversation.id)?.assignedTo !== user.id) continue;
    visible.push({
      ...alert,
      // A prévia recebe o mesmo id opaco da lista; nunca o JID que contém o telefone.
      conversationId: level === 'full' ? conversation.id : access.previewIdOf(conversation)
    });
  }
  return visible;
}
