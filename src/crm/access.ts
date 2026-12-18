// F1.8 (ADR-002, PR 4): liga o contrato de permissões (src/domain/access-contract.ts) às
// rotas e aos eventos. Converte o usuário da sessão em Actor e concentra as decisões que o
// server.ts injeta nas rotas: acesso a uma conversa, lista visível (conversas completas +
// prévias da fila), resposta e resolução do id da prévia.
import { randomBytes } from 'node:crypto';
import { companyScopeOf, type CrmUser } from '../auth.js';
import { companyOfId } from './company-scope.js';
import {
  conversationAccess, canReply, isPermission, queuePreview, queuePreviewId,
  type Actor, type AssignmentView, type ConversationAccess, type Permission, type QueuePreview
} from '../domain/access-contract.js';
import type { AssignmentRecord, StoredConversation } from './types.js';

/**
 * Administrador geral (o proprietário, ou o usuário da pré-visualização local) = admin.
 * Conta de usuário = caixas marcadas. Qualquer outra forma não tem acesso.
 */
export function actorOf(user: CrmUser | undefined | null): Actor {
  if (!user) return { kind: 'user', id: '', active: false, permissions: new Set() };
  // Administrador da empresa: admin, mas só dentro da própria empresa (o escopo vem de companyScopeOf).
  if (user.kind === 'user' && user.role === 'admin' && user.active === true) return { kind: 'admin', id: user.id };
  if (user.kind === 'user') {
    return { kind: 'user', id: user.id, active: user.active === true, permissions: new Set((user.permissions ?? []).filter(isPermission) as Permission[]) };
  }
  if (user.role === 'admin') return { kind: 'admin', id: user.id };
  return { kind: 'user', id: user.id, active: false, permissions: new Set() };
}

/** closed = vê a conversa, mas o atendimento foi finalizado: só envia depois de reabrir. */
export type ReplyAccess = 'ok' | 'forbidden' | 'none' | 'closed';
export type VisibleConversation = StoredConversation | QueuePreview;

export type ConversationAccessControl = ReturnType<typeof createConversationAccess>;

export function createConversationAccess(input: {
  conversations: Map<string, StoredConversation>;
  assignments: Map<string, AssignmentRecord>;
  withAssignment: (conversation: StoredConversation) => StoredConversation;
  /** Chave da prévia; nova a cada partida (o id da prévia não precisa sobreviver a reinício). */
  previewKey?: Buffer;
}) {
  const { conversations, assignments, withAssignment } = input;
  const key = input.previewKey ?? randomBytes(32);

  function assignmentOf(conversation: StoredConversation): AssignmentView | undefined {
    return assignments.get(conversation.id);
  }
  function access(user: CrmUser, conversation: StoredConversation): ConversationAccess {
    // Multiempresa: conversa de outra empresa não existe para quem está nesta (nem em prévia).
    if (companyOfId(conversation.id) !== companyScopeOf(user)) return 'none';
    return conversationAccess(actorOf(user), assignmentOf(conversation));
  }
  function previewIdOf(conversation: StoredConversation): string {
    return queuePreviewId(conversation.id, key);
  }

  return {
    access,
    /** Vê a conversa por completo (histórico, contato, anexos). */
    canView(user: CrmUser, conversation: StoredConversation): boolean {
      return access(user, conversation) === 'full';
    },
    /** ok: pode enviar. forbidden: vê, mas não pode responder (403). none: não vê (404). */
    replyAccess(user: CrmUser, conversation: StoredConversation): ReplyAccess {
      if (access(user, conversation) !== 'full') return 'none';
      if (assignmentOf(conversation)?.status === 'closed') return 'closed';
      return canReply(actorOf(user), assignmentOf(conversation)) ? 'ok' : 'forbidden';
    },
    /** Conversas completas e prévias da fila (sem texto, sem telefone), por usuário. */
    visible(user: CrmUser): VisibleConversation[] {
      const out: VisibleConversation[] = [];
      for (const conversation of conversations.values()) {
        const level = access(user, conversation);
        if (level === 'full') out.push(withAssignment(conversation));
        else if (level === 'preview') out.push(queuePreview(conversation, previewIdOf(conversation)));
      }
      return out;
    },
    /** Só as conversas completas (contatos visíveis, etc.). */
    full(user: CrmUser): StoredConversation[] {
      return [...conversations.values()].filter(conversation => access(user, conversation) === 'full');
    },
    /** Acha a conversa pelo id real ou pelo id opaco da prévia (q_...). */
    resolve(ref: string): StoredConversation | undefined {
      const direct = conversations.get(ref);
      if (direct) return direct;
      if (!ref.startsWith('q_')) return undefined;
      for (const conversation of conversations.values()) if (previewIdOf(conversation) === ref) return conversation;
      return undefined;
    },
    previewIdOf
  };
}
