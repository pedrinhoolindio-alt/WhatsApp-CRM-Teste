// F1.7: o que fazer quando a conexão com o WhatsApp fecha (fora o 515, tratado no servidor).
// Queda recuperável de uma sessão já pareada → nova tentativa com espera crescente, até um
// limite. Nunca tenta de novo após logout, sessão substituída por outro aparelho/processo,
// conta proibida, sessão não pareada (QR) ou desconexão pedida pelo administrador.

/** Esperas entre tentativas; a última se repete até o limite de tentativas. */
export const DEFAULT_RECONNECT_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
export const MAX_RECONNECT_ATTEMPTS = 10;
const MAX_DELAY_MS = 10 * 60_000;

/**
 * Códigos (DisconnectReason do Baileys) em que tentar de novo não resolve ou atrapalha:
 * 401 loggedOut, 403 forbidden, 411 multideviceMismatch e 440 connectionReplaced (outra
 * instância assumiu a sessão; insistir faria as duas se derrubarem em sequência).
 */
export const NOT_RETRYABLE: Record<number, ReconnectStopReason> = {
  401: 'logged_out',
  403: 'forbidden',
  411: 'not_retryable',
  440: 'replaced'
};

export type ReconnectStopReason = 'logged_out' | 'forbidden' | 'replaced' | 'not_retryable' | 'not_paired' | 'manual' | 'exhausted' | 'lock_lost';

export type CloseDecision =
  | { action: 'reconnect'; attempt: number; delayMs: number }
  | { action: 'stop'; reason: ReconnectStopReason };

/** Lê WHATSAPP_RECONNECT_DELAYS_MS ("2000,5000,..."); valor ausente ou inválido usa o padrão. */
export function readReconnectDelays(value: string | undefined): number[] {
  if (!value || !value.trim()) return DEFAULT_RECONNECT_DELAYS_MS;
  const parts = value.split(',').map(part => part.trim());
  const delays = parts.map(Number);
  if (!delays.length || parts.some(part => !/^\d+$/.test(part)) || delays.some(delay => delay < 1 || delay > MAX_DELAY_MS)) {
    return DEFAULT_RECONNECT_DELAYS_MS;
  }
  return delays;
}

export function decideAfterClose(input: {
  statusCode: number | undefined;
  paired: boolean;
  manualStop: boolean;
  attemptsSoFar: number;
  delays?: number[];
  maxAttempts?: number;
}): CloseDecision {
  const delays = input.delays?.length ? input.delays : DEFAULT_RECONNECT_DELAYS_MS;
  const maxAttempts = input.maxAttempts ?? MAX_RECONNECT_ATTEMPTS;
  if (input.manualStop) return { action: 'stop', reason: 'manual' };
  if (input.statusCode !== undefined && NOT_RETRYABLE[input.statusCode]) return { action: 'stop', reason: NOT_RETRYABLE[input.statusCode] };
  // Sem sessão pareada a "conexão" é a tela de QR: tentar de novo geraria QR sem fim.
  if (!input.paired) return { action: 'stop', reason: 'not_paired' };
  if (input.attemptsSoFar >= maxAttempts) return { action: 'stop', reason: 'exhausted' };
  const attempt = input.attemptsSoFar + 1;
  return { action: 'reconnect', attempt, delayMs: delays[Math.min(attempt - 1, delays.length - 1)] };
}
