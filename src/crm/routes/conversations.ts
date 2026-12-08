// Rotas de conversas (lista, assumir, transferir, status). Extraídas do server.ts na F1.4
// sem mudar comportamento; o estado continua no server.ts e chega por injeção.
import express from 'express';
import { currentUser, activeUserById, type CrmUser } from '../../auth.js';
import type { AssignmentRecord, StoredConversation } from '../types.js';

export type ConversationRoutesDeps = {
  conversations: Map<string, StoredConversation>;
  assignments: Map<string, AssignmentRecord>;
  saveAssignments: () => void;
  emitConversationHistory: () => void;
  withAssignment: (conversation: StoredConversation) => StoredConversation;
  visibleConversations: (user: CrmUser) => StoredConversation[];
};

export function conversationRoutes({ conversations, assignments, saveAssignments, emitConversationHistory, withAssignment, visibleConversations }: ConversationRoutesDeps) {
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

  router.get('/api/conversations', (req, res) => {
    res.json(visibleConversations(currentUser(req)));
  });

  router.post('/api/conversations/:id/claim', (req, res) => {
    const actor = currentUser(req);
    const conversation = conversations.get(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    const current = assignments.get(conversation.id);
    if (current?.assignedTo && current.assignedTo !== actor.id && actor.role === 'agent') return res.status(409).json({ error: 'Este atendimento já está com outro atendente.' });
    assignments.set(conversation.id, { assignedTo: actor.id, assignedName: actor.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
    if (!saved(res)) return;
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/assign', async (req, res) => {
    const actor = currentUser(req);
    if (actor.role === 'agent') return res.status(403).json({ error: 'Somente supervisores e administradores podem transferir atendimentos.' });
    const conversation = conversations.get(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    const targetId = typeof req.body?.userId === 'string' ? req.body.userId : '';
    if (!targetId) assignments.set(conversation.id, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' });
    else {
      const target = await activeUserById(targetId);
      if (!target || target.role !== 'agent') return res.status(400).json({ error: 'Selecione um atendente ativo válido.' });
      assignments.set(conversation.id, { assignedTo: target.id, assignedName: target.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
    }
    if (!saved(res)) return;
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  router.post('/api/conversations/:id/status', (req, res) => {
    const actor = currentUser(req);
    const conversation = conversations.get(req.params.id);
    if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
    const current = assignments.get(conversation.id);
    if (actor.role === 'agent' && current?.assignedTo !== actor.id) return res.status(403).json({ error: 'Este atendimento não está atribuído a você.' });
    const status = req.body?.status;
    if (!['in_progress', 'waiting', 'closed', 'queue'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
    assignments.set(conversation.id, { assignedTo: current?.assignedTo ?? null, assignedName: current?.assignedName ?? null, assignedAt: current?.assignedAt ?? null, status });
    if (!saved(res)) return;
    emitConversationHistory();
    return res.json({ ok: true, conversation: withAssignment(conversation) });
  });

  return router;
}
