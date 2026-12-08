// Credencial do proprietário do CRM (acesso exclusivo, Issue #51).
//
// A senha nunca é guardada: só um hash scrypt com sal aleatório, no formato
//   scrypt:<N>:<r>:<p>:<sal base64url>:<hash base64url>
// (":" em vez de "$" para o valor não ser interpretado por shells e arquivos .env)
// gerado por `npm run owner:hash` e guardado no segredo CRM_OWNER_PASSWORD_HASH.
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const MIN_OWNER_PASSWORD_LENGTH = 12;
const KEY_LENGTH = 64;
const DEFAULT_PARAMS = { N: 16384, r: 8, p: 1 };

export type OwnerPasswordHash = { N: number; r: number; p: number; salt: Buffer; hash: Buffer };

export function hashOwnerPassword(password: string, salt: Buffer = randomBytes(16)): string {
  if (typeof password !== 'string' || password.length < MIN_OWNER_PASSWORD_LENGTH) {
    throw new Error(`A senha precisa ter pelo menos ${MIN_OWNER_PASSWORD_LENGTH} caracteres.`);
  }
  const { N, r, p } = DEFAULT_PARAMS;
  const hash = scryptSync(password, salt, KEY_LENGTH, { N, r, p });
  return ['scrypt', N, r, p, salt.toString('base64url'), hash.toString('base64url')].join(':');
}

/** Lê o formato do hash. Devolve null se estiver malformado (o servidor trata como não configurado). */
export function parseOwnerPasswordHash(value: string): OwnerPasswordHash | null {
  const parts = (value ?? '').trim().split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  const isPowerOfTwo = Number.isInteger(N) && N > 1 && (N & (N - 1)) === 0;
  if (!isPowerOfTwo || N < 16384 || N > 1048576 || r !== 8 || !Number.isInteger(p) || p < 1 || p > 4) return null;
  const salt = Buffer.from(parts[4], 'base64url');
  const hash = Buffer.from(parts[5], 'base64url');
  if (salt.length < 16 || hash.length !== KEY_LENGTH) return null;
  return { N, r, p, salt, hash };
}

/** Compara em tempo constante. Sempre executa o scrypt, mesmo com senha vazia. */
export function verifyOwnerPassword(password: string, stored: OwnerPasswordHash): boolean {
  const candidate = scryptSync(typeof password === 'string' ? password : '', stored.salt, KEY_LENGTH, {
    N: stored.N, r: stored.r, p: stored.p, maxmem: 256 * stored.N * stored.r + 1024 * 1024
  });
  return timingSafeEqual(candidate, stored.hash);
}

/** Igualdade de textos em tempo constante (usada para o e-mail). */
export function sameText(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}
