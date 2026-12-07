// Cliente mínimo do Microsoft Graph para OneDrive e Excel.
//
// Não obtém token sozinho: recebe uma função `getAccessToken` (no futuro, MSAL com a conta
// autorizada). Sem token válido, as chamadas falham com StorageUnavailableError; nunca
// simula sucesso. O `fetch` é injetável para os testes rodarem sem rede.
import { StorageUnavailableError } from '../../persistence/types.js';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export type GraphClientOptions = {
  getAccessToken: () => Promise<string>;
  fetch?: FetchLike;
  baseUrl?: string;
  maxRetries?: number;
  /** Espera entre tentativas; injetável nos testes. */
  sleep?: (ms: number) => Promise<void>;
};

export class GraphError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    // Mensagem sem corpo da resposta: o corpo pode trazer ids internos ou dados pessoais.
    super(`Microsoft Graph respondeu ${status} (${code}).`);
    this.name = 'GraphError';
  }
}

const RETRYABLE = new Set([429, 502, 503, 504]);

export class GraphClient {
  private readonly fetchImpl: FetchLike;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: GraphClientOptions) {
    this.fetchImpl = options.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.baseUrl = (options.baseUrl ?? 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
    this.maxRetries = options.maxRetries ?? 3;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  async json<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await this.send(method, path, body === undefined ? undefined : JSON.stringify(body), { 'Content-Type': 'application/json', ...headers });
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  async bytes(method: string, path: string, body?: Uint8Array, headers: Record<string, string> = {}): Promise<Uint8Array> {
    const res = await this.send(method, path, body, headers);
    return new Uint8Array(await res.arrayBuffer());
  }

  private async send(method: string, path: string, body: string | Uint8Array | undefined, headers: Record<string, string>) {
    const url = path.startsWith('https://') ? path : this.baseUrl + path;
    // URLs pré-autorizadas (sessão de upload) NÃO podem receber o token do Graph.
    const preAuthorized = path.startsWith('https://') && !url.startsWith(this.baseUrl + '/');
    let token = '';
    if (!preAuthorized) {
      try {
        token = await this.options.getAccessToken();
      } catch {
        throw new StorageUnavailableError('Sem autorização válida para acessar o OneDrive.');
      }
      if (!token) throw new StorageUnavailableError('Sem autorização válida para acessar o OneDrive.');
    }

    for (let attempt = 0; ; attempt++) {
      const auth: Record<string, string> = preAuthorized ? {} : { Authorization: `Bearer ${token}` };
      const res = await this.fetchImpl(url, { method, headers: { ...headers, ...auth }, body });
      if (res.status >= 200 && res.status < 300) return res;
      if (RETRYABLE.has(res.status) && attempt < this.maxRetries) {
        const retryAfter = Number(res.headers.get('Retry-After'));
        await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 500 * 2 ** attempt);
        continue;
      }
      let code = 'unknown';
      try { code = (JSON.parse(await res.text()) as { error?: { code?: string } }).error?.code || code; } catch { /* corpo não-JSON */ }
      throw new GraphError(res.status, code);
    }
  }
}
