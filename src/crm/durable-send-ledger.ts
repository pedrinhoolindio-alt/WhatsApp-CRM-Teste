// F1.7 — livro durável de idempotência dos envios.
// Registra a intenção ANTES de chamar o WhatsApp. Uma intenção sem resultado após reinício
// permanece ambígua e bloqueia reenvio automático: não existe garantia de exactly-once no Baileys.
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomically } from './stores.js';

type LedgerResult = { status: number; body: unknown };
type LedgerEntry = { fingerprint: string; state: 'pending' | 'completed'; createdAt: number; expiresAt: number; result?: LedgerResult };
type LedgerData = { version: 1; entries: Record<string, LedgerEntry> };

export type LedgerBegin = { kind: 'started' } | { kind: 'pending' | 'completed'; entry: LedgerEntry } | { kind: 'conflict' };

export class DurableSendLedger {
  private data: LedgerData;
  constructor(private readonly file: string, private readonly ttlMs = 24 * 60 * 60_000, private readonly maxEntries = 5000, private readonly now = Date.now) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let parsed: unknown = null;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Livro de envios ilegível; o CRM não pode iniciar com risco de duplicidade.'); }
    if (parsed === null) this.data = { version: 1, entries: {} };
    else {
      const value = parsed as LedgerData;
      if (!value || value.version !== 1 || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) throw new Error('Livro de envios inválido; o CRM não pode iniciar.');
      for (const entry of Object.values(value.entries)) {
        if (!entry || typeof entry.fingerprint !== 'string' || !['pending', 'completed'].includes(entry.state) || !Number.isFinite(entry.createdAt) || !Number.isFinite(entry.expiresAt) || (entry.state === 'completed' && (!entry.result || !Number.isInteger(entry.result.status)))) throw new Error('Livro de envios inválido; o CRM não pode iniciar.');
      }
      this.data = value;
    }
    this.prune();
  }
  private persist() { writeJsonAtomically(this.file, this.data); }
  private prune() {
    const now = this.now();
    for (const [key, entry] of Object.entries(this.data.entries)) if (entry.state === 'completed' && entry.expiresAt <= now) delete this.data.entries[key];
  }
  begin(key: string, fingerprint: string): LedgerBegin {
    this.prune();
    const existing = this.data.entries[key];
    if (existing) return existing.fingerprint !== fingerprint ? { kind: 'conflict' } : { kind: existing.state, entry: existing };
    if (Object.keys(this.data.entries).length >= this.maxEntries) {
      // Só remove resultados concluídos vencidos; intenções ambíguas nunca são descartadas.
      this.persist();
      throw new Error('Limite do livro de envios atingido; aguarde a limpeza de registros concluídos.');
    }
    this.data.entries[key] = { fingerprint, state: 'pending', createdAt: this.now(), expiresAt: Number.MAX_SAFE_INTEGER };
    this.persist();
    return { kind: 'started' };
  }
  complete(key: string, fingerprint: string, result: LedgerResult) {
    const entry = this.data.entries[key];
    if (!entry || entry.fingerprint !== fingerprint) throw new Error('Intenção de envio não encontrada no livro durável.');
    this.data.entries[key] = { ...entry, state: 'completed', result, expiresAt: this.now() + this.ttlMs };
    this.persist();
  }
  release(key: string, fingerprint: string) {
    const entry = this.data.entries[key];
    if (entry?.fingerprint === fingerprint && entry.state === 'pending') { delete this.data.entries[key]; this.persist(); }
  }
}
