import type { CrmUser } from '../auth.js';
import type { StoredConversation } from '../crm/types.js';
import type { CopilotSuggestion } from './contracts.js';
import { createConversationDebouncer } from './debounce.js';

type AccessControl = {
  access(user: CrmUser, conversation: StoredConversation): 'full' | 'preview' | 'none';
};

type SocketLike = {
  data: { crmUser?: CrmUser };
  emit(event: string, payload: unknown): void;
};

type CopilotService = {
  suggest(
    input: { messages: Array<{ role: 'user' | 'assistant'; content: string }> },
    signal?: AbortSignal
  ): Promise<CopilotSuggestion>;
};

/**
 * Gera sugestões após uma pausa nas mensagens recebidas.
 * O resultado é emitido individualmente apenas a sockets com acesso completo
 * no momento da entrega. Nenhuma rotina de envio do WhatsApp é chamada.
 */
export function createLiveCopilot(deps: {
  enabled: boolean;
  waitMs: number;
  maxWaitMs: number;
  conversations: Map<string, StoredConversation>;
  access: AccessControl;
  service: CopilotService;
  sockets: () => Iterable<SocketLike>;
}) {
  const active = new Set<string>();
  let activeCount = 0;
  const maxActive = 2;

  const debouncer = createConversationDebouncer({
    waitMs: deps.waitMs,
    maxWaitMs: deps.maxWaitMs,
    maxMessages: 20,
    onFlush: async (conversationId) => {
      if (!deps.enabled || active.has(conversationId) || activeCount >= maxActive) return;
      const conversation = deps.conversations.get(conversationId);
      if (!conversation) return;

      const recipients = [...deps.sockets()].filter(socket =>
        socket.data.crmUser && deps.access.access(socket.data.crmUser, conversation) === 'full'
      );
      if (recipients.length === 0) return;

      const messages = conversation.messages
        .slice(-20)
        .filter(message => typeof message.text === 'string' && message.text.trim())
        .map(message => ({
          role: message.fromMe ? 'assistant' as const : 'user' as const,
          content: message.text.trim().slice(0, 4000)
        }));
      if (!messages.some(message => message.role === 'user')) return;

      const controller = new AbortController();
      active.add(conversationId);
      activeCount += 1;
      try {
        const suggestion = await deps.service.suggest({ messages }, controller.signal);
        const currentConversation = deps.conversations.get(conversationId);
        if (!currentConversation) return;
        const payload = { conversationId, suggestion };
        // Não usar sala compartilhada: cada socket é revalidado individualmente.
        for (const socket of deps.sockets()) {
          const user = socket.data.crmUser;
          if (user && deps.access.access(user, currentConversation) === 'full') {
            socket.emit('crm:copilot:suggestion', payload);
          }
        }
      } catch {
        // Falhas do provedor não devem expor conteúdo nem afetar o recebimento do WhatsApp.
      } finally {
        active.delete(conversationId);
        activeCount = Math.max(0, activeCount - 1);
      }
    }
  });

  return {
    push(conversationId: string, text: string) {
      if (!deps.enabled || !conversationId || !text.trim()) return;
      debouncer.push(conversationId, { role: 'user', content: text.trim().slice(0, 4000) });
    },
    dispose() {
      debouncer.dispose();
    },
    pendingCount() {
      return debouncer.pendingCount();
    }
  };
}
