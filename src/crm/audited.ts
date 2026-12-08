// F1.8 (ADR-002, seção 7, PR 5): auditoria das operações de atendimento nas rotas.
//
// begin() grava a intenção (fsync) ANTES da ação. Se não conseguir, responde 503 e devolve
// null: a ação não acontece (falha fechada). O objeto devolvido grava o resultado depois.
// denied() registra recusas de escopo (uma linha `denied`), sem impedir a resposta.
import type express from 'express';
import type { CrmUser } from '../auth.js';
import { AuditUnavailableError, type AuditAction, type AuditActor, type AuditLog, type AuditTarget } from '../ops/audit-log.js';
import { actorOf } from './access.js';

export function auditActorOf(user: CrmUser): AuditActor {
  return { id: user.id, kind: actorOf(user).kind === 'admin' ? 'admin' : 'user' };
}

export type AuditedStep = {
  ok(details?: Record<string, unknown>): void;
  error(code: string, details?: Record<string, unknown>): void;
};

export function beginAudit(audit: AuditLog | undefined, res: express.Response, user: CrmUser,
  input: { action: AuditAction; target: AuditTarget; conversationId?: string; details?: Record<string, unknown> }): AuditedStep | null {
  if (!audit) return { ok() {}, error() {} };
  const actor = auditActorOf(user);
  let requestId: string;
  try {
    requestId = audit.intent({ actor, ...input });
  } catch (error) {
    if (error instanceof AuditUnavailableError) {
      res.status(503).json({ error: error.message });
      return null;
    }
    throw error;
  }
  const base = { actor, action: input.action, target: input.target, ...(input.conversationId ? { conversationId: input.conversationId } : {}) };
  return {
    ok(details) { audit.outcome(requestId, { ...base, result: 'ok', ...(details ? { details } : {}) }); },
    error(code, details) { audit.outcome(requestId, { ...base, result: 'error', details: { ...details, code } }); }
  };
}

/** Recusa de escopo: conversa, anexo ou contato que existe mas está fora do alcance. */
export function auditDenied(audit: AuditLog | undefined, user: CrmUser, route: string, target: AuditTarget, conversationId?: string) {
  if (!audit) return;
  audit.denied({ actor: auditActorOf(user), action: 'access.denied', target, ...(conversationId ? { conversationId } : {}), details: { route } });
}
