// Repositórios do CRM sobre planilhas Excel e uma pasta do OneDrive.
//
// Implementa as interfaces de src/persistence para contatos, conversas, mensagens e anexos.
// Usuários, sessões, campanhas e auditoria continuam no armazenamento atual por enquanto
// (ver docs/arquitetura/planilhas-onedrive.md).
import { createHash, randomUUID } from 'node:crypto';
import type { AttachmentStore, ContactRepository, ConversationRepository, MessageRepository } from '../../persistence/repositories.js';
import {
  NotFoundError, VersionConflictError,
  type ActorContext, type AttachmentKind, type AttachmentRecord, type ContactRecord, type ConversationRecord,
  type MessageRecord, type Page, type PageRequest
} from '../../persistence/types.js';
import { ExcelTable } from './excel-table.js';
import type { GraphClient } from './graph-client.js';

/** Limite de caracteres de uma célula do Excel é 32.767; guardamos com folga. */
const MAX_CELL_TEXT = 32_000;
const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
const UPLOAD_CHUNK = 320 * 1024 * 10; // múltiplo de 320 KiB, como o Graph exige

export const TABLE_COLUMNS = {
  Contatos: ['organizationId', 'id', 'version', 'phone', 'jid', 'whatsappName', 'crmName', 'consentGranted', 'consentAt', 'consentSource', 'updatedAt'],
  Conversas: ['organizationId', 'id', 'version', 'channel', 'contactId', 'phone', 'name', 'assignedTo', 'assignedName', 'assignedAt', 'status', 'pipelineStage', 'lastMessagePreview', 'lastActivityAt'],
  Mensagens: ['organizationId', 'id', 'conversationId', 'externalId', 'direction', 'text', 'attachmentId', 'status', 'createdAt'],
  Anexos: ['organizationId', 'id', 'kind', 'originalName', 'mimetype', 'size', 'sha256', 'createdAt', 'driveItemId']
} as const;

const orNull = (value: string) => (value === '' ? null : value);

function paginate<T>(rows: T[], page: PageRequest = {}): Page<T> {
  const limit = Math.min(500, Math.max(1, page.limit ?? 50));
  const start = page.cursor ? Number(page.cursor) : 0;
  const next = start + limit;
  return { items: rows.slice(start, next), nextCursor: next < rows.length ? String(next) : null };
}

/** Lê, confere versão e grava dentro da fila da tabela. */
async function saveVersioned<T extends { id: string; version: string }>(
  table: ExcelTable, ctx: ActorContext, input: Record<string, unknown> & { id: string },
  expectedVersion: string | undefined, toRecord: (row: Record<string, string>) => T
): Promise<T> {
  return table.exclusive(async () => {
    const rows = await table.readAll();
    const existing = rows.find(row => row.record.organizationId === ctx.organizationId && row.record.id === input.id);
    if (existing && expectedVersion === undefined) throw new VersionConflictError();
    if (!existing && expectedVersion !== undefined) throw new NotFoundError();
    if (existing && existing.record.version !== expectedVersion) throw new VersionConflictError();
    const record: Record<string, unknown> = { ...input, organizationId: ctx.organizationId, version: randomUUID() };
    if (existing) await table.replaceAt(existing.index, record);
    else await table.append(record);
    return toRecord(Object.fromEntries(table.columns.map(name => [name, record[name] === null || record[name] === undefined ? '' : String(record[name])])));
  });
}

async function rowsOf(table: ExcelTable, ctx: ActorContext) {
  return (await table.readAll()).map(row => row.record).filter(row => row.organizationId === ctx.organizationId);
}

function toContact(row: Record<string, string>): ContactRecord {
  return {
    organizationId: row.organizationId, id: row.id, version: row.version, phone: row.phone, jid: orNull(row.jid),
    whatsappName: row.whatsappName, crmName: row.crmName,
    consent: { granted: row.consentGranted === 'true', at: orNull(row.consentAt), source: orNull(row.consentSource) },
    updatedAt: row.updatedAt
  };
}

function toConversation(row: Record<string, string>): ConversationRecord {
  return {
    organizationId: row.organizationId, id: row.id, version: row.version, channel: 'whatsapp',
    contactId: orNull(row.contactId), phone: row.phone, name: row.name,
    assignedTo: orNull(row.assignedTo), assignedName: orNull(row.assignedName), assignedAt: orNull(row.assignedAt),
    status: (row.status || 'queue') as ConversationRecord['status'], pipelineStage: orNull(row.pipelineStage),
    lastMessagePreview: row.lastMessagePreview, lastActivityAt: row.lastActivityAt
  };
}

function toMessage(row: Record<string, string>): MessageRecord {
  return {
    organizationId: row.organizationId, id: row.id, conversationId: row.conversationId, externalId: row.externalId,
    direction: row.direction as MessageRecord['direction'], text: row.text, attachmentId: orNull(row.attachmentId),
    status: row.status as MessageRecord['status'], createdAt: row.createdAt
  };
}

export class ExcelContactRepository implements ContactRepository {
  constructor(private readonly table: ExcelTable) {}
  async get(ctx: ActorContext, id: string) { return (await rowsOf(this.table, ctx)).map(toContact).find(c => c.id === id) ?? null; }
  async findByPhone(ctx: ActorContext, phone: string) { return (await rowsOf(this.table, ctx)).map(toContact).find(c => c.phone === phone) ?? null; }
  async list(ctx: ActorContext, page?: PageRequest) { return paginate((await rowsOf(this.table, ctx)).map(toContact), page); }
  async save(ctx: ActorContext, input: Omit<ContactRecord, 'organizationId' | 'version'>, expectedVersion?: string) {
    const { consent, ...rest } = input;
    return saveVersioned(this.table, ctx, { ...rest, consentGranted: consent.granted, consentAt: consent.at, consentSource: consent.source }, expectedVersion, toContact);
  }
}

export class ExcelConversationRepository implements ConversationRepository {
  constructor(private readonly table: ExcelTable) {}
  async get(ctx: ActorContext, id: string) { return (await rowsOf(this.table, ctx)).map(toConversation).find(c => c.id === id) ?? null; }
  async list(ctx: ActorContext, filter: { assignedTo?: string | null; status?: ConversationRecord['status'] } = {}, page?: PageRequest) {
    const rows = (await rowsOf(this.table, ctx)).map(toConversation)
      .filter(c => filter.assignedTo === undefined || c.assignedTo === filter.assignedTo)
      .filter(c => !filter.status || c.status === filter.status)
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    return paginate(rows, page);
  }
  async save(ctx: ActorContext, input: Omit<ConversationRecord, 'organizationId' | 'version'>, expectedVersion?: string) {
    return saveVersioned(this.table, ctx, { ...input, lastMessagePreview: input.lastMessagePreview.slice(0, 500) }, expectedVersion, toConversation);
  }
}

export class ExcelMessageRepository implements MessageRepository {
  constructor(private readonly table: ExcelTable) {}
  async append(ctx: ActorContext, message: Omit<MessageRecord, 'organizationId'>) {
    return this.table.exclusive(async () => {
      const existing = (await rowsOf(this.table, ctx)).find(row => row.conversationId === message.conversationId && row.externalId === message.externalId);
      if (existing) return { created: false, message: toMessage(existing) };
      const record = { ...message, organizationId: ctx.organizationId, text: message.text.slice(0, MAX_CELL_TEXT) };
      await this.table.append(record);
      return { created: true, message: record };
    });
  }
  async listByConversation(ctx: ActorContext, conversationId: string, page?: PageRequest) {
    const rows = (await rowsOf(this.table, ctx)).filter(row => row.conversationId === conversationId).map(toMessage)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return paginate(rows, page);
  }
  async updateStatus(ctx: ActorContext, externalId: string, status: MessageRecord['status']) {
    await this.table.exclusive(async () => {
      for (const row of await this.table.readAll()) {
        if (row.record.organizationId === ctx.organizationId && row.record.externalId === externalId) {
          await this.table.replaceAt(row.index, { ...row.record, status });
        }
      }
    });
  }
}

/** Nome de arquivo seguro para o OneDrive (sem caminhos nem caracteres proibidos). */
export function safeFileName(name: string): string {
  const cleaned = name.normalize('NFKC').replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  return cleaned || 'arquivo';
}

export class OneDriveAttachmentStore implements AttachmentStore {
  constructor(private readonly client: GraphClient, private readonly table: ExcelTable, private readonly folderItemPath: string) {}

  async put(ctx: ActorContext, input: { id: string; kind: AttachmentKind; originalName: string; mimetype: string }, content: Uint8Array) {
    const fileName = `${input.id}-${safeFileName(input.originalName)}`;
    // Subpasta por organização: isola os arquivos e facilita permissões/retenção.
    const target = `${this.folderItemPath}:/${encodeURIComponent(ctx.organizationId)}/${encodeURIComponent(fileName)}`;
    const driveItemId = content.byteLength <= SIMPLE_UPLOAD_LIMIT
      ? await this.uploadSmall(target, content)
      : await this.uploadLarge(target, content);
    const record: AttachmentRecord = {
      ...input, organizationId: ctx.organizationId, size: content.byteLength,
      sha256: createHash('sha256').update(content).digest('hex'), createdAt: new Date().toISOString()
    };
    await this.table.exclusive(() => this.table.append({ ...record, driveItemId }));
    return record;
  }

  async getMetadata(ctx: ActorContext, id: string) {
    const row = (await rowsOf(this.table, ctx)).find(r => r.id === id);
    if (!row) return null;
    return {
      organizationId: row.organizationId, id: row.id, kind: row.kind as AttachmentKind, originalName: row.originalName,
      mimetype: row.mimetype, size: Number(row.size), sha256: row.sha256, createdAt: row.createdAt
    } satisfies AttachmentRecord;
  }

  async read(ctx: ActorContext, id: string) {
    const row = (await rowsOf(this.table, ctx)).find(r => r.id === id);
    if (!row) return null;
    return this.client.bytes('GET', `/me/drive/items/${encodeURIComponent(row.driveItemId)}/content`);
  }

  private async uploadSmall(target: string, content: Uint8Array): Promise<string> {
    const res = await this.client.bytes('PUT', `${target}:/content?@microsoft.graph.conflictBehavior=fail`, content, { 'Content-Type': 'application/octet-stream' });
    return (JSON.parse(new TextDecoder().decode(res)) as { id: string }).id;
  }

  private async uploadLarge(target: string, content: Uint8Array): Promise<string> {
    const session = await this.client.json<{ uploadUrl: string }>('POST', `${target}:/createUploadSession`, { item: { '@microsoft.graph.conflictBehavior': 'fail' } });
    let last: Uint8Array = new Uint8Array();
    for (let start = 0; start < content.byteLength; start += UPLOAD_CHUNK) {
      const end = Math.min(start + UPLOAD_CHUNK, content.byteLength);
      last = await this.client.bytes('PUT', session.uploadUrl, content.subarray(start, end), {
        'Content-Range': `bytes ${start}-${end - 1}/${content.byteLength}`
      });
    }
    return (JSON.parse(new TextDecoder().decode(last)) as { id: string }).id;
  }
}

export type OneDriveStorageOptions = {
  client: GraphClient;
  /** Caminho Graph da pasta de trabalho, ex.: /me/drive/items/{id} */
  workbookPath: string;
  /** Caminho Graph da pasta de imagens/anexos, ex.: /me/drive/items/{id} */
  attachmentsFolderPath: string;
};

export function createOneDriveRepositories(options: OneDriveStorageOptions) {
  const table = (name: keyof typeof TABLE_COLUMNS) => new ExcelTable(options.client, options.workbookPath, name, TABLE_COLUMNS[name]);
  return {
    contacts: new ExcelContactRepository(table('Contatos')),
    conversations: new ExcelConversationRepository(table('Conversas')),
    messages: new ExcelMessageRepository(table('Mensagens')),
    attachments: new OneDriveAttachmentStore(options.client, table('Anexos'), options.attachmentsFolderPath)
  };
}
