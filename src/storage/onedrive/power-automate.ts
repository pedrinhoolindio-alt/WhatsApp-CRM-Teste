// Ponte entre o backend do CRM e o fluxo "CRM - Armazenamento" do Power Automate.
//
// O fluxo roda na conta do Pedro, com as conexões Excel Online (Business) e OneDrive for
// Business dele, sem registro de app no Entra ID. O CRM chama o gatilho
// "Quando uma solicitação HTTP for recebida". A URL do gatilho contém uma assinatura
// (sig=...) e por isso é SEGREDO: fica só em variável de ambiente do backend, nunca no
// frontend, em log ou em mensagem de erro.
//
// Contrato do fluxo (definição em power-automate/):
//   { action: 'list',     table }                       -> { rows: [{ coluna: valor }] }
//   { action: 'add',      table, row }                  -> { ok: true }
//   { action: 'update',   table, key, row }             -> { ok: true }   (key = coluna rowKey)
//   { action: 'upload',   name, contentBase64 }         -> { id }
//   { action: 'download', itemId }                      -> { contentBase64 }
import { StorageUnavailableError } from '../../persistence/types.js';
import { fromCell, type Cell, type Row, type TableTransport } from './excel-table.js';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type PowerAutomateOptions = {
  /** URL do gatilho HTTP do fluxo (segredo). */
  url: string;
  fetch?: FetchLike;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
};

export class FlowError extends Error {
  constructor(public readonly status: number) {
    // Nunca inclui a URL (tem assinatura) nem o corpo (pode ter dados pessoais).
    super(`O fluxo do Power Automate respondeu ${status}.`);
    this.name = 'FlowError';
  }
}

const RETRYABLE = new Set([429, 502, 503, 504]);

export class PowerAutomateClient {
  private readonly fetchImpl: FetchLike;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: PowerAutomateOptions) {
    let parsed: URL;
    try { parsed = new URL(options.url); } catch { throw new StorageUnavailableError('URL do fluxo do Power Automate não configurada.'); }
    if (parsed.protocol !== 'https:') throw new StorageUnavailableError('A URL do fluxo do Power Automate precisa ser https.');
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.maxRetries = options.maxRetries ?? 3;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async call<T>(body: Record<string, unknown>): Promise<T> {
    const payload = JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await this.fetchImpl(this.options.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
      } catch {
        if (attempt < this.maxRetries) { await this.sleep(500 * 2 ** attempt); continue; }
        throw new StorageUnavailableError('Não foi possível falar com o fluxo do Power Automate.');
      }
      if (res.status >= 200 && res.status < 300) {
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }
      if (RETRYABLE.has(res.status) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get('Retry-After'));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 500 * 2 ** attempt);
        continue;
      }
      throw new FlowError(res.status);
    }
  }
}

/** Tabelas do Excel pelo fluxo (conector Excel Online (Business)). */
export class FlowTableTransport implements TableTransport {
  constructor(private readonly client: PowerAutomateClient) {}

  async readAll(table: string, columns: readonly string[]): Promise<Row[]> {
    const res = await this.client.call<{ rows?: Array<Record<string, unknown>> }>({ action: 'list', table });
    return (res.rows ?? []).map(raw => Object.fromEntries(columns.map(name => [name, fromCell(raw[name])])));
  }

  async append(table: string, _columns: readonly string[], cells: Record<string, Cell>) {
    await this.client.call({ action: 'add', table, row: cells });
  }

  async update(table: string, _columns: readonly string[], rowKey: string, cells: Record<string, Cell>) {
    await this.client.call({ action: 'update', table, key: rowKey, row: cells });
  }
}

export interface FileTransport {
  upload(name: string, content: Uint8Array): Promise<string>;
  download(itemId: string): Promise<Uint8Array>;
}

/** Arquivos na pasta CRM/Anexos do OneDrive pelo fluxo (conector OneDrive for Business). */
export class FlowFileTransport implements FileTransport {
  constructor(private readonly client: PowerAutomateClient) {}

  async upload(name: string, content: Uint8Array) {
    const res = await this.client.call<{ id?: string }>({ action: 'upload', name, contentBase64: Buffer.from(content).toString('base64') });
    if (!res.id) throw new StorageUnavailableError('O fluxo não devolveu o identificador do arquivo.');
    return res.id;
  }

  async download(itemId: string) {
    const res = await this.client.call<{ contentBase64?: string }>({ action: 'download', itemId });
    return new Uint8Array(Buffer.from(res.contentBase64 ?? '', 'base64'));
  }
}
