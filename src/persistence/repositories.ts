// Interfaces de repositório do CRM.
//
// As regras de negócio (rotas, motor de campanhas, automações) devem depender só destas
// interfaces. Cada backend de armazenamento fornece um adaptador:
// - legado (atual): JSON local para contatos, atribuições e índice de anexos, memória para
//   conversas e mensagens (acesso do proprietário por variáveis de ambiente, sem banco);
// - Microsoft 365 (proposto): SharePoint Lists via Microsoft Graph para registros,
//   biblioteca SharePoint para anexos, condicionado à prova de capacidade.
//
// Toda operação recebe ActorContext e é restrita a ctx.organizationId.
// O contrato executável está em tests/repositories.contract.test.mjs.
import type {
  ActorContext, AttachmentRecord, AuditEvent, CampaignRecipientRecord, CampaignRecord, CampaignStatus,
  ContactRecord, ConversationRecord, CrmRole, CrmUserRecord, DeliveryStatus, MessageRecord, OptOutRecord,
  Page, PageRequest, SessionRecord
} from './types.js';

export interface UserRepository {
  findById(ctx: ActorContext, id: string): Promise<CrmUserRecord | null>;
  /** Busca pelo object ID do Entra ID (claim `oid`). */
  findByExternalId(ctx: ActorContext, externalId: string): Promise<CrmUserRecord | null>;
  findByEmail(ctx: ActorContext, email: string): Promise<CrmUserRecord | null>;
  listActive(ctx: ActorContext, filter?: { role?: CrmRole }): Promise<CrmUserRecord[]>;
  /** Cria usuário; e-mail duplicado na mesma organização gera VersionConflictError. */
  create(ctx: ActorContext, input: Omit<CrmUserRecord, 'organizationId' | 'version' | 'createdAt'>): Promise<CrmUserRecord>;
}

export interface SessionRepository {
  create(ctx: ActorContext, session: Omit<SessionRecord, 'organizationId'>): Promise<void>;
  /** Devolve null para sessão inexistente ou expirada. */
  findByTokenHash(tokenHash: string, now: number): Promise<SessionRecord | null>;
  delete(tokenHash: string): Promise<void>;
  deleteAllForUser(ctx: ActorContext, userId: string): Promise<number>;
}

export interface ContactRepository {
  get(ctx: ActorContext, id: string): Promise<ContactRecord | null>;
  findByPhone(ctx: ActorContext, phone: string): Promise<ContactRecord | null>;
  list(ctx: ActorContext, page?: PageRequest): Promise<Page<ContactRecord>>;
  /** Cria (expectedVersion ausente) ou atualiza com controle de concorrência. */
  save(ctx: ActorContext, input: Omit<ContactRecord, 'organizationId' | 'version'>, expectedVersion?: string): Promise<ContactRecord>;
}

export interface ConversationRepository {
  get(ctx: ActorContext, id: string): Promise<ConversationRecord | null>;
  list(ctx: ActorContext, filter?: { assignedTo?: string | null; status?: ConversationRecord['status'] }, page?: PageRequest): Promise<Page<ConversationRecord>>;
  save(ctx: ActorContext, input: Omit<ConversationRecord, 'organizationId' | 'version'>, expectedVersion?: string): Promise<ConversationRecord>;
}

export interface MessageRepository {
  /**
   * Grava a mensagem de forma idempotente por (conversationId, externalId). Repetir o
   * mesmo evento do canal devolve `created: false` e o registro existente.
   */
  append(ctx: ActorContext, message: Omit<MessageRecord, 'organizationId'>): Promise<{ created: boolean; message: MessageRecord }>;
  listByConversation(ctx: ActorContext, conversationId: string, page?: PageRequest): Promise<Page<MessageRecord>>;
  /**
   * Todas as mensagens da organização, em ordem de gravação (createdAt). Usada só na
   * partida do servidor, para remontar o histórico com UMA leitura da tabela.
   */
  listAll(ctx: ActorContext): Promise<MessageRecord[]>;
  updateStatus(ctx: ActorContext, externalId: string, status: MessageRecord['status']): Promise<void>;
}

export interface OptOutRepository {
  isOptedOut(ctx: ActorContext, phoneKey: string): Promise<boolean>;
  record(ctx: ActorContext, input: Omit<OptOutRecord, 'organizationId'>): Promise<void>;
}

export interface CampaignRepository {
  create(ctx: ActorContext, campaign: Omit<CampaignRecord, 'organizationId' | 'version'>): Promise<CampaignRecord>;
  get(ctx: ActorContext, id: string): Promise<CampaignRecord | null>;
  setStatus(ctx: ActorContext, id: string, status: CampaignStatus, expectedVersion: string, pauseReason?: string | null): Promise<CampaignRecord>;
  /** Insere destinatários; id determinístico repetido é ignorado (idempotente). */
  addRecipients(ctx: ActorContext, recipients: Array<Omit<CampaignRecipientRecord, 'organizationId' | 'version'>>): Promise<{ inserted: number; duplicates: number }>;
  /**
   * Reserva (claim) atômica do próximo destinatário pendente de campanha ativa, com lease.
   * Dois workers nunca recebem o mesmo destinatário enquanto o lease estiver válido.
   * Destinatários com opt-out são marcados cancelled_optout e pulados.
   */
  claimNextRecipient(ctx: ActorContext, input: { owner: string; now: number; leaseMs: number; isOptedOut: (phoneKey: string) => Promise<boolean> }): Promise<CampaignRecipientRecord | null>;
  /** Atualiza estado de entrega; só o dono do lease pode concluir um envio em processamento. */
  completeRecipient(ctx: ActorContext, recipientId: string, input: { owner: string; status: DeliveryStatus; externalMessageId?: string | null }): Promise<CampaignRecipientRecord>;
  cancelPendingForPhone(ctx: ActorContext, phone: string, status: 'cancelled_optout' | 'cancelled'): Promise<number>;
  listRecipients(ctx: ActorContext, campaignId: string, page?: PageRequest): Promise<Page<CampaignRecipientRecord>>;
}

export interface AttachmentStore {
  put(ctx: ActorContext, input: Omit<AttachmentRecord, 'organizationId' | 'sha256' | 'size' | 'createdAt'>, content: Uint8Array): Promise<AttachmentRecord>;
  getMetadata(ctx: ActorContext, id: string): Promise<AttachmentRecord | null>;
  /** Conteúdo só é entregue pelo backend, após autorização; nunca por link público. */
  read(ctx: ActorContext, id: string): Promise<Uint8Array | null>;
}

export interface AuditLog {
  record(ctx: ActorContext, event: Omit<AuditEvent, 'organizationId' | 'id' | 'at' | 'actorId' | 'correlationId'>): Promise<AuditEvent>;
  list(ctx: ActorContext, filter?: { entityType?: string; entityId?: string }, page?: PageRequest): Promise<Page<AuditEvent>>;
}

/**
 * Registro de chaves de idempotência para webhooks, fluxos do Power Automate e disparos.
 * `begin` devolve 'duplicate' se a chave já foi vista dentro do prazo.
 */
export interface IdempotencyStore {
  begin(ctx: ActorContext, key: string, now: number, ttlMs: number): Promise<'started' | 'duplicate'>;
}

/** Conjunto de repositórios que um backend de armazenamento precisa fornecer. */
export type CrmRepositories = {
  users: UserRepository;
  sessions: SessionRepository;
  contacts: ContactRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  optOuts: OptOutRepository;
  campaigns: CampaignRepository;
  attachments: AttachmentStore;
  audit: AuditLog;
  idempotency: IdempotencyStore;
};
