// Tipos de domínio usados pelas interfaces de repositório.
//
// Regras gerais (valem para todo adaptador: arquivos atuais, planilhas, SharePoint/Graph
// futuro ou outro aprovado):
// 1. Todo registro operacional pertence a uma organização (organizationId).
// 2. O organizationId vem do contexto autenticado no servidor (ActorContext), nunca do
//    frontend. Um adaptador que receber id de outra organização responde "não encontrado".
// 3. Registros mutáveis têm `version` (ETag no SharePoint, versão da linha nas planilhas).
//    Atualizações concorrentes informam `expectedVersion` e recebem VersionConflictError
//    em vez de sobrescrever em silêncio.
// 4. Nenhum tipo guarda senha, token em claro ou segredo de integração.

export type CrmRole = 'admin' | 'supervisor' | 'agent';

/** Contexto mínimo para qualquer operação: quem é o ator e de qual organização. */
export type ActorContext = {
  organizationId: string;
  actor: { id: string; role: CrmRole };
  /** Identificador de correlação para auditoria e logs (sem dados pessoais). */
  correlationId?: string;
};

export type Page<T> = { items: T[]; nextCursor: string | null };
export type PageRequest = { limit?: number; cursor?: string | null };

export type Versioned = { version: string };
export type OrgScoped = { organizationId: string };

// --- Identidade ---------------------------------------------------------------

/** Usuário operacional do CRM. Com Entra ID, `externalId` é o object ID (oid) do usuário. */
export type CrmUserRecord = OrgScoped & Versioned & {
  id: string;
  externalId: string | null;
  name: string;
  email: string;
  role: CrmRole;
  active: boolean;
  createdAt: string;
};

/** Sessão do backend. Só o hash do token é persistido. */
export type SessionRecord = OrgScoped & {
  tokenHash: string;
  userId: string;
  expiresAt: number;
  createdAt: string;
};

// --- CRM / atendimento --------------------------------------------------------

export type ConsentRecord = { granted: boolean; at: string | null; source: string | null };

export type ContactRecord = OrgScoped & Versioned & {
  id: string;
  phone: string;
  jid: string | null;
  whatsappName: string;
  crmName: string;
  consent: ConsentRecord;
  updatedAt: string;
};

export type ConversationStatus = 'queue' | 'in_progress' | 'waiting' | 'closed';

export type ConversationRecord = OrgScoped & Versioned & {
  id: string;
  channel: 'whatsapp';
  contactId: string | null;
  phone: string;
  name: string;
  assignedTo: string | null;
  assignedName: string | null;
  assignedAt: string | null;
  status: ConversationStatus;
  /** Etapa do funil/Kanban; hoje fica no localStorage do navegador. */
  pipelineStage: string | null;
  lastMessagePreview: string;
  lastActivityAt: string;
};

export type MessageRecord = OrgScoped & {
  id: string;
  conversationId: string;
  /** Id do canal (ex.: key.id do WhatsApp). Chave de idempotência da gravação. */
  externalId: string;
  direction: 'inbound' | 'outbound';
  text: string;
  attachmentId: string | null;
  status: 'received' | 'sent' | 'delivered' | 'read' | 'failed' | 'unknown';
  createdAt: string;
};

// --- Campanhas ----------------------------------------------------------------

export type CampaignStatus = 'queued' | 'active' | 'paused' | 'completed' | 'cancelled';
export type DeliveryStatus = 'pending' | 'processing' | 'sent' | 'delivered' | 'read' | 'failed' | 'unknown' | 'cancelled' | 'cancelled_optout';

export type CampaignRecord = OrgScoped & Versioned & {
  id: string;
  name: string;
  message: string;
  status: CampaignStatus;
  pauseReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CampaignRecipientRecord = OrgScoped & Versioned & {
  /** Determinístico: campaignRecipientId(campaignId, phone). Impede duplicidade. */
  id: string;
  campaignId: string;
  phone: string;
  name: string;
  consent: ConsentRecord;
  status: DeliveryStatus;
  attempts: number;
  scheduledFor: string;
  leaseOwner: string | null;
  leaseUntil: number;
  externalMessageId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type OptOutRecord = OrgScoped & {
  /** phoneKey(phone): hash do telefone normalizado. */
  phoneKey: string;
  source: 'whatsapp_inbound' | 'manual' | 'email' | 'import';
  createdAt: string;
};

// --- Anexos -------------------------------------------------------------------

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export type AttachmentRecord = OrgScoped & {
  id: string;
  kind: AttachmentKind;
  originalName: string;
  mimetype: string;
  size: number;
  /** sha256 do conteúdo, para reconciliação na migração. */
  sha256: string;
  createdAt: string;
};

// --- Auditoria ----------------------------------------------------------------

export type AuditEvent = OrgScoped & {
  id: string;
  at: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  outcome: 'success' | 'denied' | 'error';
  correlationId: string | null;
  /** Metadados sem conteúdo de mensagem, senha, token ou documento pessoal. */
  details?: Record<string, string | number | boolean | null>;
};

// --- Erros --------------------------------------------------------------------

export class NotFoundError extends Error {
  constructor(entity = 'Registro') { super(`${entity} não encontrado.`); this.name = 'NotFoundError'; }
}

export class VersionConflictError extends Error {
  constructor() { super('O registro foi alterado por outra pessoa. Recarregue e tente de novo.'); this.name = 'VersionConflictError'; }
}

export class CrossOrganizationAccessError extends Error {
  constructor() { super('Acesso negado.'); this.name = 'CrossOrganizationAccessError'; }
}

/** Lançado por adaptador ainda não implementado ou não configurado. Nunca simula sucesso. */
export class StorageUnavailableError extends Error {
  constructor(message: string) { super(message); this.name = 'StorageUnavailableError'; }
}
