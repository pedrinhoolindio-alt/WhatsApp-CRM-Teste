// F1.7: anexo enviado pelo CRM ligado à mensagem que o WhatsApp devolve.
// O Baileys repete como evento (messages.upsert 'append') cada mensagem que o próprio CRM
// envia. Antes, o recebimento tratava esse eco como mídia nova e baixava de novo o arquivo
// que acabara de ser enviado: duas cópias no disco, duas entradas no índice e a do envio
// sem mensagem que a usasse. Agora a rota de envio escolhe o id da mensagem antes de enviar
// e registra aqui o anexo já salvo; o recebimento, ao ver o eco com esse id, usa o anexo
// registrado em vez de baixar. O registro é só em memória e expira (o eco chega em
// milissegundos); se não houver registro, o comportamento antigo continua valendo.
import { randomBytes } from 'crypto';
import type { StoredMediaAttachment } from './types.js';

export const OUTGOING_MEDIA_TTL_MS = 10 * 60 * 1000;

export type OutgoingMediaRegistry = {
  /** Registra o anexo de um envio; devolve a função que desfaz o registro. */
  register(messageId: string, media: StoredMediaAttachment): () => void;
  /** Anexo registrado para o eco desta mensagem (consome o registro). */
  take(messageId: string): StoredMediaAttachment | undefined;
  size(): number;
};

export function createOutgoingMediaRegistry({ ttlMs = OUTGOING_MEDIA_TTL_MS, now = Date.now }: { ttlMs?: number; now?: () => number } = {}): OutgoingMediaRegistry {
  const entries = new Map<string, { media: StoredMediaAttachment; expiresAt: number }>();
  const prune = () => {
    const at = now();
    for (const [id, entry] of entries) if (entry.expiresAt <= at) entries.delete(id);
  };
  return {
    register(messageId, media) {
      prune();
      const entry = { media, expiresAt: now() + ttlMs };
      entries.set(messageId, entry);
      return () => { if (entries.get(messageId) === entry) entries.delete(messageId); };
    },
    take(messageId) {
      prune();
      const entry = entries.get(messageId);
      if (!entry) return undefined;
      entries.delete(messageId);
      return entry.media;
    },
    size() { prune(); return entries.size; }
  };
}

/** Id no formato que o Baileys usa (3EB0 + hexadecimal), escolhido pelo CRM antes do envio. */
export function newOutgoingMessageId() {
  return '3EB0' + randomBytes(18).toString('hex').toUpperCase();
}
