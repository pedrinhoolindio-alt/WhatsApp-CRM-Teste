// Caches de reenvio do Baileys (contadores de retry e mensagens recentes).
// Ficam fora do socket para sobreviver a reconexões. Extraídos do server.ts na F1.4, sem mudança.

// Retry counters are kept outside the socket so they survive Baileys socket restarts.
const retryCounterEntries = new Map<string, { value: number; expiresAt: number }>();
const RETRY_COUNTER_TTL_MS = 60 * 60 * 1000;
const RETRY_COUNTER_LIMIT = 2000;
export const msgRetryCounterCache = {
  get<T>(key: string): T | undefined {
    const entry = retryCounterEntries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      retryCounterEntries.delete(key);
      return undefined;
    }
    return entry.value as T;
  },
  set<T>(key: string, value: T): boolean {
    retryCounterEntries.delete(key);
    retryCounterEntries.set(key, { value: Number(value) || 0, expiresAt: Date.now() + RETRY_COUNTER_TTL_MS });
    while (retryCounterEntries.size > RETRY_COUNTER_LIMIT) {
      const oldestKey = retryCounterEntries.keys().next().value;
      if (!oldestKey) break;
      retryCounterEntries.delete(oldestKey);
    }
    return true;
  },
  del(key: string): boolean { return retryCounterEntries.delete(key); },
  flushAll(): void { retryCounterEntries.clear(); }
};

const retryMessageCache = new Map<string, any>();
const RETRY_MESSAGE_CACHE_LIMIT = 500;

export function cacheMessageForRetry(message: any) {
  const id = message?.key?.id;
  const jid = message?.key?.remoteJid;
  if (!id || !jid || !message?.message) return;
  const entry = { message: message.message, timestamp: Date.now() };
  const keys = [`${jid}:${id}`];
  const alternateJid = message?.key?.remoteJidAlt;
  if (typeof alternateJid === 'string' && alternateJid) keys.push(`${alternateJid}:${id}`);
  for (const key of keys) {
    retryMessageCache.delete(key);
    retryMessageCache.set(key, entry);
  }
  while (retryMessageCache.size > RETRY_MESSAGE_CACHE_LIMIT) {
    const oldestKey = retryMessageCache.keys().next().value;
    if (!oldestKey) break;
    retryMessageCache.delete(oldestKey);
  }
}

export function getCachedMessageForRetry(key: any) {
  const id = key?.id;
  const jid = key?.remoteJid;
  if (!id || !jid) return undefined;
  const cached = retryMessageCache.get(`${jid}:${id}`);
  if (cached) return cached.message;
  for (const [cacheKey, entry] of retryMessageCache) {
    if (cacheKey.endsWith(`:${id}`)) return entry.message;
  }
  return undefined;
}
