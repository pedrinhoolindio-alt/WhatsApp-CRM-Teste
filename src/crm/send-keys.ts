// F1.7: chaves de idempotência do lado do navegador (usadas por src/App.tsx).
// Cada envio (conversa + conteúdo) tem a sua chave, guardada até o servidor confirmar:
// - sobrevive a recarregar a página (sessionStorage da aba), dentro do prazo de 10 minutos
//   que o servidor guarda o resultado;
// - vários envios pendentes são independentes: tentar de novo o primeiro depois de mandar
//   outro reaproveita a chave do primeiro;
// - arquivo é identificado pelo SHA-256 dos bytes, não pelo nome ou tamanho.
// Confirmado o envio, a chave é descartada: mandar de novo o mesmo conteúdo depois disso é um
// envio novo, intencional.

export const SEND_KEY_TTL_MS = 10 * 60_000;
const STORAGE_KEY = 'crm.pendingSends.v1';
const MAX_PENDING = 50;

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Pending = Record<string, { key: string; createdAt: number }>;

export type SendKeys = {
  /** Chave do envio com esta assinatura: a pendente, se houver, ou uma nova. */
  keyFor(signature: string): string;
  /** Envio confirmado pelo servidor: a chave deixa de valer para novas tentativas. */
  confirm(signature: string): void;
};

// crypto.randomUUID só existe em contexto seguro (HTTPS ou localhost). Aberto por http com IP
// ou nome da rede, o navegador não tem a função e o envio quebrava; getRandomValues existe em
// qualquer contexto e gera um UUID v4 equivalente.
export function randomKey(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function createSendKeys({ storage, now = Date.now, newKey = randomKey }: { storage: KeyValueStorage | null; now?: () => number; newKey?: () => string }): SendKeys {
  // O estado vale sempre em memória; o Storage é só cópia para sobreviver a recarregar. Se ler ou
  // gravar falhar (cota cheia, armazenamento bloqueado), deixa de ser usado nesta página.
  let memory: Pending = {};
  let storageOk = Boolean(storage);
  const load = (): Pending => {
    if (!storageOk || !storage) return memory;
    try {
      const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || '{}');
      if (parsed && typeof parsed === 'object') memory = parsed;
      return memory;
    } catch {
      storageOk = false;
      return memory;
    }
  };
  const save = (pending: Pending) => {
    memory = pending;
    if (!storageOk || !storage) return;
    try { storage.setItem(STORAGE_KEY, JSON.stringify(pending)); } catch { storageOk = false; }
  };
  const fresh = (pending: Pending) => {
    const limit = now() - SEND_KEY_TTL_MS;
    const entries = Object.entries(pending).filter(([, value]) => value && typeof value.key === 'string' && value.createdAt > limit);
    return Object.fromEntries(entries.sort((a, b) => a[1].createdAt - b[1].createdAt).slice(-MAX_PENDING));
  };
  return {
    keyFor(signature) {
      const pending = fresh(load());
      const existing = pending[signature];
      if (existing) { save(pending); return existing.key; }
      const key = newKey();
      pending[signature] = { key, createdAt: now() };
      save(fresh(pending));
      return key;
    },
    confirm(signature) {
      const pending = fresh(load());
      delete pending[signature];
      save(pending);
    }
  };
}

export const textSendSignature = (conversationId: string, text: string) => JSON.stringify(['text', conversationId, text]);

/** Assinatura de envio de arquivo: conversa, legenda e SHA-256 do conteúdo. */
export async function fileSendSignature(conversationId: string, caption: string, bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return JSON.stringify(['file', conversationId, caption, hex]);
}
