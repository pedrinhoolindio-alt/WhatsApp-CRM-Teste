// Mensagem automática fora do expediente: regra pura (sem WhatsApp, sem disco), testável.
// O expediente e os feriados são os mesmos de Configurações › Horário de atendimento (SLA).
import { businessSecondsBetween } from '../domain/sla-engine.js';
import type { SlaSettings } from '../domain/sla-settings.js';

export type AwaySettings = { enabled: boolean; text: string };

export const AWAY_MAX_TEXT = 1000;
/** Mensagem do cliente mais antiga que isto é histórico sincronizado, não conversa ao vivo. */
export const AWAY_FRESH_MS = 10 * 60 * 1000;
/** Se um atendente respondeu há menos que isto, alguém está atendendo: não manda o aviso. */
export const AWAY_HUMAN_QUIET_MS = 30 * 60 * 1000;
/** Registros de aviso enviados mais antigos que isto podem ser descartados do arquivo. */
export const AWAY_SENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const DEFAULT_AWAY_SETTINGS: Readonly<AwaySettings> = Object.freeze({
  enabled: false,
  text: 'Olá, {nome}! Recebemos sua mensagem, mas estamos fora do horário de atendimento agora. Assim que voltarmos, respondemos por aqui.'
});

/** Lê o que veio do arquivo ou da tela. Texto vazio fica desligado. */
export function normalizeAwaySettings(input: unknown): AwaySettings {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const text = typeof value.text === 'string' ? value.text.trim().slice(0, AWAY_MAX_TEXT) : '';
  return { enabled: value.enabled === true && text.length > 0, text: text || DEFAULT_AWAY_SETTINGS.text };
}

/** Dentro do expediente agora? Sem expediente configurado (24 horas), sempre dentro. */
export function isWithinBusinessHours(nowMs: number, settings: SlaSettings): boolean {
  if (settings.businessHours === null) return true;
  return businessSecondsBetween(nowMs, nowMs + 1000, settings) > 0;
}

export type AwayDecisionInput = {
  away: AwaySettings;
  sla: SlaSettings;
  nowMs: number;
  /** Horário da mensagem do cliente (do WhatsApp). */
  messageAtMs: number;
  /** Último aviso fora do expediente mandado para esta conversa. */
  lastAwayAtMs?: number | null;
  /** Última resposta de um atendente pelo CRM nesta conversa (mensagens automáticas não contam). */
  lastHumanReplyAtMs?: number | null;
};

export type AwayDecision = { send: true } | { send: false; reason: 'disabled' | 'stale' | 'open' | 'already_sent' | 'human_active' };

/**
 * Manda o aviso no máximo uma vez por período fechado: se desde o último aviso não passou nenhum
 * segundo de expediente, o cliente já foi avisado desta vez. Na próxima noite (ou feriado), avisa de novo.
 */
export function decideAwayMessage(input: AwayDecisionInput): AwayDecision {
  const { away, sla, nowMs, messageAtMs } = input;
  if (!away.enabled || !away.text.trim()) return { send: false, reason: 'disabled' };
  if (!Number.isFinite(messageAtMs) || nowMs - messageAtMs > AWAY_FRESH_MS) return { send: false, reason: 'stale' };
  if (isWithinBusinessHours(nowMs, sla)) return { send: false, reason: 'open' };
  const lastAway = input.lastAwayAtMs;
  if (typeof lastAway === 'number' && Number.isFinite(lastAway) && lastAway <= nowMs && businessSecondsBetween(lastAway, nowMs, sla) === 0) {
    return { send: false, reason: 'already_sent' };
  }
  const lastHuman = input.lastHumanReplyAtMs;
  if (typeof lastHuman === 'number' && Number.isFinite(lastHuman) && lastHuman <= nowMs && nowMs - lastHuman < AWAY_HUMAN_QUIET_MS) {
    return { send: false, reason: 'human_active' };
  }
  return { send: true };
}

/** Arquivo de avisos já mandados: { [conversationId]: ISO }. Ignora o que não for válido. */
export function normalizeAwaySent(input: unknown, nowMs: number): Map<string, string> {
  const result = new Map<string, string>();
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const [id, at] of Object.entries(input as Record<string, unknown>)) {
    if (!id || typeof at !== 'string') continue;
    const ms = Date.parse(at);
    if (!Number.isFinite(ms) || nowMs - ms > AWAY_SENT_RETENTION_MS) continue;
    result.set(id, new Date(ms).toISOString());
  }
  return result;
}
