// F1.8 — contrato de domínio e de autorização do ADR-002 (vários atendentes).
//
// Este módulo é a tabela executável das seções 3 e 4 do ADR-002: catálogo de permissões,
// modelos, capacidades exclusivas do administrador geral, visibilidade das conversas, prévia
// da fila, transições de status e o escopo de cada rota HTTP e de cada evento Socket.IO.
//
// Ainda NÃO está ligado às rotas: o modo proprietário continua valendo. Os PRs seguintes do
// plano (contas → login → permissões aplicadas) passam a usar estas funções. As diferenças
// entre o contrato e o código atual estão em CURRENT_DIVERGENCES, cada uma com o PR do plano
// que a resolve. Funções puras, sem estado e sem E/S.
import { createHmac } from 'node:crypto';
import type { ConversationStatus } from '../crm/types.js';

// ---------------------------------------------------------------------------------------
// Catálogo (ADR-002, seção 3)

export const PERMISSIONS = [
  'queue.view',
  'queue.claim',
  'conversations.view_all',
  'conversations.reply_any',
  'conversations.assign',
  'conversations.reopen',
  'contacts.view_all',
  'contacts.edit',
  'reports.view',
  'alerts.view_all'
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Texto de cada caixa na tela de cadastro. */
export const PERMISSION_LABELS: Readonly<Record<Permission, string>> = Object.freeze({
  'queue.view': 'Ver a fila de espera',
  'queue.claim': 'Assumir conversas da fila',
  'conversations.view_all': 'Ver conversas de outros atendentes',
  'conversations.reply_any': 'Responder em conversas de outros',
  'conversations.assign': 'Distribuir e transferir conversas',
  'conversations.reopen': 'Reabrir conversas encerradas',
  'contacts.view_all': 'Ver todos os contatos',
  'contacts.edit': 'Editar contatos',
  'reports.view': 'Ver relatórios',
  'alerts.view_all': 'Ver alertas de todos'
});

/** Caixa que só pode ser marcada junto com outra. */
export const PERMISSION_REQUIRES: Readonly<Partial<Record<Permission, Permission>>> = Object.freeze({
  'queue.claim': 'queue.view',
  'conversations.reply_any': 'conversations.view_all'
});

/** Modelos pré-marcados. São só atalhos de cadastro: a conta guarda a lista de caixas. */
export const PERMISSION_TEMPLATES: Readonly<Record<'atendente' | 'supervisor', readonly Permission[]>> = Object.freeze({
  atendente: Object.freeze(['queue.view', 'queue.claim'] as Permission[]),
  supervisor: Object.freeze([...PERMISSIONS])
});

/** Capacidades que nenhuma caixa concede (ADR-002, seção 3). */
export const ADMIN_ONLY_CAPABILITIES = Object.freeze([
  'whatsapp.manage', // conectar, desconectar, QR
  'diagnostics.view', // health/details, storage/status, whatsapp/status
  'accounts.manage', // contas e permissões (só o proprietário: resposta 1b)
  'settings.manage', // horário de atendimento e limites dos alertas
  'audit.view'
] as const);

export type AdminOnlyCapability = (typeof ADMIN_ONLY_CAPABILITIES)[number];

export class InvalidPermissionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPermissionsError';
  }
}

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && PERMISSION_SET.has(value);
}

/**
 * Valida a lista de caixas vinda do cadastro e devolve uma lista sem repetição, na ordem do
 * catálogo. Recusa (sem corrigir em silêncio) código desconhecido, valor que não é texto,
 * capacidade exclusiva do administrador e caixa sem a sua dependência.
 */
export function normalizePermissions(input: unknown): Permission[] {
  if (!Array.isArray(input)) throw new InvalidPermissionsError('As permissões precisam ser uma lista.');
  const chosen = new Set<Permission>();
  for (const value of input) {
    if (!isPermission(value)) throw new InvalidPermissionsError('Permissão desconhecida.');
    chosen.add(value);
  }
  for (const [permission, required] of Object.entries(PERMISSION_REQUIRES) as [Permission, Permission][]) {
    if (chosen.has(permission) && !chosen.has(required)) {
      throw new InvalidPermissionsError(`"${PERMISSION_LABELS[permission]}" exige "${PERMISSION_LABELS[required]}".`);
    }
  }
  return PERMISSIONS.filter(permission => chosen.has(permission));
}

// ---------------------------------------------------------------------------------------
// Atores

/** O administrador geral (o proprietário, configurado pelo ambiente). Só existe um. */
export type AdminActor = { kind: 'admin'; id: string };
/**
 * Usuário cadastrado pelo administrador, com as caixas marcadas. Conta desativada
 * (active: false) não tem acesso a nada, nem às conversas que ainda estão com ela.
 */
export type UserActor = { kind: 'user'; id: string; active: boolean; permissions: ReadonlySet<Permission> };
export type Actor = AdminActor | UserActor;

export function userActor(id: string, permissions: readonly Permission[], active = true): UserActor {
  return { kind: 'user', id, active, permissions: new Set(normalizePermissions([...permissions])) };
}

function isActiveUser(actor: Actor): actor is UserActor {
  return actor.kind === 'user' && actor.active === true;
}

export function has(actor: Actor, permission: Permission): boolean {
  return actor.kind === 'admin' || (isActiveUser(actor) && actor.permissions.has(permission));
}

export function canUseAdminCapability(actor: Actor, _capability: AdminOnlyCapability): boolean {
  return actor.kind === 'admin';
}

// ---------------------------------------------------------------------------------------
// Conversas: visibilidade e ações (ADR-002, seções 3 e 4)

export type AssignmentView = { assignedTo?: string | null; status?: ConversationStatus | null };

/**
 * full: histórico, contato e anexos. preview: só metadados mínimos da fila (sem texto).
 * none: a conversa não existe para este ator (a API responde 404).
 */
export type ConversationAccess = 'full' | 'preview' | 'none';

/** Na fila: sem responsável e com status queue (sem registro de atendimento também é fila). */
function isUnassigned(assignment: AssignmentView | undefined): boolean {
  return !assignment?.assignedTo && (assignment?.status ?? 'queue') === 'queue';
}

function isOwn(actor: Actor, assignment: AssignmentView | undefined): boolean {
  if (actor.kind === 'user' && actor.active !== true) return false;
  return !!assignment?.assignedTo && assignment.assignedTo === actor.id;
}

export function conversationAccess(actor: Actor, assignment: AssignmentView | undefined): ConversationAccess {
  if (actor.kind === 'admin') return 'full';
  if (isOwn(actor, assignment)) return 'full';
  if (has(actor, 'conversations.view_all')) return 'full';
  if (isUnassigned(assignment) && has(actor, 'queue.view')) return 'preview';
  return 'none';
}

/** Enviar mensagem ou anexo. */
export function canReply(actor: Actor, assignment: AssignmentView | undefined): boolean {
  if (actor.kind === 'admin') return true;
  if (isOwn(actor, assignment)) return true;
  return has(actor, 'conversations.reply_any') && has(actor, 'conversations.view_all');
}

/** Assumir da fila: a conversa precisa estar sem responsável. */
export function canClaim(actor: Actor, assignment: AssignmentView | undefined): boolean {
  if (!isUnassigned(assignment)) return false;
  return actor.kind === 'admin' || (has(actor, 'queue.view') && has(actor, 'queue.claim'));
}

/** Atribuir da fila ou transferir entre usuários ativos. */
export function canAssign(actor: Actor): boolean {
  return has(actor, 'conversations.assign');
}

/** Ver todos os contatos ou só os das conversas que ele vê por completo. */
export function canViewAllContacts(actor: Actor): boolean {
  return has(actor, 'contacts.view_all');
}

/** Editar um contato que ele já vê. */
export function canEditContact(actor: Actor): boolean {
  return has(actor, 'contacts.edit');
}

export function canViewReports(actor: Actor): boolean {
  return has(actor, 'reports.view');
}

/** Alertas: cada usuário vê os das conversas dele; todos os alertas exigem a caixa. */
export function canSeeAlert(actor: Actor, assignment: AssignmentView | undefined): boolean {
  return has(actor, 'alerts.view_all') || isOwn(actor, assignment);
}

// ---------------------------------------------------------------------------------------
// Transições de status (ADR-002, seção 4)

export const STATUSES: readonly ConversationStatus[] = Object.freeze(['queue', 'in_progress', 'waiting', 'closed'] as ConversationStatus[]);

/**
 * Transições válidas. 'claim' e 'return' indicam a ação que a produz: assumir (queue →
 * in_progress) e devolver para a fila (qualquer estado → queue). Reabrir é closed → queue.
 */
export type TransitionKind = 'claim' | 'status' | 'close' | 'reopen' | 'return';

export function transitionKind(from: ConversationStatus, to: ConversationStatus): TransitionKind | null {
  if (from === to) return null;
  if (from === 'queue' && to === 'in_progress') return 'claim';
  if ((from === 'in_progress' && to === 'waiting') || (from === 'waiting' && to === 'in_progress')) return 'status';
  if ((from === 'in_progress' || from === 'waiting') && to === 'closed') return 'close';
  if (from === 'closed' && to === 'queue') return 'reopen';
  if (to === 'queue') return 'return';
  return null;
}

export type TransitionDecision = { ok: true; kind: TransitionKind } | { ok: false; reason: 'invalid_transition' | 'not_allowed' };

/**
 * Decide uma mudança de status. invalid_transition vira 409; not_allowed vira 404 quando o
 * ator não vê a conversa e 403 quando vê mas não pode agir (definido no PR de permissões).
 */
export function decideTransition(actor: Actor, assignment: AssignmentView | undefined, to: ConversationStatus): TransitionDecision {
  const from: ConversationStatus = assignment?.status ?? 'queue';
  const kind = transitionKind(from, to);
  if (!kind) return { ok: false, reason: 'invalid_transition' };
  if (actor.kind === 'admin') return { ok: true, kind };
  switch (kind) {
    case 'claim':
      return canClaim(actor, assignment) ? { ok: true, kind } : { ok: false, reason: 'not_allowed' };
    case 'reopen':
      return has(actor, 'conversations.reopen') ? { ok: true, kind } : { ok: false, reason: 'not_allowed' };
    case 'status':
    case 'close':
    case 'return':
      // Base de todo usuário: mudar o status das próprias conversas e devolvê-las à fila.
      // Quem distribui (conversations.assign) também pode devolver ou encerrar as de outros.
      if (isOwn(actor, assignment)) return { ok: true, kind };
      if (kind !== 'status' && has(actor, 'conversations.assign')) return { ok: true, kind };
      return { ok: false, reason: 'not_allowed' };
  }
}

// ---------------------------------------------------------------------------------------
// Prévia da fila (queue.view sem conversations.view_all)

export type QueuePreviewSource = {
  name?: string | null;
  phone?: string | null;
  time?: string | null;
  messages?: ReadonlyArray<{ fromMe?: boolean; attachment?: { kind?: string } | null }>;
};

export type QueuePreview = {
  id: string;
  displayName: string;
  time: string;
  lastMessageType: 'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'none';
  status: 'queue';
};

/** +55 85 9••••-••01: mantém DDI, DDD, o primeiro dígito e os dois últimos. */
export function maskPhone(phone: string | null | undefined): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length < 8) return '••••';
  const last2 = digits.slice(-2);
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const ddd = digits.slice(2, 4);
    const first = digits.slice(4, 5);
    return `+55 ${ddd} ${first}••••-••${last2}`;
  }
  return `+${digits.slice(0, 2)} ••••-••${last2}`;
}

function looksLikePhone(name: string, phone: string | null | undefined): boolean {
  const digits = name.replace(/\D/g, '');
  const phoneDigits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 8 && (digits === phoneDigits || name.replace(/[\s()+\-]/g, '') === digits);
}

/**
 * Id opaco da prévia. O id da conversa é o JID, que contém o telefone completo; por isso a
 * prévia nunca usa esse id. O servidor gera a chave (≥ 32 bytes) a cada partida e a usa para
 * achar a conversa quando o usuário assume pela prévia.
 */
export function queuePreviewId(conversationId: string, key: Buffer): string {
  if (!Buffer.isBuffer(key) || key.length < 32) throw new Error('Chave da prévia da fila precisa ter ao menos 32 bytes.');
  return 'q_' + createHmac('sha256', key).update(conversationId).digest('base64url').slice(0, 32);
}

/**
 * Monta a prévia sem o texto das mensagens, sem o telefone completo (nem no id), sem contato
 * e sem anexo. Lista fechada de campos: nada fora de QueuePreview sai daqui.
 */
export function queuePreview(conversation: QueuePreviewSource, previewId: string): QueuePreview {
  const name = String(conversation.name ?? '').trim();
  const displayName = name && !looksLikePhone(name, conversation.phone) ? name : maskPhone(conversation.phone);
  const last = conversation.messages?.length ? conversation.messages[conversation.messages.length - 1] : undefined;
  const kind = last?.attachment?.kind;
  const lastMessageType: QueuePreview['lastMessageType'] = !last
    ? 'none'
    : kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'document' || kind === 'sticker'
      ? kind
      : 'text';
  return { id: previewId, displayName, time: String(conversation.time ?? ''), lastMessageType, status: 'queue' };
}

// ---------------------------------------------------------------------------------------
// Escopo de cada rota e evento (ADR-002, seções 3 e 4; inventário em docs/f18)

/**
 * public: sem sessão. session: qualquer sessão válida, sem dado de conversa.
 * admin: só o administrador geral. scoped: sessão + regra por recurso (fora do escopo = 404).
 * disabled: desligada (410) até o PR de contas.
 */
export type RouteScope =
  | { access: 'public' }
  | { access: 'session' }
  | { access: 'admin'; capability: AdminOnlyCapability }
  | { access: 'scoped'; rule: string }
  | { access: 'disabled' };

export const ROUTE_CONTRACT: Readonly<Record<string, RouteScope>> = Object.freeze({
  'GET /api/auth/options': { access: 'public' },
  'POST /api/auth/login': { access: 'public' },
  'POST /api/auth/logout': { access: 'public' },
  'POST /api/auth/change-password': { access: 'session' },
  'GET /api/auth/me': { access: 'session' },
  'GET /api/users': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/users': { access: 'disabled' },
  'GET /api/health': { access: 'public' },
  'GET /api/health/ready': { access: 'public' },
  'GET /api/health/details': { access: 'admin', capability: 'diagnostics.view' },
  'GET /api/storage/status': { access: 'admin', capability: 'diagnostics.view' },
  'GET /api/whatsapp/status': { access: 'admin', capability: 'diagnostics.view' },
  'POST /api/whatsapp/connect': { access: 'admin', capability: 'whatsapp.manage' },
  'POST /api/whatsapp/disconnect': { access: 'admin', capability: 'whatsapp.manage' },
  'GET /api/conversations': { access: 'scoped', rule: 'conversationAccess: full inteira; preview só com queuePreview; none fica de fora' },
  'POST /api/conversations/:id/claim': { access: 'scoped', rule: 'canClaim; atômico (409 ao segundo)' },
  'POST /api/conversations/:id/assign': { access: 'scoped', rule: 'canAssign; destino = usuário ativo ou fila' },
  'POST /api/conversations/:id/status': { access: 'scoped', rule: 'decideTransition (409 transição inválida)' },
  'GET /api/media/:id': { access: 'scoped', rule: 'conversationAccess full da conversa do anexo, senão 404' },
  'GET /api/contacts': { access: 'scoped', rule: 'canViewAllContacts, senão só contatos de conversas com acesso full' },
  'POST /api/contacts/start': { access: 'scoped', rule: 'conversa nova entra na fila; conversa existente segue conversationAccess' },
  'PUT /api/contacts/:id': { access: 'scoped', rule: 'canEditContact e contato visível, senão 404' },
  'POST /api/messages/send': { access: 'scoped', rule: 'canReply; sentBy registrado' },
  'POST /api/messages/send-media': { access: 'scoped', rule: 'canReply; sentBy registrado' },
  'GET /api/admin/users': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/users': { access: 'admin', capability: 'accounts.manage' },
  'PUT /api/admin/users/:id/name': { access: 'admin', capability: 'accounts.manage' },
  'PUT /api/admin/users/:id/permissions': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/users/:id/deactivate': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/users/:id/reactivate': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/users/:id/reset-password': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/users/:id/revoke-sessions': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/users/:id/unlock': { access: 'admin', capability: 'accounts.manage' }
});

/** all: todo socket autenticado. admin: só o administrador. conversation: quem tem acesso full. */
export type EventScope = { audience: 'all' | 'admin' | 'conversation' | 'per_user'; note: string };

export const SOCKET_EVENT_CONTRACT: Readonly<Record<string, EventScope>> = Object.freeze({
  'whatsapp:status': { audience: 'all', note: '{connected, connecting}, sem dado de conversa' },
  'whatsapp:connected': { audience: 'all', note: 'sem dados' },
  'whatsapp:disconnected': { audience: 'all', note: 'motivo em texto' },
  'whatsapp:error': { audience: 'all', note: 'texto fixo (D5)' },
  'whatsapp:qr': { audience: 'admin', note: 'QR de pareamento' },
  'whatsapp:history': { audience: 'per_user', note: 'conversas full + prévias da fila, calculadas por usuário' },
  'whatsapp:message': { audience: 'conversation', note: 'mensagem' },
  'whatsapp:message-updated': { audience: 'conversation', note: 'atualização de mensagem' },
  'whatsapp:contact-updated': { audience: 'conversation', note: 'dados do contato' },
  'whatsapp:message-status': { audience: 'conversation', note: 'status de entrega' }
});

/** Deve um socket deste ator receber um evento de conversa? */
export function shouldDeliverConversationEvent(actor: Actor, assignment: AssignmentView | undefined): boolean {
  return conversationAccess(actor, assignment) === 'full';
}

// ---------------------------------------------------------------------------------------
// Onde o código atual diverge do contrato (resolvidas nos PRs do plano do ADR-002)

export type Divergence = { id: string; where: string; today: string; contract: string; fixedInPlanStep: 2 | 3 | 4 | 5 | 6 | 7 };

export const CURRENT_DIVERGENCES: readonly Divergence[] = Object.freeze([
  {
    id: 'C1',
    where: 'POST /api/conversations/:id/status',
    today: 'aceita qualquer status válido a partir de qualquer estado (ex.: closed → in_progress)',
    contract: 'decideTransition: transição fora da tabela recebe 409',
    fixedInPlanStep: 4
  },
  {
    id: 'C2',
    where: 'visibleConversations / canViewConversation (server.ts)',
    today: 'papel agent vê por completo toda conversa sem responsável',
    contract: 'conversationAccess: sem view_all, a fila aparece só como queuePreview (sem texto) e só com queue.view',
    fixedInPlanStep: 4
  },
  {
    id: 'C3',
    where: 'POST /api/conversations/:id/claim',
    today: 'não-agent assume conversa que já tem responsável',
    contract: 'canClaim exige conversa sem responsável; mudar de responsável é transferência (canAssign)',
    fixedInPlanStep: 4
  },
  {
    id: 'C4',
    where: 'GET /api/users',
    today: 'qualquer sessão recebe [] (cadastro desligado)',
    contract: 'só o administrador geral (accounts.manage)',
    fixedInPlanStep: 2
  },
  {
    id: 'C5',
    where: 'papéis admin/supervisor/agent (src/auth.ts, src/domain/authorization.ts)',
    today: 'PR 3: contas de usuário fazem login (kind user + caixas), mas as rotas ainda decidem pelo papel; por isso a sessão de usuário fica bloqueada (403) até o PR 4',
    contract: 'administrador geral único + usuários com caixas (Actor)',
    fixedInPlanStep: 4
  },
  {
    id: 'C6',
    where: 'emitConversationEvent / whatsapp:history (server.ts)',
    today: 'entrega por canViewConversation (regra de papéis)',
    contract: 'shouldDeliverConversationEvent e histórico por usuário com prévias',
    fixedInPlanStep: 4
  }
]);
