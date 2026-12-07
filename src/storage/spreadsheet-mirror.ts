// Cópia dos dados do CRM para as planilhas do OneDrive, em segundo plano.
//
// Nesta etapa os arquivos locais (data/) continuam sendo a fonte principal: o atendimento
// não espera o Power Automate e nada muda para quem usa o CRM. A cada intervalo o servidor
// entrega um retrato do que tem em memória; o espelho compara com o que já foi gravado e
// manda só o que é novo ou mudou.
//
// Garantias:
// - Um item só é marcado como copiado depois que o fluxo confirmou a gravação. Se o fluxo
//   falhar, o item continua pendente e volta no próximo ciclo (com espera crescente).
// - O registro do que já foi copiado fica em disco (planilhas-espelho.json), então reiniciar
//   o servidor não duplica linhas nem perde pendências.
// - Erros mostrados no status nunca incluem a URL do fluxo nem dados pessoais.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AttachmentStore, ContactRepository, ConversationRepository, MessageRepository } from '../persistence/repositories.js';
import { VersionConflictError, NotFoundError, type ActorContext, type AttachmentKind, type ConversationStatus } from '../persistence/types.js';

export type MirrorContact = { id: string; jid: string; phone: string; whatsappName: string; crmName: string; updatedAt: string };
export type MirrorMessage = { id: string; fromMe: boolean; text: string; attachmentId?: string | null };
export type MirrorConversation = {
  id: string; name: string; phone: string; lastMessage: string;
  status: ConversationStatus; assignedTo: string | null; assignedName: string | null; assignedAt: string | null;
  messages: MirrorMessage[];
};
export type MirrorAttachment = { id: string; kind: AttachmentKind; originalName: string; mimetype: string; filePath: string };
export type MirrorSnapshot = { contacts: MirrorContact[]; conversations: MirrorConversation[]; attachments: MirrorAttachment[] };

export type MirrorRepositories = {
  contacts: ContactRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  attachments: AttachmentStore;
};

export type MirrorStatus = {
  backend: 'planilhas';
  running: boolean;
  pending: { contacts: number; conversations: number; messages: number; attachments: number };
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
};

type MirrorState = {
  /** id → impressão digital do conteúdo copiado + versão na planilha */
  contacts: Record<string, { hash: string; version: string }>;
  conversations: Record<string, { hash: string; version: string }>;
  /** chaves `conversationId|messageId` já copiadas */
  messages: string[];
  /** ids de anexos já enviados */
  attachments: string[];
};

export type SpreadsheetMirrorOptions = {
  repositories: MirrorRepositories;
  organizationId: string;
  /** Arquivo onde o espelho guarda o que já copiou. */
  stateFile: string;
  snapshot: () => MirrorSnapshot;
  intervalMs?: number;
  /** Máximo de gravações por ciclo, para não monopolizar o fluxo. */
  batchSize?: number;
  now?: () => Date;
  readFile?: (filePath: string) => Uint8Array;
  log?: (message: string) => void;
};

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** Mensagem de erro segura: só o tipo e o texto de erros nossos, que não carregam URL nem dados. */
function safeError(error: unknown): string {
  if (error instanceof Error && ['FlowError', 'StorageUnavailableError', 'VersionConflictError', 'NotFoundError'].includes(error.name)) {
    return error.message;
  }
  if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT') return 'Arquivo de anexo não encontrado no disco.';
  return 'Falha inesperada ao copiar para as planilhas.';
}

export class SpreadsheetMirror {
  private state: MirrorState;
  private readonly ctx: ActorContext;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private readonly now: () => Date;
  private readonly readFile: (filePath: string) => Uint8Array;
  private readonly log: (message: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;
  private lastRunAt: string | null = null;
  private lastSuccessAt: string | null = null;
  private consecutiveFailures = 0;
  private lastError: string | null = null;
  private lastPending: MirrorStatus['pending'] = { contacts: 0, conversations: 0, messages: 0, attachments: 0 };
  /** Primeira vez que o espelho viu cada mensagem/conversa mudar (a hora local do CRM não tem data). */
  private readonly seenAt = new Map<string, string>();

  constructor(private readonly options: SpreadsheetMirrorOptions) {
    this.ctx = { organizationId: options.organizationId, actor: { id: 'sistema-planilhas', role: 'admin' } };
    this.intervalMs = options.intervalMs ?? 15_000;
    this.batchSize = options.batchSize ?? 50;
    this.now = options.now ?? (() => new Date());
    this.readFile = options.readFile ?? (filePath => fs.readFileSync(filePath));
    this.log = options.log ?? (message => console.log(message));
    this.state = this.loadState();
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(1_000);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  status(): MirrorStatus {
    return {
      backend: 'planilhas', running: !this.stopped, pending: { ...this.lastPending },
      lastRunAt: this.lastRunAt, lastSuccessAt: this.lastSuccessAt,
      consecutiveFailures: this.consecutiveFailures, lastError: this.lastError
    };
  }

  /**
   * Um ciclo de cópia. Devolve quantas gravações foram feitas. Para no primeiro erro:
   * o restante fica pendente para o próximo ciclo.
   */
  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    this.lastRunAt = this.now().toISOString();
    let written = 0;
    try {
      const jobs = this.plan(this.options.snapshot());
      for (const job of jobs.slice(0, this.batchSize)) {
        await job();
        written++;
        this.saveState();
      }
      this.lastPending = this.countPending(this.options.snapshot());
      this.consecutiveFailures = 0;
      this.lastError = null;
      this.lastSuccessAt = this.now().toISOString();
    } catch (error) {
      this.consecutiveFailures++;
      this.lastError = safeError(error);
      this.lastPending = this.countPending(this.options.snapshot());
      this.log(`[CRM][planilhas] Cópia pendente; nova tentativa em breve. Motivo: ${this.lastError}`);
    } finally {
      this.running = false;
    }
    return written;
  }

  private schedule(delayMs: number) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      await this.runOnce();
      // Espera crescente quando o fluxo está falhando: 15s, 30s, 60s... até 10 minutos.
      const backoff = this.consecutiveFailures ? Math.min(this.intervalMs * 2 ** this.consecutiveFailures, 600_000) : this.intervalMs;
      this.schedule(backoff);
    }, delayMs);
    this.timer.unref?.();
  }

  private stamp(key: string, hash: string): string {
    const marker = key + '#' + hash;
    let at = this.seenAt.get(marker);
    if (!at) { at = this.now().toISOString(); this.seenAt.set(marker, at); }
    return at;
  }

  private countPending(snapshot: MirrorSnapshot): MirrorStatus['pending'] {
    const doneMessages = new Set(this.state.messages);
    const doneAttachments = new Set(this.state.attachments);
    return {
      contacts: snapshot.contacts.filter(c => this.state.contacts[c.id]?.hash !== fingerprint(c)).length,
      conversations: snapshot.conversations.filter(c => this.state.conversations[c.id]?.hash !== fingerprint(this.conversationFields(c))).length,
      messages: snapshot.conversations.reduce((n, c) => n + c.messages.filter(m => !doneMessages.has(c.id + '|' + m.id)).length, 0),
      attachments: snapshot.attachments.filter(a => !doneAttachments.has(a.id)).length
    };
  }

  private conversationFields(c: MirrorConversation) {
    const { messages: _messages, ...fields } = c;
    return fields;
  }

  /** Lista de gravações necessárias, na ordem: anexos, contatos, conversas, mensagens. */
  private plan(snapshot: MirrorSnapshot): Array<() => Promise<void>> {
    const jobs: Array<() => Promise<void>> = [];
    const doneAttachments = new Set(this.state.attachments);
    for (const attachment of snapshot.attachments) {
      if (doneAttachments.has(attachment.id)) continue;
      jobs.push(() => this.copyAttachment(attachment));
    }
    for (const contact of snapshot.contacts) {
      const hash = fingerprint(contact);
      if (this.state.contacts[contact.id]?.hash === hash) continue;
      jobs.push(() => this.copyContact(contact, hash));
    }
    for (const conversation of snapshot.conversations) {
      const fields = this.conversationFields(conversation);
      const hash = fingerprint(fields);
      if (this.state.conversations[conversation.id]?.hash === hash) continue;
      jobs.push(() => this.copyConversation(conversation, hash));
    }
    const doneMessages = new Set(this.state.messages);
    for (const conversation of snapshot.conversations) {
      for (const message of conversation.messages) {
        const key = conversation.id + '|' + message.id;
        if (doneMessages.has(key)) continue;
        jobs.push(() => this.copyMessage(conversation.id, message, key));
      }
    }
    return jobs;
  }

  private async copyAttachment(attachment: MirrorAttachment) {
    const { attachments } = this.options.repositories;
    // Se o envio já aconteceu (ex.: servidor caiu antes de registrar), não envia de novo.
    if (!(await attachments.getMetadata(this.ctx, attachment.id))) {
      const content = this.readFile(attachment.filePath);
      await attachments.put(this.ctx, { id: attachment.id, kind: attachment.kind, originalName: attachment.originalName, mimetype: attachment.mimetype }, content);
    }
    this.state.attachments.push(attachment.id);
  }

  /** Grava com a versão conhecida; se a planilha tiver outra versão, relê e grava por cima (a fonte é o servidor). */
  private async saveLatest<T extends { version: string }>(
    known: string | undefined,
    get: () => Promise<T | null>,
    save: (expectedVersion?: string) => Promise<T>
  ): Promise<T> {
    try {
      return await save(known);
    } catch (error) {
      if (!(error instanceof VersionConflictError) && !(error instanceof NotFoundError)) throw error;
      const current = await get();
      return save(current?.version);
    }
  }

  private async copyContact(contact: MirrorContact, hash: string) {
    const repo = this.options.repositories.contacts;
    const saved = await this.saveLatest(
      this.state.contacts[contact.id]?.version,
      () => repo.get(this.ctx, contact.id),
      version => repo.save(this.ctx, {
        id: contact.id, phone: contact.phone, jid: contact.jid || null, whatsappName: contact.whatsappName,
        crmName: contact.crmName, consent: { granted: false, at: null, source: null }, updatedAt: contact.updatedAt
      }, version)
    );
    this.state.contacts[contact.id] = { hash, version: saved.version };
  }

  private async copyConversation(conversation: MirrorConversation, hash: string) {
    const repo = this.options.repositories.conversations;
    const saved = await this.saveLatest(
      this.state.conversations[conversation.id]?.version,
      () => repo.get(this.ctx, conversation.id),
      version => repo.save(this.ctx, {
        id: conversation.id, channel: 'whatsapp', contactId: conversation.phone || null, phone: conversation.phone,
        name: conversation.name, assignedTo: conversation.assignedTo, assignedName: conversation.assignedName,
        assignedAt: conversation.assignedAt, status: conversation.status, pipelineStage: null,
        lastMessagePreview: conversation.lastMessage, lastActivityAt: this.stamp('c:' + conversation.id, hash)
      }, version)
    );
    this.state.conversations[conversation.id] = { hash, version: saved.version };
  }

  private async copyMessage(conversationId: string, message: MirrorMessage, key: string) {
    await this.options.repositories.messages.append(this.ctx, {
      id: message.id, conversationId, externalId: message.id,
      direction: message.fromMe ? 'outbound' : 'inbound', text: message.text,
      attachmentId: message.attachmentId ?? null, status: message.fromMe ? 'sent' : 'received',
      createdAt: this.stamp('m:' + key, '')
    });
    this.state.messages.push(key);
  }

  private loadState(): MirrorState {
    const empty: MirrorState = { contacts: {}, conversations: {}, messages: [], attachments: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.options.stateFile, 'utf8'));
      return {
        contacts: raw?.contacts && typeof raw.contacts === 'object' ? raw.contacts : {},
        conversations: raw?.conversations && typeof raw.conversations === 'object' ? raw.conversations : {},
        messages: Array.isArray(raw?.messages) ? raw.messages.filter((v: unknown) => typeof v === 'string') : [],
        attachments: Array.isArray(raw?.attachments) ? raw.attachments.filter((v: unknown) => typeof v === 'string') : []
      };
    } catch {
      return empty;
    }
  }

  private saveState() {
    fs.mkdirSync(path.dirname(this.options.stateFile), { recursive: true });
    const temp = this.options.stateFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
    fs.renameSync(temp, this.options.stateFile);
  }
}
