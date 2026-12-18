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
// Usam o registro: gestão de contas (PR 2b), login/saída/troca de senha (PR 3) e, desde o
// PR 5, assumir/transferir/status, envio de mensagem e anexo, conectar/desconectar o
// WhatsApp e recusas de escopo. Na partida, intenções sem resultado viram `unknown`
// (reconcilePending).
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type AuditActor = { id: string; kind: 'admin' | 'user' };
export type AuditTarget = { type: 'account' | 'company' | 'conversation' | 'whatsapp' | 'session' | 'media' | 'contact' | 'settings' | 'deal' | 'activity' | 'report'; id: string };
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
  'accounts.company_admin',
  // Multiempresa (etapa 2): só o administrador geral cria, renomeia, suspende e reativa.
  'companies.create',
  'companies.rename',
  'companies.deactivate',
  'companies.reactivate',
  'companies.brand',
  'auth.login',
  'auth.logout',
  'auth.password_change',
  // PR 5: atendimento, envio, WhatsApp e recusas de escopo.
  'conversations.claim',
  'conversations.assign',
  'conversations.status',
  'conversations.observations.update',
  'messages.send',
  'messages.send_media',
  'whatsapp.connect',
  'whatsapp.disconnect',
  // Vários números: cadastrar, renomear, ligar, desligar e remover (Configurações > WhatsApp).
  'whatsapp.line_add',
  'whatsapp.line_update',
  'whatsapp.line_on',
  'whatsapp.line_off',
  'whatsapp.line_remove',
  'access.denied',
  // Consulta da auditoria por quem não é o administrador geral (só recusa).
  'audit.view',
  // PR 6c: registro da migração assistida do Kanban antigo (só o administrador geral).
  'kanban.migrate',
  // PR 7a: horário de atendimento e limites dos alertas (só o administrador geral).
  'settings.update',
  // Funil comercial (PR 2 do novo layout): negócios/leads.
  'deals.create',
  'deals.update',
  'deals.stage',
  'deals.sale',
  // Notas e atividades do Cliente (PR 5 do novo layout, issue #128).
  'activities.create',
  'activities.update',
  'activities.delete',
  'activities.cadence',
  // BI da Visão 360: análise do relatório por IA e PDF baixado (sem números nem nomes).
  'reports.ai_analysis',
  'reports.export_pdf'
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Campos de detalhe permitidos. Qualquer outro é descartado antes de gravar. */
const DETAIL_KEYS = new Set(['permissionsBefore', 'permissionsAfter', 'active', 'code', 'credentialVersion', 'messageId', 'statusBefore', 'statusAfter', 'assignedBefore', 'assignedAfter', 'kind', 'route', 'cardsSame', 'cardsSuggestion', 'cardsUnmatched', 'characters', 'changed', 'stageBefore', 'stageAfter', 'ownerBefore', 'ownerAfter', 'done', 'period', 'kpis', 'dimension', 'sample', 'provider', 'companyId', 'companyAdmin']);

export type AuditEvent = {
  id: string;
  at: string;
  actor: AuditActor;
  action: AuditAction;
  target: AuditTarget;
  phase: 'intent' | 'outcome';
  result: AuditResult;
  requestId: string;
  /** Conversa envolvida, quando houver (ADR-002, seção 7). */
  conversationId?: string;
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
        // Queda no meio de uma gravação deixa a última linha sem quebra: começa numa linha nova,
        // para o evento não grudar na linha incompleta (e ficar ilegível com ela).
        const size = fs.fstatSync(fd).size;
        let prefix = '';
        if (size > 0) {
          const last = Buffer.alloc(1);
          const rfd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
          try { fs.readSync(rfd, last, 0, 1, size - 1); } finally { fs.closeSync(rfd); }
          if (last[0] !== 0x0a) prefix = '\n';
        }
        fs.writeSync(fd, prefix + line);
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

  private event(phase: 'intent' | 'outcome', input: { actor: AuditActor; action: AuditAction; target: AuditTarget; result: AuditResult; requestId: string; conversationId?: string; details?: Record<string, unknown> }): AuditEvent {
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
      ...(input.conversationId ? { conversationId: String(input.conversationId).slice(0, 128) } : {}),
      ...(details ? { details } : {})
    };
  }

  /** Grava a intenção com fsync ANTES da ação. Se falhar, lança AuditUnavailableError. */
  intent(input: { actor: AuditActor; action: AuditAction; target: AuditTarget; conversationId?: string; details?: Record<string, unknown> }): string {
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
  outcome(requestId: string, input: { actor: AuditActor; action: AuditAction; target: AuditTarget; result: Exclude<AuditResult, 'pending'>; conversationId?: string; details?: Record<string, unknown> }): void {
    try {
      this.appendLine(this.event('outcome', { ...input, requestId }));
    } catch {
      this.lastError = { at: this.now().toISOString(), phase: 'outcome' };
      console.error('[CRM][auditoria] Não foi possível gravar o resultado de uma ação já registrada.');
    }
  }

  /** Recusa: uma única linha `outcome` com `denied`. Nunca impede a resposta. */
  denied(input: { actor: AuditActor; action: AuditAction; target: AuditTarget; conversationId?: string; details?: Record<string, unknown> }): void {
    this.outcome(randomUUID(), { ...input, result: 'denied' });
  }

  /** Arquivos de auditoria existentes, do mais antigo para o mais novo. */
  files(): string[] {
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.filter(name => /^audit-\d{4}-\d{2}\.log$/.test(name)).sort().map(name => path.join(this.dir, name));
  }

  /** Lê os eventos de um arquivo; linhas ilegíveis são contadas e puladas. */
  static readFile(file: string): { events: AuditEvent[]; unreadable: number } {
    const events: AuditEvent[] = [];
    let unreadable = 0;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return { events, unreadable: 1 }; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (event && typeof event.requestId === 'string' && (event.phase === 'intent' || event.phase === 'outcome')) events.push(event);
        else unreadable++;
      } catch { unreadable++; }
    }
    return { events, unreadable };
  }

  /**
   * Na partida (ADR-002, seção 7): toda intenção sem resultado vira um resultado `unknown`,
   * nunca sucesso. Olha os arquivos dos dois meses-calendário (UTC): o atual e o anterior,
   * calculados pela data, e não "os dois arquivos mais recentes" (pode haver mês sem arquivo).
   * Devolve quantas foram fechadas. Falha de gravação aqui não derruba o servidor.
   */
  reconcilePending(now: Date = new Date()): { closed: number; unreadable: number } {
    const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const recent = [this.fileFor(previousMonth), this.fileFor(now)].filter(file => fs.existsSync(file));
    const intents = new Map<string, AuditEvent>();
    const finished = new Set<string>();
    let unreadable = 0;
    for (const file of recent) {
      const read = AuditLog.readFile(file);
      unreadable += read.unreadable;
      for (const event of read.events) {
        if (event.phase === 'intent') intents.set(event.requestId, event);
        else finished.add(event.requestId);
      }
    }
    let closed = 0;
    for (const [requestId, intent] of intents) {
      if (finished.has(requestId)) continue;
      if (!(AUDIT_ACTIONS as readonly string[]).includes(intent.action)) continue;
      this.outcome(requestId, {
        actor: intent.actor, action: intent.action, target: intent.target, result: 'unknown',
        ...(intent.conversationId ? { conversationId: intent.conversationId } : {}),
        details: { code: 'no_outcome_before_restart' }
      });
      closed++;
    }
    this.lastReconcile = { closed, unreadable, at: this.now().toISOString() };
    return { closed, unreadable };
  }

  /** Resultado da reconciliação da última partida (para o health/details). */
  lastReconcile: { closed: number; unreadable: number; at: string } | null = null;

  /** Estado para o health/details: gravando, último erro e a reconciliação da partida. */
  status(): { state: 'ok' | 'degraded'; lastError: { at: string; phase: 'intent' | 'outcome' } | null; months: string[]; reconcile: { closed: number; unreadable: number; at: string } | null } {
    return { state: this.lastError ? 'degraded' : 'ok', lastError: this.lastError, months: this.months(), reconcile: this.lastReconcile };
  }

  /** Meses com arquivo de auditoria (AAAA-MM), do mais novo para o mais antigo. */
  months(): string[] {
    return this.files().map(file => path.basename(file).slice(6, 13)).reverse();
  }

  /**
   * Consulta de um mês (ADR-002, seção 7; só o administrador geral): eventos do mais novo para o
   * mais antigo, filtrados e paginados. Linhas ilegíveis são contadas, nunca devolvidas.
   */
  query(input: { month: string; action?: string; result?: string; actorId?: string; conversationId?: string; page?: number; pageSize?: number }) {
    const pageSize = Math.min(200, Math.max(1, Math.floor(input.pageSize ?? 50)));
    const page = Math.max(1, Math.floor(input.page ?? 1));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) throw new RangeError('Mês inválido. Use AAAA-MM.');
    const file = path.join(this.dir, `audit-${input.month}.log`);
    const read = fs.existsSync(file) ? AuditLog.readFile(file) : { events: [], unreadable: 0 };
    const matches = read.events.filter(event =>
      (!input.action || event.action === input.action)
      && (!input.result || event.result === input.result)
      && (!input.actorId || event.actor?.id === input.actorId)
      && (!input.conversationId || event.conversationId === input.conversationId)
    ).reverse();
    return {
      month: input.month,
      page,
      pageSize,
      total: matches.length,
      pages: Math.max(1, Math.ceil(matches.length / pageSize)),
      unreadable: read.unreadable,
      events: matches.slice((page - 1) * pageSize, page * pageSize)
    };
  }
}
