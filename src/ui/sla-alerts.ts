// F1.8 (ADR-002, seção 8A): destaque dos alertas de tempo na lista e no Kanban, sem React.
// O servidor decide quem recebe cada alerta (crm:sla-alert); a tela só guarda e mostra.
export type SlaLevel = 'ok' | 'attention' | 'breach';
export type SlaMap = Record<string, 'attention' | 'breach'>;
export type SlaAlertEvent = { conversationId: string; indicator: string; level: SlaLevel; seconds: number | null };

const SHORT: Record<string, string> = { tme: 'TME', tpr: 'TPR', tma: 'TMA', noReply: 'Sem resposta' };
const ORDER = ['noReply', 'tpr', 'tme', 'tma'];

/** Aplica um alerta (ou a limpeza, nível ok) ao mapa de uma conversa. */
export function applySlaAlert(current: SlaMap | undefined, alert: SlaAlertEvent): SlaMap {
  const next: SlaMap = { ...(current ?? {}) };
  if (alert.level === 'attention' || alert.level === 'breach') next[alert.indicator] = alert.level;
  else delete next[alert.indicator];
  return next;
}

/** Selo da conversa: o pior nível e os indicadores nele (null = nada a destacar). */
export function slaBadge(sla: SlaMap | undefined): { level: 'attention' | 'breach'; text: string } | null {
  const entries = Object.entries(sla ?? {}).filter(([, level]) => level === 'attention' || level === 'breach');
  if (!entries.length) return null;
  const level = entries.some(([, l]) => l === 'breach') ? 'breach' : 'attention';
  const names = entries.filter(([, l]) => l === level).map(([indicator]) => indicator)
    .sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map(indicator => SHORT[indicator] ?? indicator);
  return { level, text: `${names.join(', ')} ${level === 'breach' ? 'estourado' : 'em atenção'}` };
}

export const SLA_BADGE_STYLE: Record<'attention' | 'breach', { background: string; color: string }> = {
  attention: { background: '#fef3c7', color: '#92400e' },
  breach: { background: '#fee2e2', color: '#991b1b' }
};
