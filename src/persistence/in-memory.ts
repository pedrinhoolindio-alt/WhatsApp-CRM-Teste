// Implementação de referência, em memória, das interfaces de repositório.
//
// USO: somente testes de contrato e desenvolvimento local. NÃO é um backend de produção
// e não substitui os arquivos locais, as planilhas nem SharePoint: perde tudo ao reiniciar. Não é usada pelo
// server.ts. Serve para fixar o comportamento esperado de qualquer adaptador real
// (concorrência, idempotência, opt-out e isolamento por organização).
import { createHash, randomUUID } from 'node:crypto';
import type {
  AttachmentStore, AuditLog, CampaignRepository, ContactRepository, ConversationRepository, CrmRepositories,
  IdempotencyStore, MessageRepository, OptOutRepository, SessionRepository, UserRepository
} from './repositories.js';
import {
  NotFoundError, VersionConflictError,
  type ActorContext, type AttachmentRecord, type AuditEvent, type CampaignRecipientRecord, type CampaignRecord,
  type ContactRecord, type ConversationRecord, type CrmUserRecord, type MessageRecord, type Page, type PageRequest,
  type SessionRecord
} from './types.js';
import { phoneKey } from '../domain/send-policy.js';

let versionCounter = 0;
const nextVersion = () => String(++versionCounter);
const k = (ctx: ActorContext, id: string) => `${ctx.organizationId}\u0000${id}`;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

function paginate<T>(rows: T[], page: PageRequest = {}): Page<T> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, page.limit ?? DEFAULT_LIMIT));
  const start = page.cursor ? Number(page.cursor) : 0;
  const items = rows.slice(start, start + limit);
  const next = start + limit;
  return { items, nextCursor: next < rows.length ? String(next) : null };
}

function inOrg<T extends { organizationId: string }>(ctx: ActorContext, rows: Iterable<T>): T[] {
  return [...rows].filter(row => row.organizationId === ctx.organizationId);
}

function checkVersion(existing: { version: string } | undefined, expectedVersion: string | undefined) {
  if (existing && expectedVersion === undefined) throw new VersionConflictError();
  if (!existing && expectedVersion !== undefined) throw new NotFoundError();
  if (existing && expectedVersion !== existing.version) throw new VersionConflictError();
}

class Users implements UserRepository {
  private rows = new Map<string, CrmUserRecord>();
  async findById(ctx: ActorContext, id: string) { return this.rows.get(k(ctx, id)) ?? null; }
  async findByExternalId(ctx: ActorContext, externalId: string) { return inOrg(ctx, this.rows.values()).find(u => u.externalId === externalId) ?? null; }
  async findByEmail(ctx: ActorContext, email: string) {
    const normalized = email.trim().toLowerCase();
    return inOrg(ctx, this.rows.values()).find(u => u.email === normalized) ?? null;
  }
  async listActive(ctx: ActorContext, filter: { role?: CrmUserRecord['role'] } = {}) {
    return inOrg(ctx, this.rows.values()).filter(u => u.active && (!filter.role || u.role === filter.role));
  }
  async create(ctx: ActorContext, input: Omit<CrmUserRecord, 'organizationId' | 'version' | 'createdAt'>) {
    const email = input.email.trim().toLowerCase();
    if (await this.findByEmail(ctx, email)) throw new VersionConflictError();
    const row: CrmUserRecord = { ...input, email, organizationId: ctx.organizationId, version: nextVersion(), createdAt: new Date().toISOString() };
    this.rows.set(k(ctx, row.id), row);
    return row;
  }
}

class Sessions implements SessionRepository {
  private rows = new Map<string, SessionRecord>();
  async create(ctx: ActorContext, session: Omit<SessionRecord, 'organizationId'>) {
    this.rows.set(session.tokenHash, { ...session, organizationId: ctx.organizationId });
  }
  async findByTokenHash(tokenHash: string, now: number) {
    const row = this.rows.get(tokenHash);
    if (!row) return null;
    if (row.expiresAt <= now) { this.rows.delete(tokenHash); return null; }
    return row;
  }
  async delete(tokenHash: string) { this.rows.delete(tokenHash); }
  async deleteAllForUser(ctx: ActorContext, userId: string) {
    let removed = 0;
    for (const [hash, row] of this.rows) {
      if (row.organizationId === ctx.organizationId && row.userId === userId) { this.rows.delete(hash); removed++; }
    }
    return removed;
  }
}

class Contacts implements ContactRepository {
  private rows = new Map<string, ContactRecord>();
  async get(ctx: ActorContext, id: string) { return this.rows.get(k(ctx, id)) ?? null; }
  async findByPhone(ctx: ActorContext, phone: string) { return inOrg(ctx, this.rows.values()).find(c => c.phone === phone) ?? null; }
  async list(ctx: ActorContext, page?: PageRequest) { return paginate(inOrg(ctx, this.rows.values()), page); }
  async save(ctx: ActorContext, input: Omit<ContactRecord, 'organizationId' | 'version'>, expectedVersion?: string) {
    checkVersion(this.rows.get(k(ctx, input.id)), expectedVersion);
    const row: ContactRecord = { ...input, organizationId: ctx.organizationId, version: nextVersion() };
    this.rows.set(k(ctx, row.id), row);
    return row;
  }
}

class Conversations implements ConversationRepository {
  private rows = new Map<string, ConversationRecord>();
  async get(ctx: ActorContext, id: string) { return this.rows.get(k(ctx, id)) ?? null; }
  async list(ctx: ActorContext, filter: { assignedTo?: string | null; status?: ConversationRecord['status'] } = {}, page?: PageRequest) {
    const rows = inOrg(ctx, this.rows.values())
      .filter(c => filter.assignedTo === undefined || c.assignedTo === filter.assignedTo)
      .filter(c => !filter.status || c.status === filter.status)
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    return paginate(rows, page);
  }
  async save(ctx: ActorContext, input: Omit<ConversationRecord, 'organizationId' | 'version'>, expectedVersion?: string) {
    checkVersion(this.rows.get(k(ctx, input.id)), expectedVersion);
    const row: ConversationRecord = { ...input, organizationId: ctx.organizationId, version: nextVersion() };
    this.rows.set(k(ctx, row.id), row);
    return row;
  }
}

class Messages implements MessageRepository {
  private rows = new Map<string, MessageRecord>();
  async append(ctx: ActorContext, message: Omit<MessageRecord, 'organizationId'>) {
    const key = k(ctx, `${message.conversationId}\u0000${message.externalId}`);
    const existing = this.rows.get(key);
    if (existing) return { created: false, message: existing };
    const row: MessageRecord = { ...message, organizationId: ctx.organizationId };
    this.rows.set(key, row);
    return { created: true, message: row };
  }
  async listByConversation(ctx: ActorContext, conversationId: string, page?: PageRequest) {
    const rows = inOrg(ctx, this.rows.values()).filter(m => m.conversationId === conversationId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return paginate(rows, page);
  }
  async listAll(ctx: ActorContext) {
    return inOrg(ctx, this.rows.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async updateStatus(ctx: ActorContext, externalId: string, status: MessageRecord['status']) {
    for (const row of inOrg(ctx, this.rows.values())) if (row.externalId === externalId) row.status = status;
  }
}

class OptOuts implements OptOutRepository {
  private keys = new Set<string>();
  async isOptedOut(ctx: ActorContext, key: string) { return this.keys.has(k(ctx, key)); }
  async record(ctx: ActorContext, input: { phoneKey: string }) { this.keys.add(k(ctx, input.phoneKey)); }
}

class Campaigns implements CampaignRepository {
  private campaigns = new Map<string, CampaignRecord>();
  private recipients = new Map<string, CampaignRecipientRecord>();
  async create(ctx: ActorContext, campaign: Omit<CampaignRecord, 'organizationId' | 'version'>) {
    if (this.campaigns.has(k(ctx, campaign.id))) throw new VersionConflictError();
    const row: CampaignRecord = { ...campaign, organizationId: ctx.organizationId, version: nextVersion() };
    this.campaigns.set(k(ctx, row.id), row);
    return row;
  }
  async get(ctx: ActorContext, id: string) { return this.campaigns.get(k(ctx, id)) ?? null; }
  async setStatus(ctx: ActorContext, id: string, status: CampaignRecord['status'], expectedVersion: string, pauseReason: string | null = null) {
    const existing = this.campaigns.get(k(ctx, id));
    if (!existing) throw new NotFoundError('Campanha');
    checkVersion(existing, expectedVersion);
    const row: CampaignRecord = { ...existing, status, pauseReason, updatedAt: new Date().toISOString(), version: nextVersion() };
    this.campaigns.set(k(ctx, id), row);
    return row;
  }
  async addRecipients(ctx: ActorContext, rows: Array<Omit<CampaignRecipientRecord, 'organizationId' | 'version'>>) {
    let inserted = 0; let duplicates = 0;
    for (const input of rows) {
      if (!this.campaigns.has(k(ctx, input.campaignId))) throw new NotFoundError('Campanha');
      if (this.recipients.has(k(ctx, input.id))) { duplicates++; continue; }
      this.recipients.set(k(ctx, input.id), { ...input, organizationId: ctx.organizationId, version: nextVersion() });
      inserted++;
    }
    return { inserted, duplicates };
  }
  async claimNextRecipient(ctx: ActorContext, input: { owner: string; now: number; leaseMs: number; isOptedOut: (key: string) => Promise<boolean> }) {
    const candidates = inOrg(ctx, this.recipients.values())
      .filter(r => r.status === 'pending' && Date.parse(r.scheduledFor) <= input.now)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const candidate of candidates) {
      const campaign = this.campaigns.get(k(ctx, candidate.campaignId));
      if (campaign?.status !== 'active') continue;
      if (await input.isOptedOut(phoneKey(candidate.phone)) || !candidate.consent.granted) {
        this.replace(ctx, candidate, { status: 'cancelled_optout' });
        continue;
      }
      // Revalida depois do await: outro claim pode ter reservado este destinatário.
      const fresh = this.recipients.get(k(ctx, candidate.id));
      if (!fresh || fresh.status !== 'pending' || fresh.version !== candidate.version) continue;
      return this.replace(ctx, fresh, { status: 'processing', attempts: fresh.attempts + 1, leaseOwner: input.owner, leaseUntil: input.now + input.leaseMs });
    }
    return null;
  }
  async completeRecipient(ctx: ActorContext, recipientId: string, input: { owner: string; status: CampaignRecipientRecord['status']; externalMessageId?: string | null }) {
    const existing = this.recipients.get(k(ctx, recipientId));
    if (!existing) throw new NotFoundError('Destinatário');
    if (existing.status === 'processing' && existing.leaseOwner !== input.owner) throw new VersionConflictError();
    return this.replace(ctx, existing, { status: input.status, externalMessageId: input.externalMessageId ?? existing.externalMessageId, leaseOwner: null, leaseUntil: 0 });
  }
  async cancelPendingForPhone(ctx: ActorContext, phone: string, status: 'cancelled_optout' | 'cancelled') {
    let count = 0;
    for (const row of inOrg(ctx, this.recipients.values())) {
      if (row.phone === phone && row.status === 'pending') { this.replace(ctx, row, { status }); count++; }
    }
    return count;
  }
  async listRecipients(ctx: ActorContext, campaignId: string, page?: PageRequest) {
    return paginate(inOrg(ctx, this.recipients.values()).filter(r => r.campaignId === campaignId), page);
  }
  private replace(ctx: ActorContext, row: CampaignRecipientRecord, patch: Partial<CampaignRecipientRecord>) {
    const next: CampaignRecipientRecord = { ...row, ...patch, updatedAt: new Date().toISOString(), version: nextVersion() };
    this.recipients.set(k(ctx, row.id), next);
    return next;
  }
}

class Attachments implements AttachmentStore {
  private meta = new Map<string, AttachmentRecord>();
  private blobs = new Map<string, Uint8Array>();
  async put(ctx: ActorContext, input: Omit<AttachmentRecord, 'organizationId' | 'sha256' | 'size' | 'createdAt'>, content: Uint8Array) {
    const row: AttachmentRecord = {
      ...input, organizationId: ctx.organizationId, size: content.byteLength,
      sha256: createHash('sha256').update(content).digest('hex'), createdAt: new Date().toISOString()
    };
    this.meta.set(k(ctx, row.id), row);
    this.blobs.set(k(ctx, row.id), new Uint8Array(content));
    return row;
  }
  async getMetadata(ctx: ActorContext, id: string) { return this.meta.get(k(ctx, id)) ?? null; }
  async read(ctx: ActorContext, id: string) { return this.blobs.get(k(ctx, id)) ?? null; }
}

class Audit implements AuditLog {
  private rows: AuditEvent[] = [];
  async record(ctx: ActorContext, event: Omit<AuditEvent, 'organizationId' | 'id' | 'at' | 'actorId' | 'correlationId'>) {
    const row: AuditEvent = {
      ...event, organizationId: ctx.organizationId, id: randomUUID(), at: new Date().toISOString(),
      actorId: ctx.actor.id, correlationId: ctx.correlationId ?? null
    };
    this.rows.push(row);
    return row;
  }
  async list(ctx: ActorContext, filter: { entityType?: string; entityId?: string } = {}, page?: PageRequest) {
    const rows = inOrg(ctx, this.rows)
      .filter(e => !filter.entityType || e.entityType === filter.entityType)
      .filter(e => !filter.entityId || e.entityId === filter.entityId);
    return paginate(rows, page);
  }
}

class Idempotency implements IdempotencyStore {
  private seen = new Map<string, number>();
  async begin(ctx: ActorContext, key: string, now: number, ttlMs: number) {
    const id = k(ctx, key);
    const expiresAt = this.seen.get(id);
    if (expiresAt !== undefined && expiresAt > now) return 'duplicate' as const;
    this.seen.set(id, now + ttlMs);
    return 'started' as const;
  }
}

export function createInMemoryRepositories(): CrmRepositories {
  return {
    users: new Users(), sessions: new Sessions(), contacts: new Contacts(), conversations: new Conversations(),
    messages: new Messages(), optOuts: new OptOuts(), campaigns: new Campaigns(), attachments: new Attachments(),
    audit: new Audit(), idempotency: new Idempotency()
  };
}
