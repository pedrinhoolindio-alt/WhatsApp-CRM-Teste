// F1.7 — livro durável de idempotência dos envios.
// Intenções pendentes nunca são descartadas automaticamente: o resultado pode ser ambíguo.
import fs from 'node:fs';
import fsp, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';

type LedgerResult = { status: number; body: unknown };
type LedgerEntry = { fingerprint: string; state: 'pending' | 'completed'; createdAt: number; expiresAt: number; result?: LedgerResult };
type LedgerData = { version: 1; entries: Record<string, LedgerEntry> };
export type LedgerBegin = { kind: 'started' } | { kind: 'pending' | 'completed'; entry: LedgerEntry } | { kind: 'conflict' };

export class DurableSendLedger {
  private data: LedgerData;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string, private readonly ttlMs = 24 * 60 * 60_000, private readonly maxEntries = 5000, private readonly now = Date.now) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let parsed: unknown;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') parsed = undefined;
      else throw new Error('Livro de envios ilegível; o CRM não pode iniciar com risco de duplicidade.');
    }
    if (parsed === undefined) this.data = { version: 1, entries: {} };
    else {
      const value = parsed as LedgerData;
      if (!value || value.version !== 1 || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) throw new Error('Livro de envios inválido; o CRM não pode iniciar.');
      for (const [key, entry] of Object.entries(value.entries)) {
        if (!key || !entry || typeof entry.fingerprint !== 'string' || !['pending', 'completed'].includes(entry.state)
          || !Number.isFinite(entry.createdAt) || !Number.isFinite(entry.expiresAt)
          || (entry.state === 'completed' && (!entry.result || !Number.isInteger(entry.result.status)))) {
          throw new Error('Livro de envios inválido; o CRM não pode iniciar.');
        }
      }
      this.data = value;
    }
  }

  // Todas as mutações passam pela mesma fila. A escrita é assíncrona para não bloquear o event loop.
  private transaction<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.writes.then(work, work);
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

  async begin(key: string, fingerprint: string): Promise<LedgerBegin> {
    return this.transaction(async () => {
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      this.prune(next);
      const existing = next.entries[key];
      if (existing) {
        if (existing.fingerprint !== fingerprint) return { kind: 'conflict' };
        return { kind: existing.state, entry: existing };
      }
      if (Object.keys(next.entries).length >= this.maxEntries) {
        if (Object.keys(next.entries).length !== Object.keys(this.data.entries).length) {
          await this.persist(next);
          this.data = next;
        }
        throw new Error('Limite do livro de envios atingido; registros pendentes não podem ser descartados com segurança.');
      }
      next.entries[key] = { fingerprint, state: 'pending', createdAt: this.now(), expiresAt: Number.MAX_SAFE_INTEGER };
      await this.persist(next);
      this.data = next;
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
      await this.persist(next);
      this.data = next;
    });
  }

  async release(key: string, fingerprint: string): Promise<void> {
    return this.transaction(async () => {
      const current = this.data.entries[key];
      if (!current || current.fingerprint !== fingerprint || current.state !== 'pending') return;
      const next: LedgerData = { version: 1, entries: { ...this.data.entries } };
      delete next.entries[key];
      await this.persist(next);
      this.data = next;
    });
  }
}
