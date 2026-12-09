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
  else if (previousStatus === 'in_progress' && nextStatus === 'waiting') type = 'waiting_started';
  else if (previousStatus === 'waiting' && nextStatus === 'in_progress') type = 'resumed';
  else if (nextStatus === 'closed' && previousStatus !== 'closed') type = 'closed';
  else if (previousStatus === 'in_progress' && nextStatus === 'in_progress' && previousAssignee !== nextAssignee) type = 'assigned';

  return type ? { type, at, actorId, assignedTo: nextAssignee } : null;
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
