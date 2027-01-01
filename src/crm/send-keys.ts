// F1.7: chaves de idempotência do lado do navegador (usadas por src/App.tsx).
// Cada envio (conversa + conteúdo) tem a sua chave, guardada até o servidor confirmar:
// - sobrevive a recarregar a página (sessionStorage da aba) até o servidor confirmar;
// - vários envios pendentes são independentes: tentar de novo o primeiro depois de mandar
//   outro reaproveita a chave do primeiro;
// - arquivo é identificado pelo SHA-256 dos bytes, não pelo nome ou tamanho.
// Confirmado o envio, a chave é descartada: mandar de novo o mesmo conteúdo depois disso é um
// envio novo, intencional.
//
// Prazos (R-3 do parecer v3 do PR #141, contrato em send-ttl.ts): uma chave comum vale no
// navegador por SEND_KEY_TTL_MS (23 h), menos que as 24 h em que o servidor guarda o resultado
// concluído. Assim o navegador nunca reaproveita uma chave que o servidor já esqueceu.
// Chaves marcadas como incertas (o servidor respondeu "resultado incerto") nunca expiram nem saem
// pelo teto: só a conferência do atendente (confirm) as remove.
// Limite da proteção: a chave é desta aba. Outra aba, outro computador ou outro atendente geram
// outra chave, e um novo envio nesses casos é tratado como envio novo.
import { SEND_KEY_MAX_ENTRIES, SEND_KEY_TTL_MS } from './send-ttl.js';

const STORAGE_KEY = 'crm.pendingSends.v1';

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;
type PendingEntry = { key: string; createdAt: number; uncertain?: boolean };
type Pending = Record<string, PendingEntry>;

export type SendKeys = {
  /** Chave do envio com esta assinatura: a pendente, se houver, ou uma nova. */
  keyFor(signature: string): string;
  /** Envio confirmado pelo servidor (ou conferido como já enviado): a chave deixa de valer. */
  confirm(signature: string): void;
  /** O servidor respondeu "resultado incerto": a chave fica guardada até a conferência. */
  markUncertain(signature: string): void;
  /** Conferido como não enviado: a chave volta a ser comum (a nova tentativa usa a mesma). */
  clearUncertain(signature: string): void;
  isUncertain(signature: string): boolean;
  /** Quantas chaves estão guardadas (para testes e diagnóstico). */
  size(): number;
};

export function createSendKeys({ storage, now = Date.now, newKey = () => crypto.randomUUID(), ttlMs = SEND_KEY_TTL_MS, maxEntries = SEND_KEY_MAX_ENTRIES }: { storage: KeyValueStorage | null; now?: () => number; newKey?: () => string; ttlMs?: number; maxEntries?: number }): SendKeys {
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
  // Limpeza: descarta registros inválidos, chaves comuns vencidas e, acima do teto, as chaves
  // comuns mais antigas. Incertas nunca saem aqui.
  const fresh = (pending: Pending): Pending => {
    const at = now();
    const valid = Object.entries(pending).filter(([, value]) => value && typeof value.key === 'string' && Number.isFinite(value.createdAt)
      && (value.uncertain === true || at - value.createdAt < ttlMs));
    const common = valid.filter(([, value]) => value.uncertain !== true).sort(([, a], [, b]) => a.createdAt - b.createdAt);
    const drop = new Set(common.slice(0, Math.max(0, common.length - maxEntries)).map(([signature]) => signature));
    return Object.fromEntries(valid.filter(([signature]) => !drop.has(signature)));
  };
  const update = (signature: string, change: (entry: PendingEntry) => PendingEntry | null) => {
    const pending = fresh(load());
    const entry = pending[signature];
    if (!entry) { save(pending); return; }
    const next = change(entry);
    if (next) pending[signature] = next; else delete pending[signature];
    save(pending);
  };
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
    confirm(signature) { update(signature, () => null); },
    markUncertain(signature) { update(signature, entry => ({ ...entry, uncertain: true })); },
    clearUncertain(signature) { update(signature, entry => ({ key: entry.key, createdAt: now() })); },
    isUncertain(signature) { return fresh(load())[signature]?.uncertain === true; },
    size() { return Object.keys(fresh(load())).length; }
  };
}

export const textSendSignature = (conversationId: string, text: string) => JSON.stringify(['text', conversationId, text]);

/** Assinatura de envio de arquivo: conversa, legenda e SHA-256 do conteúdo. */
export async function fileSendSignature(conversationId: string, caption: string, bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return JSON.stringify(['file', conversationId, caption, hex]);
}
