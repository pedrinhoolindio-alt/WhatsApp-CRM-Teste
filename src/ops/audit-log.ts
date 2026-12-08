// F1.8 (ADR-002, seção 7): registro de auditoria em data/audit/audit-AAAA-MM.log.
//
// Uma linha JSON por evento. Operações da lista de falha fechada gravam duas linhas com o
// mesmo requestId: `intent` (antes da ação, com fsync) e `outcome` (depois). Se a intenção
// não puder ser gravada, a ação NÃO acontece (AuditUnavailableError → 503). Recusas geram
// uma única linha `outcome` com result `denied`.
//
// Nunca entram senha, segredo TOTP, token, cookie, QR, texto de mensagem ou anexo: os
// detalhes passam por uma lista fechada de campos.
//
// Nesta etapa (PR 2b) só a gestão de contas usa o registro. A consulta paginada e a
// reconciliação de intenções pendentes na partida vêm no PR de auditoria (PR 5).
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type AuditActor = { id: string; kind: 'admin' | 'user' };
export type AuditTarget = { type: 'account' | 'conversation' | 'whatsapp' | 'session'; id: string };
export type AuditResult = 'pending' | 'ok' | 'denied' | 'error' | 'unknown';

/** Ações conhecidas. Ação fora da lista é erro de programação. */
export const AUDIT_ACTIONS = [
  'accounts.access',
  'accounts.reauth',
  'accounts.create',
  'accounts.rename',
  'accounts.permissions',
  'accounts.deactivate',
  'accounts.reactivate',
  'accounts.reset_password',
  'accounts.revoke_sessions',
  'accounts.unlock',
  'auth.login',
  'auth.logout',
  'auth.password_change'
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Campos de detalhe permitidos. Qualquer outro é descartado antes de gravar. */
const DETAIL_KEYS = new Set(['permissionsBefore', 'permissionsAfter', 'active', 'code', 'credentialVersion']);

export type AuditEvent = {
  id: string;
  at: string;
  actor: AuditActor;
  action: AuditAction;
  target: AuditTarget;
  phase: 'intent' | 'outcome';
  result: AuditResult;
  requestId: string;
  details?: Record<string, unknown>;
};

export class AuditUnavailableError extends Error {
  constructor() {
    super('Não foi possível registrar a auditoria. Nada foi alterado; tente de novo em instantes.');
    this.name = 'AuditUnavailableError';
  }
}

function cleanDetails(details: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!details) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (!DETAIL_KEYS.has(key)) continue;
    if (Array.isArray(value)) out[key] = value.filter(v => typeof v === 'string').map(v => String(v).slice(0, 64));
    else if (typeof value === 'boolean' || typeof value === 'number') out[key] = value;
    else if (typeof value === 'string') out[key] = value.slice(0, 64);
  }
  return Object.keys(out).length ? out : undefined;
}

export type AuditLogOptions = { now?: () => Date };

export class AuditLog {
  private readonly now: () => Date;
  /** Último problema de gravação (para o health/details); null quando a última gravou. */
  lastError: { at: string; phase: 'intent' | 'outcome' } | null = null;

  constructor(readonly dir: string, options: AuditLogOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  fileFor(date: Date): string {
    const month = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    return path.join(this.dir, `audit-${month}.log`);
  }

  private ensureDir() {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.dir, 0o700);
  }

  private appendLine(event: AuditEvent) {
    this.ensureDir();
    const line = JSON.stringify(event) + '\n';
    const write = (file: string) => {
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        fs.fchmodSync(fd, 0o600);
        fs.writeSync(fd, line);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    };
    const date = new Date(event.at);
    try {
      write(this.fileFor(date));
    } catch (error) {
      // Rotação: se o arquivo do mês novo não puder ser criado, continua no do mês anterior.
      const previous = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
      const fallback = this.fileFor(previous);
      if (fallback !== this.fileFor(date) && fs.existsSync(fallback)) write(fallback);
      else throw error;
    }
  }

  private event(phase: 'intent' | 'outcome', input: { actor: AuditActor; action: AuditAction; target: AuditTarget; result: AuditResult; requestId: string; details?: Record<string, unknown> }): AuditEvent {
    if (!(AUDIT_ACTIONS as readonly string[]).includes(input.action)) throw new Error('Ação de auditoria desconhecida.');
    const details = cleanDetails(input.details);
    return {
      id: randomUUID(),
      at: this.now().toISOString(),
      actor: { id: String(input.actor.id), kind: input.actor.kind },
      action: input.action,
      target: { type: input.target.type, id: String(input.target.id).slice(0, 128) },
      phase,
      result: input.result,
      requestId: input.requestId,
      ...(details ? { details } : {})
    };
  }

  /** Grava a intenção com fsync ANTES da ação. Se falhar, lança AuditUnavailableError. */
  intent(input: { actor: AuditActor; action: AuditAction; target: AuditTarget; details?: Record<string, unknown> }): string {
    const requestId = randomUUID();
    try {
      this.appendLine(this.event('intent', { ...input, result: 'pending', requestId }));
      this.lastError = null;
    } catch {
      this.lastError = { at: this.now().toISOString(), phase: 'intent' };
      console.error('[CRM][auditoria] Não foi possível gravar a intenção; a ação foi recusada.');
      throw new AuditUnavailableError();
    }
    return requestId;
  }

  /**
   * Grava o resultado. A ação já aconteceu (ou falhou), então uma falha aqui não desfaz nada:
   * fica a intenção sem resultado, lida como incerta (ADR-002, seção 7).
   */
  outcome(requestId: string, input: { actor: AuditActor; action: AuditAction; target: AuditTarget; result: Exclude<AuditResult, 'pending'>; details?: Record<string, unknown> }): void {
    try {
      this.appendLine(this.event('outcome', { ...input, requestId }));
    } catch {
      this.lastError = { at: this.now().toISOString(), phase: 'outcome' };
      console.error('[CRM][auditoria] Não foi possível gravar o resultado de uma ação já registrada.');
    }
  }

  /** Recusa: uma única linha `outcome` com `denied`. Nunca impede a resposta. */
  denied(input: { actor: AuditActor; action: AuditAction; target: AuditTarget; details?: Record<string, unknown> }): void {
    this.outcome(randomUUID(), { ...input, result: 'denied' });
  }
}
