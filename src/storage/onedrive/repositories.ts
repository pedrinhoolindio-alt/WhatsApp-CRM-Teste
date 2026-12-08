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
import { ExcelTable, rowKeyOf, type TableTransport } from './excel-table.js';
import type { FileTransport } from './power-automate.js';

/** Limite de caracteres de uma célula do Excel é 32.767; guardamos com folga. */
const MAX_CELL_TEXT = 32_000;

export const TABLE_COLUMNS = {
  Contatos: ['rowKey', 'organizationId', 'id', 'version', 'phone', 'jid', 'whatsappName', 'crmName', 'consentGranted', 'consentAt', 'consentSource', 'updatedAt'],
  Conversas: ['rowKey', 'organizationId', 'id', 'version', 'channel', 'contactId', 'phone', 'name', 'assignedTo', 'assignedName', 'assignedAt', 'status', 'pipelineStage', 'lastMessagePreview', 'lastActivityAt'],
  Mensagens: ['rowKey', 'organizationId', 'id', 'conversationId', 'externalId', 'direction', 'text', 'attachmentId', 'status', 'createdAt'],
  Anexos: ['rowKey', 'organizationId', 'id', 'kind', 'originalName', 'mimetype', 'size', 'sha256', 'createdAt', 'driveItemId']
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
    const key = rowKeyOf(ctx.organizationId, input.id);
    const existing = rows.find(row => row.rowKey === key);
    if (existing && expectedVersion === undefined) throw new VersionConflictError();
    if (!existing && expectedVersion !== undefined) throw new NotFoundError();
    if (existing && existing.version !== expectedVersion) throw new VersionConflictError();
    const record: Record<string, unknown> = { ...input, organizationId: ctx.organizationId, version: randomUUID() };
    if (existing) await table.update(record);
    else await table.append(record);
    return toRecord(Object.fromEntries(table.columns.map(name => [name, record[name] === null || record[name] === undefined ? '' : String(record[name])])));
  });
}

async function rowsOf(table: ExcelTable, ctx: ActorContext) {
  return (await table.readAll()).filter(row => row.organizationId === ctx.organizationId);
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
  async listAll(ctx: ActorContext) {
    // sort é estável: mensagens com o mesmo createdAt ficam na ordem em que foram gravadas.
    return (await rowsOf(this.table, ctx)).map(toMessage).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async updateStatus(ctx: ActorContext, externalId: string, status: MessageRecord['status']) {
    await this.table.exclusive(async () => {
      for (const row of await rowsOf(this.table, ctx)) {
        if (row.externalId === externalId) await this.table.update({ ...row, status });
      }
    });
  }
}

function toAttachment(row: Record<string, string>): AttachmentRecord {
  return {
    organizationId: row.organizationId, id: row.id, kind: row.kind as AttachmentKind, originalName: row.originalName,
    mimetype: row.mimetype, size: Number(row.size), sha256: row.sha256, createdAt: row.createdAt
  };
}

/** Nome fixo do arquivo de um anexo na pasta: o mesmo id sempre dá o mesmo nome. */
export function attachmentFileName(organizationId: string, id: string, originalName: string) {
  return `${safeFileName(organizationId)}--${safeFileName(id)}-${safeFileName(originalName)}`;
}

/** Nome de arquivo seguro para o OneDrive (sem caminhos nem caracteres proibidos). */
export function safeFileName(name: string): string {
  const cleaned = name.normalize('NFKC').replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().slice(0, 120);
  return cleaned || 'arquivo';
}

/** Já existe outro conteúdo com o mesmo id de anexo; precisa de conferência humana. */
export class AttachmentConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentConflictError';
  }
}

export class OneDriveAttachmentStore implements AttachmentStore {
  constructor(private readonly files: FileTransport, private readonly table: ExcelTable) {}

  /**
   * Idempotente pelo id do anexo, mesmo se o processo cair no meio:
   * 1. se a linha Anexos já existe, não envia de novo (e confere que é o mesmo conteúdo);
   * 2. o nome do arquivo na pasta é fixo para o id; antes de enviar, procura esse nome.
   *    Se o envio anterior chegou ao OneDrive mas a linha não foi gravada, reaproveita o
   *    arquivo em vez de criar outro;
   * 3. só então grava a linha com o identificador do arquivo.
   */
  async put(ctx: ActorContext, input: { id: string; kind: AttachmentKind; originalName: string; mimetype: string }, content: Uint8Array) {
    // Prefixo da organização no nome: separa os arquivos de cada organização na pasta.
    const fileName = attachmentFileName(ctx.organizationId, input.id, input.originalName);
    const sha256 = createHash('sha256').update(content).digest('hex');
    return this.table.exclusive(async () => {
      const existing = (await rowsOf(this.table, ctx)).find(r => r.id === input.id);
      if (existing) {
        if (existing.sha256 !== sha256) throw new AttachmentConflictError('A planilha já tem um anexo com este id e conteúdo diferente.');
        return toAttachment(existing);
      }
      const found = await this.files.find(fileName);
      if (found && found.size !== content.byteLength) {
        throw new AttachmentConflictError('Já existe na pasta Anexos um arquivo com o nome deste anexo e tamanho diferente.');
      }
      const driveItemId = found ? found.id : await this.files.upload(fileName, content);
      const record: AttachmentRecord = {
        ...input, organizationId: ctx.organizationId, size: content.byteLength, sha256, createdAt: new Date().toISOString()
      };
      await this.table.append({ ...record, driveItemId });
      return record;
    });
  }

  async getMetadata(ctx: ActorContext, id: string) {
    const row = (await rowsOf(this.table, ctx)).find(r => r.id === id);
    return row ? toAttachment(row) : null;
  }

  async read(ctx: ActorContext, id: string) {
    const row = (await rowsOf(this.table, ctx)).find(r => r.id === id);
    if (!row) return null;
    const data = await this.files.download(row.driveItemId);
    // Confere integridade: o arquivo devolvido precisa ter o mesmo hash gravado.
    if (createHash('sha256').update(data).digest('hex') !== row.sha256) throw new Error('Anexo corrompido ou alterado fora do CRM.');
    return data;
  }
}

export type OneDriveStorageOptions = {
  tables: TableTransport;
  files: FileTransport;
};

export function createOneDriveRepositories(options: OneDriveStorageOptions) {
  const table = (name: keyof typeof TABLE_COLUMNS) => new ExcelTable(options.tables, name, TABLE_COLUMNS[name]);
  return {
    contacts: new ExcelContactRepository(table('Contatos')),
    conversations: new ExcelConversationRepository(table('Conversas')),
    messages: new ExcelMessageRepository(table('Mensagens')),
    attachments: new OneDriveAttachmentStore(options.files, table('Anexos'))
  };
}
