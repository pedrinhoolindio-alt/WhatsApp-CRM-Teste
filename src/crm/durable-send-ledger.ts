// F1.7 — livro durável de idempotência dos envios.
// Intenções pendentes nunca são descartadas automaticamente: o resultado pode ser ambíguo.
// Saídas de uma intenção pendente (R-2 do parecer v3 do PR #141):
// - o eco do próprio envio chega do WhatsApp com o messageId escolhido antes do envio
//   (confirmEcho): o envio aconteceu, vira concluído;
// - o atendente que fez o envio, ou um administrador, decide explicitamente (resolve):
//   'sent' (já foi, não reenviar) ou 'not_sent' (não saiu; a chave volta a valer).
// Capacidade: concluídos mais antigos saem primeiro quando falta espaço; pendentes nunca.
// Cada usuário tem um teto de pendentes, para que um só não esgote o livro de todos.
// Livro ilegível ou inválido não derruba o servidor: o livro fica indisponível, os envios com
// chave recebem 503 (nada sai) e o arquivo original não é sobrescrito.
import fs from 'node:fs';
import fsp, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';

/** Prazo dos resultados concluídos. O navegador descarta as chaves antes disso (send-ttl.ts). */
import { SEND_LEDGER_COMPLETED_TTL_MS } from './send-ttl.js';

type LedgerResult = { status: number; body: unknown };
export type LedgerResolution = { by: string; at: number; decision: 'sent' | 'echo' };
type LedgerEntry = {
  fingerprint: string;
  state: 'pending' | 'completed';
  createdAt: number;
  expiresAt: number;
  result?: LedgerResult;
  /** Usuário dono da chave (para o limite por usuário e para quem pode resolver). */
  owner?: string;
  /** Id da mensagem escolhido antes do envio: liga a intenção ao eco do WhatsApp. */
  messageId?: string;
  /** Anexos preservados por envio ambíguo (reconciliados pelo eco ou removidos se 'not_sent'). */
  mediaIds?: string[];
  resolution?: LedgerResolution;
};
type LedgerData = { version: 1; entries: Record<string, LedgerEntry> };
export type LedgerBegin = { kind: 'started' } | { kind: 'pending' | 'completed'; entry: LedgerEntry } | { kind: 'conflict' };
export type PendingSummary = { id: string; scope: string; owner: string | null; createdAt: number; messageId: string | null; mediaIds: string[] };
export type LedgerStats = {
  available: boolean;
  reason: string | null;
  entries: number;
  pending: number;
  completed: number;
  maxEntries: number;
  maxPendingPerOwner: number;
  oldestPendingAt: number | null;
};

export class LedgerUnavailableError extends Error {
  constructor(reason: string) { super(reason); this.name = 'LedgerUnavailableError'; }
}
/** Livro cheio só de pendentes: nenhum concluído pode sair para abrir espaço. */
export class LedgerFullError extends Error {
  constructor() { super('Limite do livro de envios atingido; registros pendentes não podem ser descartados com segurança.'); this.name = 'LedgerFullError'; }
}
/** Este usuário já tem pendentes demais: só ele é bloqueado até resolvê-los. */
export class LedgerOwnerLimitError extends Error {
  constructor() { super('Você tem envios com resultado incerto aguardando conferência. Confira-os antes de enviar mais.'); this.name = 'LedgerOwnerLimitError'; }
}

export type LedgerOptions = { ttlMs?: number; maxEntries?: number; maxPendingPerOwner?: number; now?: () => number };

const encodeId = (key: string) => Buffer.from(key, 'utf8').toString('base64url');
export const decodeLedgerId = (id: string) => Buffer.from(id, 'base64url').toString('utf8');

export class DurableSendLedger {
  private data: LedgerData = { version: 1, entries: {} };
  private writes: Promise<unknown> = Promise.resolve();
  private unavailable: string | null = null;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxPendingPerOwner: number;
  private readonly now: () => number;

  constructor(private readonly file: string, options: LedgerOptions | number = {}, maxEntries?: number, now?: () => number) {
    // Assinatura antiga (file, ttlMs, maxEntries, now) continua aceita.
    const opts: LedgerOptions = typeof options === 'number' ? { ttlMs: options, maxEntries, now } : options;
    this.ttlMs = opts.ttlMs ?? SEND_LEDGER_COMPLETED_TTL_MS;
    this.maxEntries = opts.maxEntries ?? 5000;
    this.maxPendingPerOwner = opts.maxPendingPerOwner ?? 50;
    this.now = opts.now ?? Date.now;
    try {
      this.data = DurableSendLedger.load(file);
    } catch (error) {
      this.unavailable = (error as Error).message;
      console.error('[CRM][send-ledger] Livro de envios indisponível; envios com chave ficam bloqueados (nada é enviado):', this.unavailable);
    }
  }

  private static load(file: string): LedgerData {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, entries: {} };
      throw new Error('Livro de envios ilegível; envios bloqueados para evitar duplicidade.');
    }
    const value = parsed as LedgerData;
    const invalid = 'Livro de envios inválido; envios bloqueados para evitar duplicidade.';
    if (!value || value.version !== 1 || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) throw new Error(invalid);
    for (const [key, entry] of Object.entries(value.entries)) {
      if (!key || !entry || typeof entry.fingerprint !== 'string' || !['pending', 'completed'].includes(entry.state)
        || !Number.isFinite(entry.createdAt) || !Number.isFinite(entry.expiresAt)
        || (entry.state === 'completed' && (!entry.result || !Number.isInteger(entry.result.status)))
        || (entry.owner !== undefined && typeof entry.owner !== 'string')
        || (entry.messageId !== undefined && typeof entry.messageId !== 'string')
        || (entry.mediaIds !== undefined && (!Array.isArray(entry.mediaIds) || entry.mediaIds.some(id => typeof id !== 'string')))) {
        throw new Error(invalid);
      }
    }
    return value;
  }

  private ensureAvailable() {
    if (this.unavailable) throw new LedgerUnavailableError(this.unavailable);
  }

  // Todas as mutações passam pela mesma fila. A escrita é assíncrona para não bloquear o event loop.
  private transaction<T>(work: () => Promise<T>): Promise<T> {
    const guarded = async () => { this.ensureAvailable(); return work(); };
    const operation = this.writes.then(guarded, guarded);
    this.writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private async persist(data: LedgerData) {
    const directory = path.dirname(this.file);
    const temp = this.file + '.' + process.pid + '.tmp';
    let handle: FileHandle | undefined;
    try {
      await fsp.mkdir(directory, { recursive: true });
      handle = await fsp.open(temp, 'w', 0o600);
      await handle.chmod(0o600);
      await handle.writeFile(JSON.stringify(data, null, 2), 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      // O arquivo temporário já recebeu chmod(0600); o rename preserva essas permissões.
      // Não executar operações que possam falhar depois do rename e deixar memória/disco divergentes.
      await fsp.rename(temp, this.file);
      let dirHandle: FileHandle | undefined;
      try { dirHandle = await fsp.open(directory, 'r'); await dirHandle.sync(); }
      catch { /* Nem todo sistema de arquivos permite fsync em diretórios. */ }
      finally { await dirHandle?.close().catch(() => undefined); }
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await fsp.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private prune(data: LedgerData) {
    const now = this.now();
    for (const [key, entry] of Object.entries(data.entries)) {
      if (entry.state === 'completed' && entry.expiresAt <= now) delete data.entries[key];
    }
  }

  /** Abre espaço descartando os concluídos que vencem primeiro. Pendentes nunca saem. */
  private evictCompleted(data: LedgerData) {
    const size = () => Object.keys(data.entries).length;
    if (size() < this.maxEntries) return;
    const completed = Object.entries(data.entries).filter(([, entry]) => entry.state === 'completed').sort(([, a], [, b]) => a.expiresAt - b.expiresAt);
    for (const [key] of completed) {
      if (size() < this.maxEntries) break;
      delete data.entries[key];
    }
  }

  private commit(next: LedgerData) {
    return this.persist(next).then(() => { this.data = next; });
  }

  async begin(key: string, fingerprint: string, meta: { owner?: string; messageId?: string } = {}): Promise<LedgerBegin> {
    return this.transaction(async () => {
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      this.prune(next);
      const existing = next.entries[key];
      if (existing) {
        if (existing.fingerprint !== fingerprint) return { kind: 'conflict' };
        return { kind: existing.state, entry: existing };
      }
      if (meta.owner !== undefined) {
        const ownerPending = Object.values(next.entries).filter(entry => entry.state === 'pending' && entry.owner === meta.owner).length;
        if (ownerPending >= this.maxPendingPerOwner) throw new LedgerOwnerLimitError();
      }
      this.evictCompleted(next);
      if (Object.keys(next.entries).length >= this.maxEntries) {
        if (Object.keys(next.entries).length !== Object.keys(this.data.entries).length) await this.commit(next);
        throw new LedgerFullError();
      }
      next.entries[key] = {
        fingerprint, state: 'pending', createdAt: this.now(), expiresAt: Number.MAX_SAFE_INTEGER,
        ...(meta.owner !== undefined ? { owner: meta.owner } : {}),
        ...(meta.messageId ? { messageId: meta.messageId } : {})
      };
      await this.commit(next);
      return { kind: 'started' };
    });
  }

  async complete(key: string, fingerprint: string, result: LedgerResult): Promise<void> {
    return this.transaction(async () => {
      const current = this.data.entries[key];
      if (!current || current.fingerprint !== fingerprint) throw new Error('Intenção de envio não encontrada no livro durável.');
      if (current.state === 'completed') return;
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      next.entries[key] = { ...current, state: 'completed', result, expiresAt: this.now() + this.ttlMs };
      await this.commit(next);
    });
  }

  async release(key: string, fingerprint: string): Promise<void> {
    return this.transaction(async () => {
      const current = this.data.entries[key];
      if (!current || current.fingerprint !== fingerprint || current.state !== 'pending') return;
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      delete next.entries[key];
      await this.commit(next);
    });
  }

  /** Anexo preservado por um envio ambíguo: fica ligado à intenção para reconciliação. */
  async attachMedia(key: string, fingerprint: string, mediaId: string): Promise<void> {
    return this.transaction(async () => {
      const current = this.data.entries[key];
      if (!current || current.fingerprint !== fingerprint || current.state !== 'pending') return;
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      next.entries[key] = { ...current, mediaIds: [...new Set([...(current.mediaIds ?? []), mediaId])] };
      await this.commit(next);
    });
  }

  /**
   * Decisão explícita sobre uma intenção pendente (atendente dono ou administrador).
   * 'sent': o envio aconteceu; a chave passa a reproduzir esse resultado (não reenvia).
   * 'not_sent': não saiu; a intenção é apagada e a mesma chave pode enviar de novo.
   * Devolve a intenção resolvida (com os anexos ligados a ela) ou null se não havia pendente.
   */
  async resolve(key: string, decision: 'sent' | 'not_sent', by: string): Promise<LedgerEntry | null> {
    return this.transaction(async () => {
      const current = this.data.entries[key];
      if (!current || current.state !== 'pending') return null;
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      if (decision === 'not_sent') delete next.entries[key];
      else {
        next.entries[key] = {
          ...current, state: 'completed', expiresAt: this.now() + this.ttlMs,
          result: { status: 200, body: { ok: true, id: current.messageId ?? null, status: 'confirmed_by_operator' } },
          resolution: { by, at: this.now(), decision: 'sent' }
        };
      }
      await this.commit(next);
      return current;
    });
  }

  /** Intenção pendente cujo id de mensagem é este (só memória, sem disco). */
  pendingByMessageId(messageId: string): { key: string; entry: LedgerEntry } | null {
    if (this.unavailable || !messageId) return null;
    for (const [key, entry] of Object.entries(this.data.entries)) {
      if (entry.state === 'pending' && entry.messageId === messageId) return { key, entry };
    }
    return null;
  }

  /** O WhatsApp devolveu o eco desta mensagem: o envio aconteceu. Conclui a intenção pendente. */
  async confirmEcho(messageId: string): Promise<LedgerEntry | null> {
    return this.transaction(async () => {
      const found = this.pendingByMessageId(messageId);
      if (!found) return null;
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      next.entries[found.key] = {
        ...found.entry, state: 'completed', expiresAt: this.now() + this.ttlMs,
        result: { status: 200, body: { ok: true, id: messageId, status: 'sent_to_whatsapp', reconciled: true } },
        resolution: { by: 'whatsapp-echo', at: this.now(), decision: 'echo' }
      };
      await this.commit(next);
      return found.entry;
    });
  }

  /** Pendentes para a ferramenta de administração (sem conteúdo da mensagem). */
  listPending(owner?: string): PendingSummary[] {
    if (this.unavailable) throw new LedgerUnavailableError(this.unavailable);
    return Object.entries(this.data.entries)
      .filter(([, entry]) => entry.state === 'pending' && (owner === undefined || entry.owner === owner))
      .map(([key, entry]) => ({ id: encodeId(key), scope: key.split('\u0000')[0] ?? '', owner: entry.owner ?? null, createdAt: entry.createdAt, messageId: entry.messageId ?? null, mediaIds: entry.mediaIds ?? [] }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  ownerOf(key: string): string | null {
    return this.data.entries[key]?.owner ?? null;
  }

  stats(): LedgerStats {
    const entries = Object.values(this.data.entries);
    const pending = entries.filter(entry => entry.state === 'pending');
    return {
      available: !this.unavailable,
      reason: this.unavailable,
      entries: entries.length,
      pending: pending.length,
      completed: entries.length - pending.length,
      maxEntries: this.maxEntries,
      maxPendingPerOwner: this.maxPendingPerOwner,
      oldestPendingAt: pending.length ? Math.min(...pending.map(entry => entry.createdAt)) : null
    };
  }
}
