// Linha do tempo operacional do atendimento (ADR-002, seção 8A).
// Guarda apenas transições e instantes UTC; nunca conteúdo de mensagens ou dados do contato.
import type { AssignmentRecord, ConversationStatus, ServiceTimelineEvent } from '../crm/types.js';

const EVENT_TYPES = new Set<ServiceTimelineEvent['type']>([
  'queue_entered', 'claimed', 'assigned', 'waiting_started', 'resumed', 'closed'
]);

export function createQueuedAssignment(at: string): AssignmentRecord {
  if (!Number.isFinite(Date.parse(at))) throw new TypeError('Horário da fila inválido.');
  return {
    assignedTo: null,
    assignedName: null,
    assignedAt: null,
    status: 'queue',
    statusVersion: 0,
    // Entrada na fila inicia o TME, mas não é uma mudança de status feita por usuário.
    // O statusChangedAt permanece nulo até a primeira transição operacional.
    serviceEvents: [{ type: 'queue_entered', at, actorId: null, assignedTo: null }]
  };
}

/**
 * Cliente escreveu de novo depois do atendimento encerrado: abre um novo ciclo na fila
 * (quantas vezes for). O histórico de eventos e as mensagens anteriores ficam guardados;
 * os relógios de SLA contam a partir deste novo "queue_entered".
 */
export function reopenClosedAssignment(record: AssignmentRecord, at: string): AssignmentRecord {
  if (!Number.isFinite(Date.parse(at))) throw new TypeError('Horário da fila inválido.');
  const { closeReason: _reason, closeNote: _note, ...rest } = record as AssignmentRecord & { closeReason?: unknown; closeNote?: unknown };
  // Mensagem no mesmo segundo do encerramento (horário do WhatsApp sem milissegundos): o novo
  // ciclo nunca começa antes do encerramento, para a linha do tempo seguir em ordem.
  const closedAt = Date.parse(record.statusChangedAt ?? '');
  if (Number.isFinite(closedAt) && Date.parse(at) < closedAt) at = new Date(closedAt).toISOString();
  return {
    ...rest,
    assignedTo: null,
    assignedName: null,
    assignedAt: null,
    status: 'queue',
    statusVersion: (record.statusVersion ?? 0) + 1,
    statusChangedAt: at,
    serviceEvents: [...(record.serviceEvents ?? []), { type: 'queue_entered', at, actorId: null, assignedTo: null }]
  };
}

/** Encerrado e o cliente falou depois do encerramento? Então precisa voltar para a fila. */
export function needsReopen(record: AssignmentRecord | undefined, customerAt: string): boolean {
  if (!record || record.status !== 'closed') return false;
  const closedAt = Date.parse(record.statusChangedAt ?? '');
  const at = Date.parse(customerAt);
  if (!Number.isFinite(at)) return false;
  if (!Number.isFinite(closedAt)) return true;
  // O WhatsApp informa o horário da mensagem em segundos inteiros; o encerramento tem
  // milissegundos. Mensagem no mesmo segundo do encerramento também reabre: na dúvida,
  // o cliente volta para a Sala de Espera em vez de ficar sem resposta (QA do PR 152).
  return at >= Math.floor(closedAt / 1000) * 1000;
}

export function serviceEventForTransition(input: {
  previousStatus: ConversationStatus;
  nextStatus: ConversationStatus;
  previousAssignee: string | null;
  nextAssignee: string | null;
  actorId: string;
  at: string;
}): ServiceTimelineEvent | null {
  const { previousStatus, nextStatus, previousAssignee, nextAssignee, actorId, at } = input;
  if (!actorId || !Number.isFinite(Date.parse(at))) throw new TypeError('Evento de atendimento inválido.');

  let type: ServiceTimelineEvent['type'] | null = null;
  if (nextStatus === 'queue' && previousStatus !== 'queue') type = 'queue_entered';
  else if (previousStatus === 'queue' && nextStatus === 'in_progress') type = 'claimed';
  // Reabrir um atendimento finalizado direto com alguém abre um novo ciclo com esse atendente.
  else if (previousStatus === 'closed' && nextStatus === 'in_progress') type = 'claimed';
  else if (previousStatus === 'in_progress' && nextStatus === 'waiting') type = 'waiting_started';
  else if (previousStatus === 'waiting' && nextStatus === 'in_progress') type = 'resumed';
  else if (nextStatus === 'closed' && previousStatus !== 'closed') type = 'closed';
  else if (previousStatus === 'in_progress' && nextStatus === 'in_progress' && previousAssignee !== nextAssignee) type = 'assigned';

  return type ? { type, at, actorId, assignedTo: nextAssignee } : null;
}

export function messageMarkersOf(record: AssignmentRecord | undefined): Pick<AssignmentRecord, 'firstReplyAt' | 'lastCustomerMessageAt' | 'lastReplyAt'> {
  return {
    ...(record?.firstReplyAt !== undefined ? { firstReplyAt: record.firstReplyAt } : {}),
    ...(record?.lastCustomerMessageAt !== undefined ? { lastCustomerMessageAt: record.lastCustomerMessageAt } : {}),
    ...(record?.lastReplyAt !== undefined ? { lastReplyAt: record.lastReplyAt } : {})
  };
}

const later = (previous: string | undefined, next: string) => previous && Date.parse(previous) >= Date.parse(next) ? previous : next;

/** Registra somente o instante mais recente recebido do cliente, mesmo com eventos fora de ordem. */
export function recordCustomerMessage(record: AssignmentRecord, at: string): AssignmentRecord {
  if (!Number.isFinite(Date.parse(at))) throw new TypeError('Horário da mensagem inválido.');
  return { ...record, lastCustomerMessageAt: later(record.lastCustomerMessageAt, at) };
}

/** Registra resposta confirmada pelo WhatsApp pelo CRM, nunca mensagens enviadas pelo celular. */
export function recordReply(record: AssignmentRecord, at: string): AssignmentRecord {
  if (!Number.isFinite(Date.parse(at))) throw new TypeError('Horário da resposta inválido.');
  const events = [...(record.serviceEvents ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastQueue = [...events].reverse().find(event => event.type === 'queue_entered');
  const claim = [...events].reverse().find(event => event.type === 'claimed'
    && (!lastQueue || Date.parse(event.at) >= Date.parse(lastQueue.at)));
  const hasHumanReplyThisCycle = claim !== undefined
    && record.firstReplyAt !== undefined
    && Date.parse(record.firstReplyAt) >= Date.parse(claim.at);
  const isHumanReplyAfterClaim = claim !== undefined && Date.parse(at) >= Date.parse(claim.at);
  return {
    ...record,
    lastReplyAt: later(record.lastReplyAt, at),
    ...(hasHumanReplyThisCycle || !isHumanReplyAfterClaim ? {} : { firstReplyAt: at })
  };
}

/**
 * Responder diretamente pela fila equivale a assumir o atendimento. Também corrige
 * registros em que o ciclo atual está ativo, mas não recebeu o evento claimed.
 * Um atendimento ativo pertencente a outra pessoa nunca é tomado por esta rotina.
 */
export function claimForReply(record: AssignmentRecord, actorId: string, actorName: string, at: string): AssignmentRecord {
  if (!actorId || !actorName || !Number.isFinite(Date.parse(at))) throw new TypeError('Resposta de atendimento inválida.');
  if (record.status === 'in_progress' && record.assignedTo && record.assignedTo !== actorId) return record;
  const events = [...(record.serviceEvents ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastQueue = [...events].reverse().find(event => event.type === 'queue_entered');
  const claim = [...events].reverse().find(event => event.type === 'claimed'
    && (!lastQueue || Date.parse(event.at) >= Date.parse(lastQueue.at)));
  if (record.status !== 'queue' && claim) return record;
  const event = serviceEventForTransition({
    previousStatus: 'queue', nextStatus: 'in_progress',
    previousAssignee: null, nextAssignee: actorId, actorId, at
  });
  if (!event) return record;
  return appendServiceEvent({
    ...record, assignedTo: actorId, assignedName: actorName, assignedAt: at,
    status: 'in_progress', statusVersion: (record.statusVersion ?? 0) + 1, statusChangedAt: at
  }, event);
}

export function appendServiceEvent(
  record: AssignmentRecord,
  event: ServiceTimelineEvent
): AssignmentRecord {
  if (!EVENT_TYPES.has(event.type) || !Number.isFinite(Date.parse(event.at))
    || (event.actorId !== null && typeof event.actorId !== 'string')
    || (event.assignedTo !== null && typeof event.assignedTo !== 'string')) {
    throw new TypeError('Evento de atendimento inválido.');
  }
  return { ...record, serviceEvents: [...(record.serviceEvents ?? []), event] };
}

/** Um atendimento do cliente: da entrada na fila (ou do primeiro evento) até o encerramento. */
export type ServiceCycle = {
  openedAt: string;
  /** Quem atendeu, na ordem (assumiu, recebeu transferência). Ids internos. */
  attendantIds: string[];
  closedAt: string | null;
  /** Motivo do encerramento: só o do último ciclo fica guardado no atendimento. */
  closeReason: string | null;
};

/**
 * Histórico de atendimentos do cliente para a ficha (DNA do cliente, só leitura): agrupa os
 * eventos em ciclos. Não lê nem devolve texto de mensagem. O mais recente vem primeiro.
 */
export function serviceCycles(events: readonly ServiceTimelineEvent[] | undefined, lastCloseReason?: string | null): ServiceCycle[] {
  const sorted = [...(events ?? [])].filter(event => Number.isFinite(Date.parse(event.at)) && EVENT_TYPES.has(event.type))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const cycles: ServiceCycle[] = [];
  let current: ServiceCycle | null = null;
  for (const event of sorted) {
    if (!current || current.closedAt) {
      current = { openedAt: event.at, attendantIds: [], closedAt: null, closeReason: null };
      cycles.push(current);
    }
    if (event.assignedTo && !current.attendantIds.includes(event.assignedTo)) current.attendantIds.push(event.assignedTo);
    if (event.type === 'closed') current.closedAt = event.at;
  }
  const last = cycles[cycles.length - 1];
  if (last?.closedAt && lastCloseReason) last.closeReason = lastCloseReason;
  return cycles.reverse();
}
