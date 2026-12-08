// Verificação em duas etapas do proprietário (TOTP, RFC 6238), sem biblioteca nem provedor
// externo: só node:crypto. Compatível com Google Authenticator, Microsoft Authenticator,
// Authy e afins (SHA-1, 6 dígitos, passo de 30 s), que é o padrão que esses apps aceitam.
//
// - O segredo fica só no servidor, na variável CRM_OWNER_TOTP_SECRET (base32), gerado por
//   `npm run owner:totp`. Ele não é mostrado em log nem devolvido por nenhuma rota.
// - Aceita o código do passo atual e de um passo antes ou depois (relógio do celular
//   adiantado ou atrasado até ~30 s).
// - Cada código vale uma vez: depois de usado, códigos do mesmo passo ou de passos
//   anteriores são recusados (proteção contra reaproveitamento de código visto ou capturado).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
/** Passos aceitos antes e depois do atual. */
export const TOTP_WINDOW = 1;
/** 20 bytes = 160 bits, o tamanho recomendado pela RFC 4226 para HMAC-SHA1. */
const SECRET_BYTES = 20;
const MIN_SECRET_BYTES = 16;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(data: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodifica base32 (aceita minúsculas, espaços e "=" de preenchimento). null se inválido. */
export function base32Decode(text: string): Uint8Array | null {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(SECRET_BYTES));
}

/** Segredo válido para uso (base32 com pelo menos 128 bits). null se inválido. */
export function parseTotpSecret(text: string): Uint8Array | null {
  const key = base32Decode(text);
  return key && key.length >= MIN_SECRET_BYTES ? key : null;
}

export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/** Código de 6 dígitos para um passo (HOTP da RFC 4226 com contador = passo). */
export function totpCodeForStep(key: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Confere o código. Devolve o passo usado (para impedir reuso) ou null.
 * `lastUsedStep`: passo do último código aceito; ele e os anteriores são recusados.
 * Todas as janelas são calculadas e comparadas em tempo constante.
 */
export function verifyTotp(code: string, key: Uint8Array, nowMs: number, lastUsedStep = -1): number | null {
  const typed = String(code ?? '').replace(/\s/g, '');
  const wellFormed = new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(typed);
  const candidate = Buffer.from(wellFormed ? typed : '0'.repeat(TOTP_DIGITS));
  const current = totpStep(nowMs);
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step++) {
    const equal = timingSafeEqual(candidate, Buffer.from(totpCodeForStep(key, step)));
    if (equal && wellFormed && step > lastUsedStep && matched === null) matched = step;
  }
  return matched;
}

/** Endereço otpauth:// para cadastrar no app autenticador (como texto ou QR). */
export function totpUri(secret: string, account: string, issuer = 'ConversaCRM'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}
