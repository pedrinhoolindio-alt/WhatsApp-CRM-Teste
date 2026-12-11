// Aviso na tela quando o tempo de um atendimento estoura (pedido do Pedro, 11/12):
// "nunca deixar o cliente esquecido". Lógica pura, testada em tests/distribuicao-leads.test.mjs.
//
// - Só alertas de estouro (level "breach"). Quem recebe é decidido no servidor
//   (src/crm/sla-audience.ts): o atendente do caso, quem pode pegar da fila e o supervisor.
// - "Ciente" esconde o aviso por REMIND_MS; se o tempo continuar estourado, ele volta.
// - Quando o alerta some (respondeu, pegou, encerrou), a marca é esquecida: um novo estouro
//   do mesmo atendimento avisa de novo.

import { QUEUE_NAME } from './labels';

export type PopupAlert = { conversationId: string; indicator: 'tme' | 'tpr' | 'tma' | 'noReply'; level: 'attention' | 'breach'; elapsedSeconds: number; thresholdSeconds: number };

export const REMIND_MS = 5 * 60 * 1000;

export const POPUP_INDICATOR_TEXT: Record<PopupAlert['indicator'], string> = {
  tme: `está esperando na ${QUEUE_NAME} sem ninguém pegar`,
  tpr: 'ainda não recebeu a primeira resposta',
  tma: 'está com o atendimento aberto além do tempo',
  noReply: 'mandou mensagem e está sem resposta'
};

export const alertKey = (alert: Pick<PopupAlert, 'conversationId' | 'indicator'>) => `${alert.conversationId}:${alert.indicator}`;

/** Alertas que devem aparecer agora, do mais atrasado para o menos. */
export function popupAlerts(alerts: PopupAlert[], acknowledged: Record<string, number>, now: number): PopupAlert[] {
  return alerts
    .filter(alert => alert.level === 'breach')
    .filter(alert => {
      const ackAt = acknowledged[alertKey(alert)];
      return !(typeof ackAt === 'number' && now - ackAt < REMIND_MS);
    })
    .sort((a, b) => (b.elapsedSeconds - b.thresholdSeconds) - (a.elapsedSeconds - a.thresholdSeconds));
}

/** Esquece as marcas de alertas que já não existem (o próximo estouro avisa de novo). */
export function pruneAcknowledged(alerts: PopupAlert[], acknowledged: Record<string, number>): Record<string, number> {
  const live = new Set(alerts.filter(a => a.level === 'breach').map(alertKey));
  const next: Record<string, number> = {};
  for (const [key, at] of Object.entries(acknowledged)) if (live.has(key)) next[key] = at;
  return next;
}

/** "12 min", "1 h 05 min". */
export function formatWait(seconds: number): string {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${String(minutes % 60).padStart(2, '0')} min`;
}
