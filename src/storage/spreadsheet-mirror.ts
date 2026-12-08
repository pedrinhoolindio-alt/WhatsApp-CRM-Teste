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
// - Se esse registro sumir ou estiver corrompido, o espelho NÃO presume que a planilha está
//   vazia: guarda o arquivo ruim para análise, relê a planilha e adota o que já está lá
//   (reconciliação) antes de gravar qualquer coisa.
// - Toda gravação é idempotente pelo id: contato e conversa por versão, mensagem por
//   (conversa, id externo), anexo por nome fixo de arquivo + linha Anexos.
// - Só um processo por pasta de dados copia (trava planilhas-espelho.lock).
// - Erros mostrados no status nunca incluem a URL do fluxo nem dados pessoais.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AttachmentStore, ContactRepository, ConversationRepository, MessageRepository } from '../persistence/repositories.js';
import { VersionConflictError, NotFoundError, type ActorContext, type AttachmentKind, type ConversationStatus, type Page, type PageRequest } from '../persistence/types.js';
import { FlowActionMissingError } from './onedrive/power-automate.js';
import { AttachmentConflictError } from './onedrive/repositories.js';

export type MirrorContact = { id: string; jid: string; phone: string; whatsappName: string; crmName: string; updatedAt: string };
export type MirrorMessage = { id: string; fromMe: boolean; text: string; attachmentId?: string | null; at?: string | null };
export type MirrorConversation = {
  id: string; name: string; phone: string; lastMessage: string;
  status: ConversationStatus; assignedTo: string | null; assignedName: string | null; assignedAt: string | null;
  messages: MirrorMessage[];
};
export type MirrorAttachment = { id: string; kind: AttachmentKind; originalName: string; mimetype: string; filePath: string; sha256?: string };

/** F1.6: arquivo local diferente do hash do índice; não é copiado para o OneDrive. */
export class LocalAttachmentIntegrityError extends Error {
  constructor(message: string) { super(message); this.name = 'LocalAttachmentIntegrityError'; }
}
export type MirrorSnapshot = { contacts: MirrorContact[]; conversations: MirrorConversation[]; attachments: MirrorAttachment[] };

export type MirrorRepositories = {
  contacts: ContactRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  attachments: AttachmentStore;
};

/**
 * Situação do registro local do que já foi copiado:
 * - ok: lido normalmente;
 * - novo: não existia (primeira execução ou arquivo apagado) → reconcilia com a planilha;
 * - corrompido: ilegível; foi guardado como .corrompido-<data> → reconcilia com a planilha.
 */
export type CheckpointState = 'ok' | 'novo' | 'corrompido';

export type MirrorStatus = {
  backend: 'planilhas';
  running: boolean;
  /** Pendências calculadas pelo registro local (não é uma contagem lida da planilha). */
  pending: { contacts: number; conversations: number; messages: number; attachments: number };
  checkpoint: CheckpointState;
  /** Quando o registro local foi conferido com a planilha pela última vez (null = nunca nesta execução). */
  reconciledAt: string | null;
  /** Problemas que precisam de alguém (ex.: fluxo sem a ação find, anexo em conflito). */
  attention: string[];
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
  /** Trava de processo único. Padrão: stateFile com extensão .lock. */
  lockFile?: string;
  /** Identificação deste processo na trava (testes). */
  processId?: number;
  isProcessAlive?: (pid: number) => boolean;
  /** Máximo de gravações por ciclo, para não monopolizar o fluxo. */
  batchSize?: number;
  now?: () => Date;
  readFile?: (filePath: string) => Uint8Array;
  log?: (message: string) => void;
};

/** Aceita só data ISO completa e válida (o espelho não grava texto livre como horário). */
function isIsoInstant(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

/** Mensagem de erro segura: só o tipo e o texto de erros nossos, que não carregam URL nem dados. */
function safeError(error: unknown): string {
  if (error instanceof Error && ['FlowError', 'StorageUnavailableError', 'VersionConflictError', 'NotFoundError', 'FlowActionMissingError', 'AttachmentConflictError', 'MirrorLockError'].includes(error.name)) {
    return error.message;
  }
  if (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT') return 'Arquivo de anexo não encontrado no disco.';
  return 'Falha inesperada ao copiar para as planilhas.';
}

/** Outro processo já está copiando para as planilhas a partir desta pasta de dados. */
export class MirrorLockError extends Error {
  constructor() {
    super('Outro processo do CRM já está copiando para as planilhas (trava planilhas-espelho.lock). Só uma instância pode gravar.');
    this.name = 'MirrorLockError';
  }
}

type Job = { kind: 'attachment' | 'contact' | 'conversation' | 'message'; id: string; run: () => Promise<void> };

async function listAll<T>(fetchPage: (page: PageRequest) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await fetchPage({ limit: 500, cursor: cursor ?? undefined });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export class SpreadsheetMirror {
  private state: MirrorState;
  private checkpoint: CheckpointState;
  private needsReconcile: boolean;
  private reconciledAt: string | null = null;
  /** Anexos que não serão tentados de novo até reiniciar (conflito que precisa de gente). */
  private readonly heldAttachments = new Map<string, string>();
  private attachmentsBlocked: string | null = null;
  private readonly lockFile: string;
  private hasLock = false;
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
    this.lockFile = options.lockFile ?? options.stateFile.replace(/\.json$/, '') + '.lock';
    const loaded = this.loadState();
    this.state = loaded.state;
    this.checkpoint = loaded.checkpoint;
    this.needsReconcile = loaded.checkpoint !== 'ok';
  }

  /** Começa a copiar em segundo plano. Recusa se outro processo vivo tiver a trava. */
  start() {
    if (!this.stopped) return;
    try {
      this.acquireLock();
    } catch (error) {
      this.lastError = safeError(error);
      this.log(`[CRM][planilhas] Espelho NÃO iniciado: ${this.lastError}`);
      return;
    }
    this.stopped = false;
    this.schedule(1_000);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.releaseLock();
  }

  status(): MirrorStatus {
    const attention = [...new Set([...(this.attachmentsBlocked ? [this.attachmentsBlocked] : []), ...this.heldAttachments.values()])];
    return {
      backend: 'planilhas', running: !this.stopped, pending: { ...this.lastPending },
      checkpoint: this.checkpoint, reconciledAt: this.reconciledAt, attention,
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
      if (this.needsReconcile) {
        await this.reconcile(this.options.snapshot());
        this.needsReconcile = false;
        this.saveState();
      }
      this.attachmentsBlocked = null;
      let skipAttachments = false;
      const jobs = this.plan(this.options.snapshot());
      for (const job of jobs) {
        if (written >= this.batchSize) break;
        if (job.kind === 'attachment' && skipAttachments) continue;
        try {
          await job.run();
        } catch (error) {
          // Problemas que só afetam anexos não seguram contatos, conversas e mensagens.
          if (error instanceof FlowActionMissingError) {
            this.attachmentsBlocked = safeError(error);
            skipAttachments = true;
            continue;
          }
          if (error instanceof LocalAttachmentIntegrityError) {
            this.heldAttachments.set(job.id, `Anexo ${job.id}: ${error.message} Restaure o arquivo do backup; a cópia no OneDrive não foi alterada.`);
            continue;
          }
          if (error instanceof AttachmentConflictError) {
            this.heldAttachments.set(job.id, `Anexo ${job.id}: ${safeError(error)} Confira à mão; nada foi sobrescrito.`);
            continue;
          }
          throw error;
        }
        written++;
        this.saveState();
      }
      this.lastPending = this.countPending(this.options.snapshot());
      this.consecutiveFailures = 0;
      this.lastError = this.attachmentsBlocked;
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

  /**
   * Confere o registro local com a planilha quando ele não é confiável (sumiu ou corrompeu).
   * Adota o que já está gravado: versões de contatos e conversas (e marca como copiado o que
   * já está igual), mensagens já presentes e anexos já registrados. Nada é gravado aqui.
   */
  private async reconcile(snapshot: MirrorSnapshot) {
    const { contacts, conversations, messages, attachments } = this.options.repositories;
    const localContacts = new Map(snapshot.contacts.map(c => [c.id, c]));
    for (const remote of await listAll(page => contacts.list(this.ctx, page))) {
      const local = localContacts.get(remote.id);
      if (!local) continue;
      const same = remote.phone === local.phone && (remote.jid ?? '') === (local.jid || '') && remote.whatsappName === local.whatsappName
        && remote.crmName === local.crmName && remote.updatedAt === local.updatedAt;
      this.state.contacts[remote.id] = { hash: same ? fingerprint(local) : '', version: remote.version };
    }
    const localConversations = new Map(snapshot.conversations.map(c => [c.id, c]));
    const remoteConversations = await listAll(page => conversations.list(this.ctx, {}, page));
    for (const remote of remoteConversations) {
      const local = localConversations.get(remote.id);
      if (!local) continue;
      const same = remote.name === local.name && remote.phone === local.phone && remote.status === local.status
        && remote.assignedTo === local.assignedTo && remote.assignedName === local.assignedName && remote.assignedAt === local.assignedAt
        && remote.lastMessagePreview === local.lastMessage.slice(0, 500);
      this.state.conversations[remote.id] = { hash: same ? fingerprint(this.conversationFields(local)) : '', version: remote.version };
    }
    const done = new Set(this.state.messages);
    for (const conversation of snapshot.conversations) {
      if (!conversation.messages.length || !remoteConversations.some(r => r.id === conversation.id)) continue;
      for (const remote of await listAll(page => messages.listByConversation(this.ctx, conversation.id, page))) {
        done.add(conversation.id + '|' + remote.externalId);
      }
    }
    this.state.messages = [...done];
    const doneAttachments = new Set(this.state.attachments);
    for (const attachment of snapshot.attachments) {
      if (!doneAttachments.has(attachment.id) && (await attachments.getMetadata(this.ctx, attachment.id))) doneAttachments.add(attachment.id);
    }
    this.state.attachments = [...doneAttachments];
    this.reconciledAt = this.now().toISOString();
    this.log(`[CRM][planilhas] Registro local ${this.checkpoint === 'corrompido' ? 'corrompido' : 'ausente'}: conferido com a planilha antes de gravar.`);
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
  private plan(snapshot: MirrorSnapshot): Job[] {
    const jobs: Job[] = [];
    const doneAttachments = new Set(this.state.attachments);
    for (const attachment of snapshot.attachments) {
      if (doneAttachments.has(attachment.id) || this.heldAttachments.has(attachment.id)) continue;
      jobs.push({ kind: 'attachment', id: attachment.id, run: () => this.copyAttachment(attachment) });
    }
    for (const contact of snapshot.contacts) {
      const hash = fingerprint(contact);
      if (this.state.contacts[contact.id]?.hash === hash) continue;
      jobs.push({ kind: 'contact', id: contact.id, run: () => this.copyContact(contact, hash) });
    }
    for (const conversation of snapshot.conversations) {
      const fields = this.conversationFields(conversation);
      const hash = fingerprint(fields);
      if (this.state.conversations[conversation.id]?.hash === hash) continue;
      jobs.push({ kind: 'conversation', id: conversation.id, run: () => this.copyConversation(conversation, hash) });
    }
    const doneMessages = new Set(this.state.messages);
    for (const conversation of snapshot.conversations) {
      for (const message of conversation.messages) {
        const key = conversation.id + '|' + message.id;
        if (doneMessages.has(key)) continue;
        jobs.push({ kind: 'message', id: key, run: () => this.copyMessage(conversation.id, message, key) });
      }
    }
    return jobs;
  }

  private async copyAttachment(attachment: MirrorAttachment) {
    // put() é idempotente: não duplica arquivo nem linha se uma tentativa anterior caiu no meio.
    const content = this.readFile(attachment.filePath);
    // F1.6: um arquivo local danificado nunca substitui a cópia boa que possa existir no OneDrive.
    if (attachment.sha256 && createHash('sha256').update(content).digest('hex') !== attachment.sha256) {
      throw new LocalAttachmentIntegrityError('o arquivo local não confere com o hash registrado.');
    }
    await this.options.repositories.attachments.put(
      this.ctx, { id: attachment.id, kind: attachment.kind, originalName: attachment.originalName, mimetype: attachment.mimetype }, content
    );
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
      // F1.6: horário real da mensagem quando conhecido; senão, o momento da cópia (como antes).
      createdAt: isIsoInstant(message.at) ? message.at : this.stamp('m:' + key, '')
    });
    this.state.messages.push(key);
  }

  private loadState(): { state: MirrorState; checkpoint: CheckpointState } {
    const empty: MirrorState = { contacts: {}, conversations: {}, messages: [], attachments: [] };
    let text: string;
    try {
      text = fs.readFileSync(this.options.stateFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: empty, checkpoint: 'novo' };
      throw error;
    }
    try {
      const raw = JSON.parse(text);
      const valid = raw && typeof raw === 'object' && raw.contacts && typeof raw.contacts === 'object'
        && raw.conversations && typeof raw.conversations === 'object' && Array.isArray(raw.messages) && Array.isArray(raw.attachments);
      if (!valid) throw new Error('formato inválido');
      return {
        checkpoint: 'ok',
        state: {
          contacts: raw.contacts, conversations: raw.conversations,
          messages: raw.messages.filter((v: unknown) => typeof v === 'string'),
          attachments: raw.attachments.filter((v: unknown) => typeof v === 'string')
        }
      };
    } catch {
      // Não apaga nem sobrescreve: guarda o arquivo ruim ao lado, para análise.
      const quarantine = `${this.options.stateFile}.corrompido-${this.now().toISOString().replace(/[:.]/g, '-')}`;
      fs.renameSync(this.options.stateFile, quarantine);
      this.log(`[CRM][planilhas] Registro local ilegível guardado em ${path.basename(quarantine)}; será refeito a partir da planilha.`);
      return { state: empty, checkpoint: 'corrompido' };
    }
  }

  private saveState() {
    fs.mkdirSync(path.dirname(this.options.stateFile), { recursive: true });
    const temp = this.options.stateFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
    fs.renameSync(temp, this.options.stateFile);
  }

  private acquireLock() {
    const pid = this.options.processId ?? process.pid;
    const alive = this.options.isProcessAlive ?? ((other: number) => {
      try { process.kill(other, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
    });
    fs.mkdirSync(path.dirname(this.lockFile), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fs.writeFileSync(this.lockFile, JSON.stringify({ pid, startedAt: this.now().toISOString() }), { flag: 'wx', mode: 0o600 });
        this.hasLock = true;
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      let holder: number | null = null;
      try { holder = Number(JSON.parse(fs.readFileSync(this.lockFile, 'utf8')).pid); } catch { /* trava ilegível: tratada como abandonada */ }
      if (holder && holder !== pid && alive(holder)) throw new MirrorLockError();
      fs.rmSync(this.lockFile, { force: true }); // trava abandonada por processo que já morreu
    }
    throw new MirrorLockError();
  }

  private releaseLock() {
    if (!this.hasLock) return;
    this.hasLock = false;
    fs.rmSync(this.lockFile, { force: true });
  }
}
