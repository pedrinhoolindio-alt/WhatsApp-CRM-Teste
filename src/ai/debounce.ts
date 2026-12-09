export type DebouncedMessage = {
  role: 'user' | 'assistant';
  content: string;
};

type PendingBatch = {
  messages: DebouncedMessage[];
  waitTimer: ReturnType<typeof setTimeout>;
  maxTimer: ReturnType<typeof setTimeout>;
};

export function createConversationDebouncer(options: {
  waitMs: number;
  maxWaitMs: number;
  onFlush: (conversationId: string, messages: DebouncedMessage[]) => void | Promise<void>;
  onError?: (error: unknown, conversationId: string) => void;
  maxMessages?: number;
}) {
  const pending = new Map<string, PendingBatch>();
  const maxMessages = options.maxMessages ?? 30;

  const flush = (conversationId: string) => {
    const batch = pending.get(conversationId);
    if (!batch) return;
    clearTimeout(batch.waitTimer);
    clearTimeout(batch.maxTimer);
    pending.delete(conversationId);
    const messages = batch.messages.slice();
    try {
      Promise.resolve(options.onFlush(conversationId, messages))
        .catch(error => options.onError?.(error, conversationId));
    } catch (error) {
      options.onError?.(error, conversationId);
    }
  };

  return {
    push(conversationId: string, message: DebouncedMessage) {
      if (!conversationId || !message.content.trim()) return;
      let batch = pending.get(conversationId);
      if (!batch) {
        batch = {
          messages: [],
          waitTimer: setTimeout(() => flush(conversationId), options.waitMs),
          maxTimer: setTimeout(() => flush(conversationId), options.maxWaitMs)
        };
        pending.set(conversationId, batch);
      } else {
        clearTimeout(batch.waitTimer);
        batch.waitTimer = setTimeout(() => flush(conversationId), options.waitMs);
      }
      batch.messages.push({ role: message.role, content: message.content });
      if (batch.messages.length >= maxMessages) flush(conversationId);
    },
    flush(conversationId: string) {
      flush(conversationId);
    },
    cancel(conversationId: string) {
      const batch = pending.get(conversationId);
      if (!batch) return;
      clearTimeout(batch.waitTimer);
      clearTimeout(batch.maxTimer);
      pending.delete(conversationId);
    },
    dispose() {
      for (const [conversationId, batch] of pending) {
        clearTimeout(batch.waitTimer);
        clearTimeout(batch.maxTimer);
        pending.delete(conversationId);
      }
    },
    pendingCount() {
      return pending.size;
    }
  };
}
