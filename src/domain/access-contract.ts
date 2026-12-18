// F1.8 — contrato de domínio e de autorização do ADR-002 (vários atendentes).
//
// Este módulo é a tabela executável das seções 3 e 4 do ADR-002: catálogo de permissões,
// modelos, capacidades exclusivas do administrador geral, visibilidade das conversas, prévia
// da fila, transições de status e o escopo de cada rota HTTP e de cada evento Socket.IO.
//
// Ligado às rotas e aos eventos desde o PR 4 do plano (src/crm/access.ts). CURRENT_DIVERGENCES
// registrava as diferenças entre o contrato e o código; o PR 4 resolveu todas (lista vazia).
// Funções puras, sem estado e sem E/S.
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
  'alerts.view_all',
  // Funil comercial (negócios/leads), PR 2 do plano do novo layout.
  'deals.view_all',
  'deals.manage'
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
  'alerts.view_all': 'Ver alertas de todos',
  'deals.view_all': 'Ver negócios de outros atendentes',
  'deals.manage': 'Editar e distribuir negócios de outros'
});

/** Caixa que só pode ser marcada junto com outra. */
export const PERMISSION_REQUIRES: Readonly<Partial<Record<Permission, Permission>>> = Object.freeze({
  'queue.claim': 'queue.view',
  'conversations.reply_any': 'conversations.view_all',
  'deals.manage': 'deals.view_all'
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
  'audit.view',
  'kanban.migrate', // migração assistida do Kanban antigo do navegador (ADR-002, seção 8)
  // Relatórios, Visão 360, BI e análise de relatório por IA (decisão do Pedro, 14/12/2026:
  // "tudo relacionado a relatório será acessado apenas por admins"). Era a caixa reports.view.
  'reports.view'
] as const);

/**
 * Caixas que existiram e foram retiradas do catálogo. Uma conta gravada antes da retirada ainda
 * pode ter o código no arquivo: na leitura ele é descartado (não vale mais nada), em vez de
 * tornar o arquivo inteiro inválido. Pelo cadastro e pela API o código é recusado como qualquer
 * outro desconhecido.
 */
export const RETIRED_PERMISSIONS: readonly string[] = Object.freeze(['reports.view']);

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
  // Atendimento finalizado: ninguém envia (nem o administrador) sem reabrir antes.
  if (assignment?.status === 'closed') return false;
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

// ---------------------------------------------------------------------------------------
// Negócios do funil comercial (PR 2 do plano do novo layout)
//
// Toda conta ativa cria negócios e cuida dos que estão com ela. Ver os de outros pede
// deals.view_all; editar, mover de etapa ou trocar o responsável dos de outros pede
// deals.manage. Fora do alcance = 404 (o negócio "não existe" para quem não pode vê-lo).

export type DealOwnerView = { ownerId: string | null };

function isActive(actor: Actor): boolean {
  return actor.kind === 'admin' || isActiveUser(actor);
}

export function canCreateDeal(actor: Actor): boolean {
  return isActive(actor);
}

/** Negócio sem responsável fica visível para quem vê todos (ainda não foi distribuído). */
export function canViewDeal(actor: Actor, deal: DealOwnerView): boolean {
  if (!isActive(actor)) return false;
  return has(actor, 'deals.view_all') || (deal.ownerId !== null && deal.ownerId === actor.id);
}

export function canEditDeal(actor: Actor, deal: DealOwnerView): boolean {
  if (!isActive(actor)) return false;
  return has(actor, 'deals.manage') || (deal.ownerId !== null && deal.ownerId === actor.id);
}

/**
 * Trocar o responsável de um negócio existente. Quem tem deals.manage escolhe qualquer conta
 * ativa (ou ninguém); sem a caixa, o responsável não muda. Ao criar, sem a caixa, o negócio
 * fica com quem cria (regra da rota).
 */
export function canSetDealOwner(actor: Actor, from: string | null, to: string | null): boolean {
  if (!isActive(actor)) return false;
  return has(actor, 'deals.manage') || from === to;
}

/** Relatórios e BI: só o administrador geral (nenhuma caixa concede). */
export function canViewReports(actor: Actor): boolean {
  return canUseAdminCapability(actor, 'reports.view');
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
 * in_progress) e devolver para a fila (qualquer estado → queue). Reabrir é closed → queue
 * (volta para a fila) ou closed → in_progress (quem reabre fica com o atendimento e pode enviar).
 */
export type TransitionKind = 'claim' | 'status' | 'close' | 'reopen' | 'return';

export function transitionKind(from: ConversationStatus, to: ConversationStatus): TransitionKind | null {
  if (from === to) return null;
  if (from === 'queue' && to === 'in_progress') return 'claim';
  if ((from === 'in_progress' && to === 'waiting') || (from === 'waiting' && to === 'in_progress')) return 'status';
  if ((from === 'in_progress' || from === 'waiting') && to === 'closed') return 'close';
  if (from === 'closed' && (to === 'queue' || to === 'in_progress')) return 'reopen';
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
      if (has(actor, 'conversations.reopen')) return { ok: true, kind };
      // O próprio atendente reabre o atendimento que finalizou, para voltar a falar com o cliente.
      if (to === 'in_progress' && isOwn(actor, assignment)) return { ok: true, kind };
      return { ok: false, reason: 'not_allowed' };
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
 * admin: administrador (o geral, ou o da empresa dentro da própria empresa; ver
 * GENERAL_ADMIN_ONLY_ROUTES). scoped: sessão + regra por recurso (fora do escopo = 404).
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
  'POST /api/auth/company': { access: 'admin', capability: 'accounts.manage' },
  'GET /api/auth/me': { access: 'session' },
  'GET /api/users': { access: 'scoped', rule: 'canAssign: só id e nome das contas ativas e do administrador geral (destinos de transferência)' },
  'POST /api/users': { access: 'disabled' },
  'GET /api/health': { access: 'public' },
  'GET /api/health/ready': { access: 'public' },
  'GET /api/health/details': { access: 'admin', capability: 'diagnostics.view' },
  'GET /api/storage/status': { access: 'admin', capability: 'diagnostics.view' },
  'GET /api/whatsapp/status': { access: 'admin', capability: 'diagnostics.view' },
  'POST /api/whatsapp/connect': { access: 'admin', capability: 'whatsapp.manage' },
  'POST /api/whatsapp/disconnect': { access: 'admin', capability: 'whatsapp.manage' },
  // Vários números (Configurações > WhatsApp): gestão e QR só do administrador.
  'GET /api/whatsapp/lines': { access: 'admin', capability: 'whatsapp.manage' },
  'POST /api/whatsapp/lines': { access: 'admin', capability: 'whatsapp.manage' },
  'PATCH /api/whatsapp/lines/:id': { access: 'admin', capability: 'whatsapp.manage' },
  'POST /api/whatsapp/lines/:id/on': { access: 'admin', capability: 'whatsapp.manage' },
  'POST /api/whatsapp/lines/:id/off': { access: 'admin', capability: 'whatsapp.manage' },
  'DELETE /api/whatsapp/lines/:id': { access: 'admin', capability: 'whatsapp.manage' },
  'GET /api/whatsapp/line-names': { access: 'session' },
  'GET /api/conversations': { access: 'scoped', rule: 'conversationAccess: full inteira; preview só com queuePreview; none fica de fora' },
  'POST /api/conversations/:id/claim': { access: 'scoped', rule: 'canClaim; atômico (409 ao segundo)' },
  'POST /api/conversations/:id/assign': { access: 'scoped', rule: 'canAssign; destino = usuário ativo ou fila' },
  'POST /api/conversations/:id/status': { access: 'scoped', rule: 'decideTransition (409 transição inválida)' },
  'PUT /api/conversations/:id/observations': { access: 'scoped', rule: 'conversationAccess full; só quem vê a conversa completa pode ler ou alterar observações' },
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
  'POST /api/admin/users/:id/unlock': { access: 'admin', capability: 'accounts.manage' },
  'PUT /api/admin/users/:id/company-admin': { access: 'admin', capability: 'accounts.manage' },
  // Multiempresa (etapa 2): cadastro de empresas, só o administrador geral.
  'GET /api/admin/companies': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/companies': { access: 'admin', capability: 'accounts.manage' },
  'PUT /api/admin/companies/:id/name': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/companies/:id/deactivate': { access: 'admin', capability: 'accounts.manage' },
  'POST /api/admin/companies/:id/reactivate': { access: 'admin', capability: 'accounts.manage' },
  'GET /api/company': { access: 'session' },
  'PUT /api/admin/company': { access: 'admin', capability: 'settings.manage' },
  'POST /api/kanban-migration/preview': { access: 'admin', capability: 'kanban.migrate' },
  'POST /api/kanban-migration/confirm': { access: 'admin', capability: 'kanban.migrate' },
  'GET /api/admin/audit': { access: 'admin', capability: 'audit.view' },
  'GET /api/admin/settings': { access: 'admin', capability: 'settings.manage' },
  'PUT /api/admin/settings': { access: 'admin', capability: 'settings.manage' },
  'GET /api/admin/customer-wait': { access: 'admin', capability: 'settings.manage' },
  'PUT /api/admin/customer-wait': { access: 'admin', capability: 'settings.manage' },
  'GET /api/admin/knowledge': { access: 'admin', capability: 'settings.manage' },
  'PUT /api/admin/knowledge': { access: 'admin', capability: 'settings.manage' },
  'GET /api/conversations/:id/photo': { access: 'scoped', rule: 'conversationAccess full; sem acesso full devolve url nulo' },
  'GET /api/conversations/:id/photo/image': { access: 'scoped', rule: 'conversationAccess full; o servidor busca a foto e devolve os bytes (CSP img-src self); fora do alcance 404' },
  'GET /api/conversations/:id/service-history': { access: 'scoped', rule: 'conversationAccess full; ciclos de atendimento (entrada, responsável, encerramento), sem texto de mensagens; fora do alcance 404' },
  'GET /api/admin/welcome': { access: 'admin', capability: 'settings.manage' },
  'PUT /api/admin/welcome': { access: 'admin', capability: 'settings.manage' },
  'GET /api/admin/service-menu': { access: 'admin', capability: 'settings.manage' },
  'PUT /api/admin/service-menu': { access: 'admin', capability: 'settings.manage' },
  'GET /api/reports/heatmap': { access: 'admin', capability: 'reports.view' },
  'GET /api/sla/clocks': { access: 'scoped', rule: 'admin ou alerts.view_all vê todos; demais só conversas com acesso full' },
  'POST /api/conversations/:id/read': { access: 'scoped', rule: 'canViewConversation, senão 404' },
  'GET /api/deals': { access: 'scoped', rule: 'canViewDeal: os próprios; todos com deals.view_all' },
  'POST /api/deals': { access: 'scoped', rule: 'canCreateDeal; responsável = quem cria, ou outra conta ativa com deals.manage' },
  'PUT /api/deals/:id': { access: 'scoped', rule: 'canEditDeal e expectedVersion (409); fora do alcance = 404; troca de responsável exige deals.manage' },
  'POST /api/deals/:id/stage': { access: 'scoped', rule: 'canEditDeal e expectedVersion (409); fora do alcance = 404' },
  'POST /api/deals/:id/sale': { access: 'scoped', rule: 'canEditDeal e expectedVersion (409); produto + preço em centavos; fora do alcance = 404' },
  'GET /api/products': { access: 'session' },
  'GET /api/activities': { access: 'scoped', rule: 'só de clientes visíveis (contato/conversa ou negócio visível do mesmo telefone); ?client fora do alcance = 404' },
  'POST /api/clients/:key/activities': { access: 'scoped', rule: 'cliente visível; negócio opcional visível e do mesmo cliente; responsável = conta ativa' },
  'POST /api/clients/:key/cadence': { access: 'scoped', rule: 'cliente visível; uma cadência em andamento por cliente e negócio (409)' },
  'PUT /api/activities/:id': { access: 'scoped', rule: 'cliente visível + expectedVersion (409); dados: autor ou admin; concluir/reabrir: responsável, autor ou admin' },
  'DELETE /api/activities/:id': { access: 'scoped', rule: 'só nota; autor ou admin; expectedVersion (409); fora do alcance = 404' }
});

/**
 * Rotas de administrador que valem para o CRM inteiro: só o administrador geral (o proprietário).
 * O administrador da empresa recebe 403 nelas. As outras rotas `admin` ele usa, mas só com os
 * dados e as configurações da própria empresa.
 */
export const GENERAL_ADMIN_ONLY_ROUTES: readonly string[] = Object.freeze([
  'POST /api/auth/company',
  'GET /api/health/details',
  'GET /api/storage/status',
  'GET /api/whatsapp/status',
  'POST /api/whatsapp/connect',
  'POST /api/whatsapp/disconnect',
  'PUT /api/admin/users/:id/company-admin',
  'GET /api/admin/companies',
  'POST /api/admin/companies',
  'PUT /api/admin/companies/:id/name',
  'POST /api/admin/companies/:id/deactivate',
  'POST /api/admin/companies/:id/reactivate',
  'POST /api/kanban-migration/preview',
  'POST /api/kanban-migration/confirm',
  'GET /api/admin/audit',
  'GET /api/admin/settings',
  'PUT /api/admin/settings'
]);

/** all: todo socket autenticado. admin: só o administrador. conversation: quem tem acesso full. */
export type EventScope = { audience: 'all' | 'admin' | 'conversation' | 'per_user'; note: string };

export const SOCKET_EVENT_CONTRACT: Readonly<Record<string, EventScope>> = Object.freeze({
  'whatsapp:status': { audience: 'all', note: '{connected, connecting}, sem dado de conversa' },
  'whatsapp:connected': { audience: 'all', note: 'sem dados' },
  'whatsapp:disconnected': { audience: 'all', note: 'motivo em texto' },
  'whatsapp:error': { audience: 'all', note: 'texto fixo (D5)' },
  'whatsapp:qr': { audience: 'admin', note: 'QR de pareamento' },
  'whatsapp:line-qr': { audience: 'admin', note: 'QR de pareamento de um número ({lineId, qr})' },
  'whatsapp:lines': { audience: 'admin', note: 'números, telefone e estado de cada um' },
  'whatsapp:history': { audience: 'per_user', note: 'conversas full + prévias da fila, calculadas por usuário' },
  'whatsapp:message': { audience: 'conversation', note: 'mensagem' },
  'whatsapp:message-updated': { audience: 'conversation', note: 'atualização de mensagem' },
  'whatsapp:contact-updated': { audience: 'conversation', note: 'dados do contato' },
  'whatsapp:message-status': { audience: 'conversation', note: 'status de entrega' },
  'whatsapp:conversation-removed': { audience: 'all', note: 'só o id da conversa do próprio número, retirada do CRM (não é atendimento)' }
});

/** Deve um socket deste ator receber um evento de conversa? */
export function shouldDeliverConversationEvent(actor: Actor, assignment: AssignmentView | undefined): boolean {
  return conversationAccess(actor, assignment) === 'full';
}

// ---------------------------------------------------------------------------------------
// Onde o código atual diverge do contrato (resolvidas nos PRs do plano do ADR-002)

export type Divergence = { id: string; where: string; today: string; contract: string; fixedInPlanStep: 2 | 3 | 4 | 5 | 6 | 7 };

/** Resolvidas no PR 4: C1 transições, C2 fila em prévia, C3 assumir só da fila, C4 /api/users,
 * C5 papéis → Actor com caixas, C6 eventos e histórico por usuário. */
export const CURRENT_DIVERGENCES: readonly Divergence[] = Object.freeze([]);
