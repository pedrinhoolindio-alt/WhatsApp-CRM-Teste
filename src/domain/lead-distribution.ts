// Distribuição de leads receptivos entre atendentes (pedido do Pedro, 11/12).
//
// - Cada atendente tem um modo: "manual" (puxa da fila quando quiser) ou "auto" (recebe
//   sozinho, sempre quem tem MENOS atendimentos abertos, até o máximo configurado).
// - Só recebe no automático quem está ativo, com "Assumir conversas da fila", conectado ao
//   CRM agora e abaixo do limite. Ninguém disponível = o lead fica na fila (Caixa de entrada).
// - Empate de carga: quem recebeu há mais tempo (rodízio); depois, nome.
// - Só o receptivo passa por aqui: o ativo continua indo direto para quem iniciou.
// Funções puras: o servidor (server.ts) aplica o resultado e grava.
import type { AssignmentRecord } from '../crm/types.js';

export type DistributionMode = 'manual' | 'auto';
export type DistributionSetting = { mode: DistributionMode; maxConcurrent: number };

export const MIN_CONCURRENT = 1;
export const MAX_CONCURRENT = 50;
export const DEFAULT_DISTRIBUTION: Readonly<DistributionSetting> = Object.freeze({ mode: 'manual', maxConcurrent: 5 });

export type ValidationResult = { ok: true; value: DistributionSetting } | { ok: false; error: string };

export function validateDistributionSetting(input: unknown): ValidationResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Informe o modo de distribuição.' };
  const data = input as Record<string, unknown>;
  if (data.mode !== 'manual' && data.mode !== 'auto') return { ok: false, error: 'Escolha distribuição automática ou manual.' };
  const max = data.maxConcurrent === undefined && data.mode === 'manual' ? DEFAULT_DISTRIBUTION.maxConcurrent : data.maxConcurrent;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < MIN_CONCURRENT || max > MAX_CONCURRENT) {
    return { ok: false, error: `O máximo de atendimentos simultâneos deve ser um número inteiro de ${MIN_CONCURRENT} a ${MAX_CONCURRENT}.` };
  }
  return { ok: true, value: { mode: data.mode, maxConcurrent: max } };
}

/** Atendimentos abertos (em atendimento ou aguardando cliente) de cada atendente. */
export function openLoadByUser(assignments: Iterable<AssignmentRecord>): Map<string, number> {
  const load = new Map<string, number>();
  for (const record of assignments) {
    if (!record.assignedTo) continue;
    if (record.status !== 'in_progress' && record.status !== 'waiting') continue;
    load.set(record.assignedTo, (load.get(record.assignedTo) ?? 0) + 1);
  }
  return load;
}

export type DistributionCandidate = {
  id: string;
  name: string;
  setting: DistributionSetting;
  online: boolean;
  load: number;
  /** Último atendimento recebido (ISO), para o rodízio no empate. */
  lastAssignedAt: string | null;
};

const at = (value: string | null) => {
  const n = value ? Date.parse(value) : NaN;
  return Number.isFinite(n) ? n : -Infinity;
};

/** Quem recebe o próximo lead no automático, ou null (fica na fila). */
export function pickAttendant(candidates: DistributionCandidate[]): DistributionCandidate | null {
  const able = candidates.filter(c => c.setting.mode === 'auto' && c.online && c.load < c.setting.maxConcurrent);
  if (!able.length) return null;
  able.sort((a, b) => a.load - b.load || at(a.lastAssignedAt) - at(b.lastAssignedAt) || a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  return able[0];
}

export type QueuedLead = { conversationId: string; queuedAt: string };

/**
 * Plano de distribuição: leads da fila do mais antigo para o mais novo, cada um para quem tem
 * menos atendimentos naquele momento. A carga sobe a cada lead entregue no próprio plano.
 */
export function planDistribution(queue: QueuedLead[], candidates: DistributionCandidate[], now: string): Array<{ conversationId: string; userId: string; userName: string }> {
  const pool = candidates.map(c => ({ ...c }));
  const ordered = [...queue].sort((a, b) => at(a.queuedAt) - at(b.queuedAt) || a.conversationId.localeCompare(b.conversationId));
  const plan: Array<{ conversationId: string; userId: string; userName: string }> = [];
  for (const lead of ordered) {
    const chosen = pickAttendant(pool);
    if (!chosen) break;
    chosen.load += 1;
    chosen.lastAssignedAt = now;
    plan.push({ conversationId: lead.conversationId, userId: chosen.id, userName: chosen.name });
  }
  return plan;
}

/** Entrega automática: em atendimento com o escolhido, evento "assigned" sem ator humano. */
export function autoAssignedRecord(record: AssignmentRecord, user: { id: string; name: string }, now: string): AssignmentRecord {
  return {
    ...record,
    assignedTo: user.id,
    assignedName: user.name,
    assignedAt: now,
    status: 'in_progress',
    statusVersion: (record.statusVersion ?? 0) + 1,
    statusChangedAt: now,
    serviceEvents: [...(record.serviceEvents ?? []), { type: 'assigned', at: now, actorId: null, assignedTo: user.id }]
  };
}

/**
 * Com mais de um atendente na equipe, o lead novo aparece só na Caixa de entrada (fila) e não
 * na lista de conversas, para ninguém responder sem antes pegar o atendimento.
 */
export function queueOnlyInInbox(attendants: number): boolean {
  return attendants > 1;
}
