// Rotas de conversas (lista, assumir, transferir, status). Extraídas do server.ts na F1.4;
// o estado continua no server.ts e chega por injeção.
//
// F1.8 (ADR-002, PR 4): as regras são as do contrato (src/domain/access-contract.ts):
// - lista: conversas completas + prévias da fila (sem texto nem telefone), por usuário;
// - assumir: só conversa na fila (409 se já tem responsável), com queue.claim; aceita o id
//   opaco da prévia;
// - transferir: conversations.assign; destino = conta ativa ou o administrador geral;
// - status: decideTransition (409 transição inválida, 403 sem permissão);
// - conversa fora do alcance do usuário responde 404, como se não existisse.
//
// PR 5 (seção 7): cada mudança grava a intenção na auditoria antes de acontecer (sem ela,
// 503 e nada muda) e o resultado depois; recusas de escopo e de permissão viram `denied`.
import { companyOfId } from '../company-scope.js';
import express from 'express';
import { currentUser, type CrmUser } from '../../auth.js';
import { canAssign, canClaim, decideTransition, STATUSES } from '../../domain/access-contract.js';
import { actorOf, type ConversationAccessControl, type VisibleConversation } from '../access.js';
import type { AssignmentRecord, ConversationStatus, StoredConversation } from '../types.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied, beginAudit } from '../audited.js';
import { messageMarkersOf, serviceCycles, serviceEventForTransition } from '../../domain/service-timeline.js';

export type ConversationRoutesDeps = {
  /** Atendimento ficou com alguém (Pegar): vira negócio no funil. */
  onAssigned?: (conversationId: string, userId: string) => void;
  conversations: Map<string, StoredConversation>;
  assignments: Map<string, AssignmentRecord>;
  saveAssignments: () => void;
  emitConversationHistory: () => void;
  withAssignment: (conversation: StoredConversation) => StoredConversation;
  visibleConversations: (user: CrmUser) => VisibleConversation[];
  access: Pick<ConversationAccessControl, 'access' | 'resolve'>;
  /** Destino válido de uma transferência: conta ativa ou o administrador geral. */
  assignableUser: (id: string, companyId?: string) => { id: string; name: string } | null;
  /** Auditoria (opcional nos testes de unidade). */
  audit?: AuditLog;
};

const NOT_FOUND = { error: 'Conversa não encontrada.' };

export const CLOSE_REASONS = [
  { id: 'matriculado', label: 'Matriculado / venda realizada' },
  { id: 'vai_retornar', label: 'Vai pensar / retorna depois' },
  { id: 'sem_interesse', label: 'Sem interesse' },
  { id: 'sem_resposta', label: 'Sem resposta do cliente' },
  { id: 'preco', label: 'Preço / condição de pagamento' },
  { id: 'horario', label: 'Horário ou local não atende' },
  { id: 'concorrente', label: 'Escolheu outra instituição' },
  { id: 'informacao', label: 'Só queria informação' },
  { id: 'outro', label: 'Outro' }
] as const;

export function conversationRoutes({ onAssigned, assignments, saveAssignments, emitConversationHistory, withAssignment, visibleConversations, access, assignableUser, audit }: ConversationRoutesDeps) {
  const router = express.Router();

  // F1.6: se a gravação falhar, a memória já voltou ao estado do disco; responde erro sem
  // emitir histórico novo e sem expor detalhes do sistema de arquivos.
  function saved(res: express.Response) {
    try {
      saveAssignments();
      return true;
    } catch (error) {
      console.error('[CRM][assignments] Falha ao gravar atendimento:', error);
      res.status(500).json({ error: 'Não foi possível salvar o atendimento. Tente novamente.' });
      return false;
    }
  }

  /**
   * Grava o novo estado do atendimento subindo a versão do status (ADR-002, seção 8). Toda
   * mudança por estas rotas sobe a versão: o Kanban usa isso para não sobrescrever uma mudança
   * feita por outra pessoa enquanto o quadro estava aberto.
   */
  function put(id: string, next: Omit<AssignmentRecord, 'statusVersion' | 'statusChangedAt' | 'serviceEvents'>, actorId: string) {
    const previous = assignments.get(id);
    const at = new Date().toISOString();
    const event = serviceEventForTransition({
      previousStatus: previous?.status ?? 'queue',
      nextStatus: next.status,
      previousAssignee: previous?.assignedTo ?? null,
      nextAssignee: next.assignedTo,
      actorId,
      at
    });
    assignments.set(id, {
      ...next,
      // Mudanças de responsável/status não podem apagar as observações internas existentes.
      ...(previous?.observations !== undefined ? { observations: previous.observations } : {}),
      ...messageMarkersOf(previous),
      statusVersion: (previous?.statusVersion ?? 0) + 1,
      statusChangedAt: at,
      ...(previous?.serviceEvents || event
        ? { serviceEvents: [...(previous?.serviceEvents ?? []), ...(event ? [event] : [])] }
        : {})
    });
  }

  /** Conversa pelo id (ou id da prévia) que este usuário enxerga ao menos como prévia. */
  function target(req: express.Request, route: string): StoredConversation | null {
    const conversation = access.resolve(String(req.params.id ?? ''));
    if (!conversation) return null;
    if (access.access(currentUser(req), conversation) !== 'none') return conversation;
    auditDenied(audit, currentUser(req), route, { type: 'conversation', id: conversation.id }, conversation.id);
    return null;
  }
  function refuse(req: express.Request, route: string, conversation: StoredConversation) {
    auditDenied(audit, currentUser(req), route, { type: 'conversation', id: conversation.id }, conversation.id);
  }
  const auditTarget = (conversation: StoredConversation) => ({ type: 'conversation' as const, id: conversation.id });
  const describe = (record: AssignmentRecord | undefined) => ({ status: record?.status ?? 'queue', assignedTo: record?.assignedTo ?? null });

  router.get('/api/conversations', (req, res) => {
    res.json(visibleConversations(currentUser(req)));
  });

  // Ficha do cliente (DNA do cliente, só leitura): atendimentos anteriores desta conversa, com
  // entrada, quem atendeu e encerramento. Sem texto de mensagens; mesma regra de acesso da conversa.
  router.get('/api/conversations/:id/service-history', (req, res) => {
    const user = currentUser(req);
    const conversation = access.resolve(String(req.params.id ?? ''));
    if (!conversation || access.access(user, conversation) !== 'full') {
      if (conversation) auditDenied(audit, user, 'conversations.history.view', { type: 'conversation', id: conversation.id }, conversation.id);
      return res.status(404).json(NOT_FOUND);
    }
    const record = assignments.get(conversation.id);
    const reasons = new Map<string, string>(CLOSE_REASONS.map(item => [item.id, item.label]));
    const cycles = serviceCycles(record?.serviceEvents, record?.closeReason ?? null).map(cycle => ({
      openedAt: cycle.openedAt,
      closedAt: cycle.closedAt,
      attendants: cycle.attendantIds.map(id => assignableUser(id)?.name ?? 'Atendente removido'),
      closeReason: cycle.closeReason ? reasons.get(cycle.closeReason) ?? null : null
    }));
    return res.json({ conversationId: conversation.id, status: record?.status ?? 'queue', cycles });
  });

  // Observações internas: só quem tem acesso completo à conversa pode ler/alterar.
  // A prévia da fila nunca recebe notas, mesmo que o usuário consiga ver o cartão.
  router.put('/api/conversations/:id/observations', (req, res) => {
    const user = currentUser(req);
    const conversation = access.resolve(String(req.params.id ?? ''));
    if (!conversation || access.access(user, conversation) !== 'full') {
      if (conversation) auditDenied(audit, user, 'conversations.observations.update', { type: 'conversation', id: conversation.id }, conversation.id);
      return res.status(404).json(NOT_FOUND);
    }
    if (typeof req.body?.observations !== 'string') return res.status(400).json({ error: 'Informe as observações em texto.' });
    const observations = req.body.observations.trim();
    if (observations.length > 2000) return res.status(400).json({ error: 'As observações devem ter no máximo 2.000 caracteres.' });
    const current = assignments.get(conversation.id);
    if ((current?.observations ?? '') === observations) return res.json({ ok: true, conversation: withAssignment(conversation) });
    const step = beginAudit(audit, res, user, { action: 'conversations.observations.update', target: auditTarget(conversation), conversationId: conversation.id, details: { characters: observations.length } });
    if (!step) return;
    assignments.set(conversation.id, {
      assignedTo: current?.assignedTo ?? null,
      assignedName: current?.assignedName ?? null,
      assignedAt: current?.assignedAt ?? null,
      status: current?.status ?? 'queue',
      ...(current?.statusVersion !== undefined ? { statusVersion: current.statusVersion } : {}),
      ...(current?.statusChangedAt !== undefined ? { statusChangedAt: current.statusChangedAt } : {}),
      ...(current?.serviceEvents !== undefined ? { serviceEvents: current.serviceEvents } : {}),
      ...messageMarkersOf(current),
      observations
    });
    if (!saved(res)) return step.error('save_failed');
    step.ok({ characters: observations.length });
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/claim', (req, res) => {
    const user = currentUser(req);
    const conversation = target(req, 'conversations.claim');
    if (!conversation) return res.status(404).json(NOT_FOUND);
    const current = assignments.get(conversation.id);
    // Sem await entre conferir e gravar: dois pedidos simultâneos não assumem os dois.
    if (!canClaim(actorOf(user), current)) {
      if (current?.assignedTo || (current?.status ?? 'queue') !== 'queue') {
        return res.status(409).json({ error: 'Este atendimento não está mais na fila.' });
      }
      refuse(req, 'conversations.claim', conversation);
      return res.status(403).json({ error: 'Sua conta não pode assumir conversas da fila.' });
    }
    const step = beginAudit(audit, res, user, { action: 'conversations.claim', target: auditTarget(conversation), conversationId: conversation.id });
    if (!step) return;
    put(conversation.id, { assignedTo: user.id, assignedName: user.name, assignedAt: new Date().toISOString(), status: 'in_progress' }, user.id);
    if (!saved(res)) return step.error('save_failed');
    step.ok({ statusBefore: describe(current).status, statusAfter: 'in_progress', assignedAfter: user.id });
    onAssigned?.(conversation.id, user.id);
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/assign', (req, res) => {
    const user = currentUser(req);
    const conversation = target(req, 'conversations.assign');
    if (!conversation) return res.status(404).json(NOT_FOUND);
    if (!canAssign(actorOf(user))) {
      refuse(req, 'conversations.assign', conversation);
      return res.status(403).json({ error: 'Sua conta não pode distribuir nem transferir atendimentos.' });
    }
    const targetId = typeof req.body?.userId === 'string' ? req.body.userId : '';
    // Multiempresa: só transfere para alguém da empresa da conversa.
    const destination = targetId ? assignableUser(targetId, companyOfId(conversation.id)) : null;
    if (targetId && !destination) return res.status(400).json({ error: 'Selecione um atendente ativo válido.' });
    const current = assignments.get(conversation.id);
    const step = beginAudit(audit, res, user, { action: 'conversations.assign', target: auditTarget(conversation), conversationId: conversation.id });
    if (!step) return;
    if (!destination) put(conversation.id, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' }, user.id);
    else put(conversation.id, { assignedTo: destination.id, assignedName: destination.name, assignedAt: new Date().toISOString(), status: 'in_progress' }, user.id);
    if (!saved(res)) return step.error('save_failed');
    step.ok({ assignedBefore: describe(current).assignedTo, assignedAfter: destination?.id ?? null, statusBefore: describe(current).status, statusAfter: destination ? 'in_progress' : 'queue' });
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/status', (req, res) => {
    const user = currentUser(req);
    const conversation = target(req, 'conversations.status');
    if (!conversation) return res.status(404).json(NOT_FOUND);
    const status = req.body?.status as ConversationStatus;
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Status inválido.' });
    // Motivo (lista fixa) e observação do encerramento; a tela de conversa sempre pede o motivo.
    const closeReason = typeof req.body?.closeReason === 'string' && CLOSE_REASONS.some(item => item.id === req.body.closeReason) ? req.body.closeReason as string : null;
    const closeNote = typeof req.body?.closeNote === 'string' ? req.body.closeNote.trim().slice(0, 1000) : '';
    const current = assignments.get(conversation.id);
    const expected = req.body?.expectedVersion;
    if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0)) return res.status(400).json({ error: 'Versão inválida.' });
    const decision = decideTransition(actorOf(user), current, status);
    // Kanban e tela mandam a versão que viram: se outra pessoa mudou depois, 409 stale_version sem
    // gravar, auditar nem devolver a conversa. A permissão vem antes: só recebe o conflito quem
    // poderia fazer a mudança (decisão ok) ou quem vê a conversa por completo e esbarrou numa
    // transição que a mudança concorrente tornou inválida. Recusa por permissão segue 403.
    const stale = expected !== undefined && expected !== (current?.statusVersion ?? 0);
    if (stale && (decision.ok || (decision.reason === 'invalid_transition' && access.access(user, conversation) === 'full'))) {
      return res.status(409).json({ error: 'Este atendimento mudou enquanto você olhava. Confira a situação atual e tente de novo.', code: 'stale_version' });
    }
    if (!decision.ok) {
      if (decision.reason === 'invalid_transition') return res.status(409).json({ error: 'Essa mudança de status não é permitida a partir do status atual.' });
      refuse(req, 'conversations.status', conversation);
      return res.status(403).json({ error: 'Sua conta não pode fazer essa mudança neste atendimento.' });
    }
    const step = beginAudit(audit, res, user, { action: 'conversations.status', target: auditTarget(conversation), conversationId: conversation.id, details: { kind: decision.kind } });
    if (!step) return;
    if (decision.kind === 'claim' || (decision.kind === 'reopen' && status === 'in_progress')) {
      // Assumir da fila ou reabrir um atendimento finalizado: fica com quem fez a ação, que
      // passa a poder enviar mensagem. O motivo do encerramento anterior não vai junto.
      put(conversation.id, { assignedTo: user.id, assignedName: user.name, assignedAt: new Date().toISOString(), status: 'in_progress' }, user.id);
    } else if (decision.kind === 'reopen' || decision.kind === 'return') {
      put(conversation.id, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' }, user.id);
    } else {
      put(conversation.id, { assignedTo: current?.assignedTo ?? null, assignedName: current?.assignedName ?? null, assignedAt: current?.assignedAt ?? null, status }, user.id);
      if (status === 'closed') {
        const record = assignments.get(conversation.id)!;
        assignments.set(conversation.id, { ...record, closeReason: closeReason ?? undefined, closeNote: closeNote || undefined });
      }
    }
    if (!saved(res)) return step.error('save_failed');
    const after = assignments.get(conversation.id);
    step.ok({ kind: decision.kind, statusBefore: describe(current).status, statusAfter: status, assignedBefore: describe(current).assignedTo, assignedAfter: after?.assignedTo ?? null });
    // Todo atendimento é oportunidade: quem pega ou reabre fica com o card em Negócios.
    if (status === 'in_progress' && (decision.kind === 'claim' || decision.kind === 'reopen')) onAssigned?.(conversation.id, user.id);
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  return router;
}
