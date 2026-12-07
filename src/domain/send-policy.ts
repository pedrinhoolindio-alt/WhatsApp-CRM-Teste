// Regras de negócio de envio, independentes do armazenamento.
//
// As funções normalizePhone, validPhone, phoneKey, isOptOutMessage, campaignRecipientId
// e isWithinFortalezaSendWindow foram movidas de src/campaigns/engine.ts SEM mudança de
// comportamento (o motor antigo, baseado em Firestore, foi removido na Issue #51). Os testes em
// tests/domain.test.mjs fixam o comportamento atual.
import { createHash } from 'node:crypto';

/** Normaliza telefone brasileiro: só dígitos; com 10 ou 11 dígitos recebe o DDI 55. */
export function normalizePhone(value: string): string {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 10 || digits.length === 11 ? '55' + digits : digits;
}

export function validPhone(phone: string): boolean {
  return phone.length >= 10 && phone.length <= 15;
}

/** Chave estável e não reversível de um telefone (usada como id de opt-out e índices). */
export function phoneKey(phone: string): string {
  return createHash('sha256').update(phone).digest('hex');
}

/** Mensagem recebida que pede descadastramento (SAIR, PARAR, STOP, NÃO QUERO...). */
export function isOptOutMessage(text: string): boolean {
  const normalized = text.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLocaleUpperCase('pt-BR');
  return /^(SAIR|PARAR|STOP|CANCELAR|REMOVER)(?:\b|[.! ,\s])/.test(normalized)
    || /^(NAO QUERO|NAO ME ENVIE|NAO QUERO RECEBER)(?:\b|[.! ,\s])/.test(normalized);
}

/** Chave determinística do destinatário dentro de uma campanha: impede destinatário duplicado. */
export function campaignRecipientId(campaignId: string, phone: string): string {
  return createHash('sha256').update(campaignId + ':' + phone).digest('hex');
}

/** Janela de disparo de campanhas: segunda a sexta, 08:30 até 18:29, horário de Fortaleza. */
export function isWithinFortalezaSendWindow(now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Fortaleza', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const day = values.weekday;
  const minutes = Number(values.hour) * 60 + Number(values.minute);
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(day) && minutes >= 510 && minutes < 1110;
}

export type SendKind = 'campaign' | 'automation' | 'manual_reply';

export type SendDecision =
  | { allowed: true }
  | { allowed: false; reason: 'invalid_phone' | 'opted_out' | 'missing_consent' | 'outside_window' | 'duplicate' };

/**
 * Decisão única de envio, para ser chamada por TODAS as rotas de envio (campanha,
 * automação e resposta manual) antes de falar com o canal.
 *
 * - Opt-out bloqueia campanhas e automações sempre.
 * - Resposta manual a um atendimento aberto pelo próprio contato não é bloqueada por
 *   opt-out de marketing, a menos que a organização decida o contrário
 *   (`blockManualRepliesOnOptOut`). Essa é uma decisão de negócio pendente, registrada
 *   em docs/arquitetura/microsoft365/pendencias-ti-sesc.md.
 * - Envio já registrado com a mesma chave de idempotência nunca é repetido.
 */
export function evaluateSend(input: {
  kind: SendKind;
  phone: string;
  optedOut: boolean;
  hasConsent: boolean;
  alreadySent: boolean;
  now?: Date;
  blockManualRepliesOnOptOut?: boolean;
}): SendDecision {
  if (!validPhone(normalizePhone(input.phone))) return { allowed: false, reason: 'invalid_phone' };
  if (input.alreadySent) return { allowed: false, reason: 'duplicate' };
  const isMarketing = input.kind !== 'manual_reply';
  if (input.optedOut && (isMarketing || input.blockManualRepliesOnOptOut)) return { allowed: false, reason: 'opted_out' };
  if (isMarketing && !input.hasConsent) return { allowed: false, reason: 'missing_consent' };
  if (input.kind === 'campaign' && !isWithinFortalezaSendWindow(input.now)) return { allowed: false, reason: 'outside_window' };
  return { allowed: true };
}
