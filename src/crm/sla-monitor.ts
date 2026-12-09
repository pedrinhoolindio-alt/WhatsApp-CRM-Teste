// F1.8 (ADR-002, seção 8A): verificação periódica dos tempos e disparo dos alertas.
//
// - check() calcula os níveis de cada conversa (src/domain/sla.ts) e devolve só as mudanças:
//   cada alerta sai uma vez por conversa, indicador e nível (atenção, depois estourado) e é
//   limpo (nível `ok`) quando a situação se resolve. O servidor chama check() a cada 30 s.
// - Não envia nada ao cliente e não depende do WhatsApp.
// - levelsOf() dá o estado atual para a lista de conversas (a tela destaca sem esperar).
// - Quem recebe cada alerta (audienceOf): o responsável pela conversa, o administrador geral e
//   quem tem `alerts.view_all`, e só se a pessoa enxerga a conversa; quem a vê só em prévia
//   recebe o id da prévia, nunca o id real.
import { SLA_INDICATORS, type SlaIndicator, type SlaSettings } from '../domain/sla-settings.js';
import { computeSla, type SlaLevel } from '../domain/sla.js';
import { actorOf } from './access.js';
import { has } from '../domain/access-contract.js';
import type { CrmUser } from '../auth.js';
import type { AssignmentRecord, StoredConversation } from './types.js';

export type SlaAlert = { conversationId: string; indicator: SlaIndicator; level: SlaLevel; seconds: number | null };
export type SlaLevels = Partial<Record<SlaIndicator, Exclude<SlaLevel, 'ok'>>>;

export function createSlaMonitor(input: {
  conversations: Map<string, StoredConversation>;
  assignments: Map<string, AssignmentRecord>;
  settings: () => SlaSettings;
  now?: () => number;
}) {
  const { conversations, assignments, settings } = input;
  const now = input.now ?? (() => Date.now());
  const current = new Map<string, SlaLevels>();

  function check(): SlaAlert[] {
    const changes: SlaAlert[] = [];
    const config = settings();
    const at = now();
    const seen = new Set<string>();
    for (const [id, conversation] of conversations) {
      const record = assignments.get(id);
      if (!record) continue;
      seen.add(id);
      const result = computeSla({
        status: record.status,
        events: record.serviceEvents ?? [],
        firstReplyAt: record.firstReplyAt ?? null,
        lastCustomerMessageAt: record.lastCustomerMessageAt ?? null,
        lastReplyAt: record.lastReplyAt ?? null
      }, config, at);
      const before = current.get(id) ?? {};
      const after: SlaLevels = {};
      for (const indicator of SLA_INDICATORS) {
        const level = result.levels[indicator];
        if (level !== 'ok') after[indicator] = level;
        if ((before[indicator] ?? 'ok') !== level) changes.push({ conversationId: conversation.id, indicator, level, seconds: result.running[indicator] });
      }
      if (Object.keys(after).length) current.set(id, after); else current.delete(id);
    }
    // Conversa que sumiu (ou perdeu a atribuição): limpa o que estava ativo.
    for (const [id, levels] of [...current]) {
      if (seen.has(id)) continue;
      for (const indicator of Object.keys(levels) as SlaIndicator[]) changes.push({ conversationId: id, indicator, level: 'ok', seconds: null });
      current.delete(id);
    }
    return changes;
  }

  return {
    check,
    levelsOf(id: string): SlaLevels {
      return { ...(current.get(id) ?? {}) };
    }
  };
}

/** Quem pode receber o alerta desta conversa (além de ver a conversa ao menos em prévia). */
export function receivesSlaAlert(user: CrmUser, record: AssignmentRecord | undefined): boolean {
  const actor = actorOf(user);
  // Conta desativada não recebe nada; o administrador geral tem todas as caixas.
  if (actor.kind === 'user' && !actor.active) return false;
  if (has(actor, 'alerts.view_all')) return true;
  return Boolean(record?.assignedTo && record.assignedTo === user.id);
}
