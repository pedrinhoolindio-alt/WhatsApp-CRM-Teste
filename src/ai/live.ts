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
  const active = new Map<string, AbortController>();
  const pendingRuns = new Set<string>();
  let activeCount = 0;
  let disposed = false;
  const maxActive = 2;

  function hasAuthorizedRecipient(conversation: StoredConversation): boolean {
    for (const socket of deps.sockets()) {
      const user = socket.data.crmUser;
      if (user && deps.access.access(user, conversation) === 'full') return true;
    }
    return false;
  }

  function drainPending() {
    if (disposed || !deps.enabled) return;
    for (const conversationId of pendingRuns) {
      if (activeCount >= maxActive) break;
      if (active.has(conversationId)) continue;
      pendingRuns.delete(conversationId);
      void runConversation(conversationId);
    }
  }

  async function runConversation(conversationId: string): Promise<void> {
    if (disposed || !deps.enabled) return;
    if (active.has(conversationId) || activeCount >= maxActive) {
      pendingRuns.add(conversationId);
      return;
    }

    const conversation = deps.conversations.get(conversationId);
    if (!conversation || !hasAuthorizedRecipient(conversation)) return;

    const messages = conversation.messages
      .slice(-20)
      .filter(message => typeof message.text === 'string' && message.text.trim())
      .map(message => ({
        role: message.fromMe ? 'assistant' as const : 'user' as const,
        content: message.text.trim().slice(0, 4000)
      }));
    if (!messages.some(message => message.role === 'user')) return;

    const controller = new AbortController();
    active.set(conversationId, controller);
    activeCount += 1;
    try {
      const suggestion = await deps.service.suggest({ messages }, controller.signal);
      if (disposed || controller.signal.aborted) return;
      const currentConversation = deps.conversations.get(conversationId);
      if (!currentConversation || !hasAuthorizedRecipient(currentConversation)) return;

      const payload = { conversationId, suggestion };
      // Não usar sala compartilhada: cada socket é revalidado individualmente.
      for (const socket of deps.sockets()) {
        const user = socket.data.crmUser;
        if (user && deps.access.access(user, currentConversation) === 'full') {
          socket.emit('crm:copilot:suggestion', payload);
        }
      }
    } catch {
      // Falhas/abortos do provedor não devem expor conteúdo nem afetar o recebimento do WhatsApp.
    } finally {
      if (active.get(conversationId) === controller) active.delete(conversationId);
      activeCount = Math.max(0, activeCount - 1);
      if (!disposed && pendingRuns.has(conversationId)) {
        pendingRuns.delete(conversationId);
        void runConversation(conversationId);
      }
      drainPending();
    }
  }

  const debouncer = createConversationDebouncer({
    waitMs: deps.waitMs,
    maxWaitMs: deps.maxWaitMs,
    maxMessages: 20,
    onFlush: async (conversationId) => {
      if (!deps.enabled || disposed) return;
      if (active.has(conversationId) || activeCount >= maxActive) {
        // Coalesce mensagens recebidas durante uma geração/limite global.
        // O próximo processamento lê o histórico atualizado do CRM.
        pendingRuns.add(conversationId);
        return;
      }
      await runConversation(conversationId);
    }
  });

  return {
    push(conversationId: string, text: string) {
      if (disposed || !deps.enabled || !conversationId || !text.trim()) return;
      debouncer.push(conversationId, { role: 'user', content: text.trim().slice(0, 4000) });
    },
    disconnect(_socket: SocketLike) {
      // Socket.IO já remove o socket da coleção ao emitir disconnect.
      for (const [conversationId, controller] of active) {
        const conversation = deps.conversations.get(conversationId);
        if (!conversation || !hasAuthorizedRecipient(conversation)) controller.abort();
      }
    },
    dispose() {
      disposed = true;
      debouncer.dispose();
      pendingRuns.clear();
      for (const controller of active.values()) controller.abort();
    },
    pendingCount() {
      return debouncer.pendingCount() + pendingRuns.size;
    }
  };
}
