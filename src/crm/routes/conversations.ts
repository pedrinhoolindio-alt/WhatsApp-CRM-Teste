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
import express from 'express';
import { currentUser, type CrmUser } from '../../auth.js';
import { canAssign, canClaim, decideTransition, STATUSES } from '../../domain/access-contract.js';
import { actorOf, type ConversationAccessControl, type VisibleConversation } from '../access.js';
import type { AssignmentRecord, ConversationStatus, StoredConversation } from '../types.js';

export type ConversationRoutesDeps = {
  conversations: Map<string, StoredConversation>;
  assignments: Map<string, AssignmentRecord>;
  saveAssignments: () => void;
  emitConversationHistory: () => void;
  withAssignment: (conversation: StoredConversation) => StoredConversation;
  visibleConversations: (user: CrmUser) => VisibleConversation[];
  access: Pick<ConversationAccessControl, 'access' | 'resolve'>;
  /** Destino válido de uma transferência: conta ativa ou o administrador geral. */
  assignableUser: (id: string) => { id: string; name: string } | null;
};

const NOT_FOUND = { error: 'Conversa não encontrada.' };

export function conversationRoutes({ assignments, saveAssignments, emitConversationHistory, withAssignment, visibleConversations, access, assignableUser }: ConversationRoutesDeps) {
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

  /** Conversa pelo id (ou id da prévia) que este usuário enxerga ao menos como prévia. */
  function target(req: express.Request): StoredConversation | null {
    const conversation = access.resolve(String(req.params.id ?? ''));
    if (!conversation) return null;
    return access.access(currentUser(req), conversation) === 'none' ? null : conversation;
  }

  router.get('/api/conversations', (req, res) => {
    res.json(visibleConversations(currentUser(req)));
  });

  router.post('/api/conversations/:id/claim', (req, res) => {
    const user = currentUser(req);
    const conversation = target(req);
    if (!conversation) return res.status(404).json(NOT_FOUND);
    const current = assignments.get(conversation.id);
    // Sem await entre conferir e gravar: dois pedidos simultâneos não assumem os dois.
    if (!canClaim(actorOf(user), current)) {
      if (current?.assignedTo || (current?.status ?? 'queue') !== 'queue') {
        return res.status(409).json({ error: 'Este atendimento não está mais na fila.' });
      }
      return res.status(403).json({ error: 'Sua conta não pode assumir conversas da fila.' });
    }
    assignments.set(conversation.id, { assignedTo: user.id, assignedName: user.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
    if (!saved(res)) return;
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/assign', (req, res) => {
    const user = currentUser(req);
    const conversation = target(req);
    if (!conversation) return res.status(404).json(NOT_FOUND);
    if (!canAssign(actorOf(user))) return res.status(403).json({ error: 'Sua conta não pode distribuir nem transferir atendimentos.' });
    const targetId = typeof req.body?.userId === 'string' ? req.body.userId : '';
    if (!targetId) assignments.set(conversation.id, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' });
    else {
      const destination = assignableUser(targetId);
      if (!destination) return res.status(400).json({ error: 'Selecione um atendente ativo válido.' });
      assignments.set(conversation.id, { assignedTo: destination.id, assignedName: destination.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
    }
    if (!saved(res)) return;
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/status', (req, res) => {
    const user = currentUser(req);
    const conversation = target(req);
    if (!conversation) return res.status(404).json(NOT_FOUND);
    const status = req.body?.status as ConversationStatus;
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Status inválido.' });
    const current = assignments.get(conversation.id);
    const decision = decideTransition(actorOf(user), current, status);
    if (!decision.ok) {
      if (decision.reason === 'invalid_transition') return res.status(409).json({ error: 'Essa mudança de status não é permitida a partir do status atual.' });
      return res.status(403).json({ error: 'Sua conta não pode fazer essa mudança neste atendimento.' });
    }
    if (decision.kind === 'claim') {
      assignments.set(conversation.id, { assignedTo: user.id, assignedName: user.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
    } else if (decision.kind === 'reopen' || decision.kind === 'return') {
      assignments.set(conversation.id, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' });
    } else {
      assignments.set(conversation.id, { assignedTo: current?.assignedTo ?? null, assignedName: current?.assignedName ?? null, assignedAt: current?.assignedAt ?? null, status });
    }
    if (!saved(res)) return;
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  return router;
}
