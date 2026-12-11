// F1.7: chaves de idempotência do lado do navegador (usadas por src/App.tsx).
// Cada envio (conversa + conteúdo) tem a sua chave, guardada até o servidor confirmar:
// - sobrevive a recarregar a página (sessionStorage da aba) até o servidor confirmar;
//   uma intenção ambígua não expira no navegador, pois gerar outra chave poderia duplicar envio;
// - vários envios pendentes são independentes: tentar de novo o primeiro depois de mandar
//   outro reaproveita a chave do primeiro;
// - arquivo é identificado pelo SHA-256 dos bytes, não pelo nome ou tamanho.
// Confirmado o envio, a chave é descartada: mandar de novo o mesmo conteúdo depois disso é um
// envio novo, intencional.

const STORAGE_KEY = 'crm.pendingSends.v1';

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Pending = Record<string, { key: string; createdAt: number }>;

export type SendKeys = {
  /** Chave do envio com esta assinatura: a pendente, se houver, ou uma nova. */
  keyFor(signature: string): string;
  /** Envio confirmado pelo servidor: a chave deixa de valer para novas tentativas. */
  confirm(signature: string): void;
};

export function createSendKeys({ storage, now = Date.now, newKey = () => crypto.randomUUID() }: { storage: KeyValueStorage | null; now?: () => number; newKey?: () => string }): SendKeys {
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
  // Não expirar nem descartar chaves pendentes: se o envio foi aceito e a resposta se perdeu,
  // uma chave nova faria o servidor interpretar o retry como um segundo envio intencional.
  const fresh = (pending: Pending) => Object.fromEntries(Object.entries(pending).filter(([, value]) => value && typeof value.key === 'string' && Number.isFinite(value.createdAt)));
  return {
    keyFor(signature) {
      const pending = fresh(load());
      if (!storageOk || !storage) throw new Error('O armazenamento seguro desta aba está indisponível. O CRM bloqueou o envio para evitar duplicidade após recarregar a página.');
      const existing = pending[signature];
      if (existing) { save(pending); return existing.key; }
      const key = newKey();
      pending[signature] = { key, createdAt: now() };
      save(fresh(pending));
      if (!storageOk) throw new Error('Não foi possível salvar a chave de envio. O CRM bloqueou o envio para evitar duplicidade.');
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
