// Leitura das planilhas na partida do servidor (P-B / achado S3).
//
// Conversas e mensagens ainda vivem só em memória no servidor. Com o espelho ligado, o
// histórico fica guardado nas planilhas, mas reiniciar o CRM mostrava a lista vazia até
// chegarem mensagens novas. Este módulo lê as tabelas Conversas e Mensagens UMA vez na
// partida e devolve o histórico para o servidor remontar a lista.
//
// Regras:
// - Só lê. Nada é gravado na planilha aqui (quem grava continua sendo o espelho).
// - Tudo que chegou depois da partida (WhatsApp já conectado) tem prioridade: a leitura
//   só ACRESCENTA o que falta, nunca troca nome, prévia ou mensagens que já estão em memória.
// - Falha ou demora do fluxo não impede o CRM de funcionar: o servidor segue com o que tem
//   e o status mostra o motivo (sem URL do fluxo nem dados pessoais).
// - Mensagem sem conversa correspondente na planilha é ignorada e contada no status.
import type { ConversationRepository, MessageRepository } from '../persistence/repositories.js';
import type { ActorContext, ConversationRecord, ConversationStatus, MessageRecord, Page, PageRequest } from '../persistence/types.js';

export type RestoredMessage = { id: string; fromMe: boolean; text: string; createdAt: string; attachmentId: string | null };
export type RestoredConversation = {
  id: string; name: string; phone: string; lastMessage: string; lastActivityAt: string;
  status: ConversationStatus; assignedTo: string | null; assignedName: string | null; assignedAt: string | null;
  messages: RestoredMessage[];
};

export type RestoreResult = {
  conversations: RestoredConversation[];
  /** Mensagens da planilha cuja conversa não está na tabela Conversas (não exibidas). */
  orphanMessages: number;
  /** A organização já tem perto do máximo de linhas que o fluxo devolve (5.000, achado S11). */
  nearRowLimit: boolean;
};

export type RestoreStatus = {
  state: 'desligado' | 'lendo' | 'ok' | 'falhou';
  startedAt: string | null;
  finishedAt: string | null;
  conversations: number;
  messages: number;
  orphanMessages: number;
  /** Avisos para quem administra (ex.: perto do limite de linhas do fluxo). */
  attention: string[];
  lastError: string | null;
};

/** O fluxo devolve no máximo 5.000 linhas por tabela; avisamos com folga. */
export const ROW_LIMIT_WARNING = 4_500;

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

const byActivity = (a: ConversationRecord, b: ConversationRecord) => a.lastActivityAt.localeCompare(b.lastActivityAt);

/**
 * Lê conversas e mensagens da organização. Duas leituras de tabela no total (a de
 * conversas pode paginar dentro do mesmo resultado). Conversas saem da mais antiga para a
 * mais recente; mensagens de cada conversa, na ordem em que foram gravadas.
 */
export async function readHistoryFromSpreadsheets(
  repositories: { conversations: ConversationRepository; messages: MessageRepository },
  organizationId: string
): Promise<RestoreResult> {
  const ctx: ActorContext = { organizationId, actor: { id: 'sistema-planilhas', role: 'admin' } };
  const conversationRows = (await listAll(page => repositories.conversations.list(ctx, {}, page))).sort(byActivity);
  const messageRows: MessageRecord[] = await repositories.messages.listAll(ctx);

  const grouped = new Map<string, RestoredMessage[]>();
  const seen = new Set<string>();
  for (const row of conversationRows) grouped.set(row.id, []);
  let orphanMessages = 0;
  for (const row of messageRows) {
    const list = grouped.get(row.conversationId);
    if (!list) { orphanMessages++; continue; }
    // A planilha é idempotente por (conversa, id externo); a conferência aqui só protege
    // contra linha duplicada colada à mão.
    const key = row.conversationId + '|' + row.externalId;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ id: row.externalId, fromMe: row.direction === 'outbound', text: row.text, createdAt: row.createdAt, attachmentId: row.attachmentId });
  }
  for (const [id, list] of grouped) grouped.set(id, sortByTime(list, m => m.createdAt));

  return {
    conversations: conversationRows.map(row => ({
      id: row.id, name: row.name, phone: row.phone, lastMessage: row.lastMessagePreview,
      lastActivityAt: row.lastActivityAt, status: row.status,
      assignedTo: row.assignedTo, assignedName: row.assignedName, assignedAt: row.assignedAt,
      messages: grouped.get(row.id) ?? []
    })),
    orphanMessages,
    nearRowLimit: conversationRows.length >= ROW_LIMIT_WARNING || messageRows.length >= ROW_LIMIT_WARNING
  };
}

type ConversationLike<M extends { id: string }> = { id: string; messages: M[] };

/**
 * F1.6: ordena pelo horário, de forma estável e determinística (empate mantém a ordem recebida).
 * Item sem horário válido (histórico antigo) não impede a ordenação dos demais: ele herda o
 * horário do item com horário que o precede na lista recebida e continua logo depois dele;
 * sem nenhum antes, fica no início. Assim nada ganha uma posição inventada e as mensagens
 * com horário são encaixadas pelo horário mesmo com legado no meio.
 */
export function sortByTime<T>(items: T[], timeOf: (item: T) => string | undefined | null): T[] {
  let anchor = Number.NEGATIVE_INFINITY;
  const keyed = items.map((item, index) => {
    const value = timeOf(item);
    const time = typeof value === 'string' ? Date.parse(value) : NaN;
    if (Number.isFinite(time)) anchor = time;
    return { item, index, t: anchor };
  });
  return keyed.sort((a, b) => (a.t === b.t ? a.index - b.index : a.t < b.t ? -1 : 1)).map(entry => entry.item);
}

/**
 * Junta o histórico lido com o que já está em memória.
 * - Conversa que já existe: mantém tudo que está em memória (a versão em memória vence) e
 *   acrescenta as mensagens da planilha que ainda não estão lá (pelo id). As da planilha
 *   entram antes e, com `timeOf`, a lista final é ordenada por `sortByTime` (F1.6): quem tem
 *   horário vai para a posição do horário; quem não tem fica logo depois da anterior.
 * - Conversa nova: entra antes das que já existem, da mais antiga para a mais recente,
 *   para que as conversas que chegaram depois da partida continuem no fim da lista.
 * Altera `current` no lugar (o servidor guarda as conversas num Map constante).
 */
export function mergeRestoredHistory<M extends { id: string }, C extends ConversationLike<M>>(
  current: Map<string, C>,
  restored: RestoredConversation[],
  toConversation: (conversation: RestoredConversation, messages: M[]) => C,
  toMessage: (message: RestoredMessage) => M,
  timeOf?: (message: M) => string | undefined | null
): { conversationsAdded: number; messagesAdded: number } {
  let conversationsAdded = 0;
  let messagesAdded = 0;
  const added: Array<[string, C]> = [];
  for (const conversation of restored) {
    const existing = current.get(conversation.id);
    if (existing) {
      const known = new Set(existing.messages.map(m => m.id));
      const missing = conversation.messages.filter(m => !known.has(m.id)).map(toMessage);
      if (missing.length) {
        const merged = [...missing, ...existing.messages];
        // F1.6: mensagens que chegaram durante a restauração ficam na posição do seu horário.
        existing.messages = timeOf ? sortByTime(merged, timeOf) : merged;
        messagesAdded += missing.length;
      }
      continue;
    }
    const messages = conversation.messages.map(toMessage);
    added.push([conversation.id, toConversation(conversation, messages)]);
    conversationsAdded++;
    messagesAdded += messages.length;
  }
  if (added.length) {
    const after = [...current.entries()];
    current.clear();
    for (const [id, conversation] of [...added, ...after]) current.set(id, conversation);
  }
  return { conversationsAdded, messagesAdded };
}

export type RestoredAssignment = Pick<RestoredConversation, 'assignedTo' | 'assignedName' | 'assignedAt' | 'status'>;

/**
 * Atribuição e status da planilha entram só para conversas que o arquivo local não conhece
 * (ex.: pasta data/ perdida). Se o arquivo local tem a conversa, ele vence, mesmo que a
 * planilha diga outra coisa. Conversa na fila sem responsável não cria entrada.
 * Altera `local` no lugar e devolve quantas entradas foram acrescentadas.
 */
export function restoreMissingAssignments(local: Map<string, RestoredAssignment>, restored: RestoredConversation[]): number {
  let added = 0;
  for (const conversation of restored) {
    if (local.has(conversation.id)) continue;
    if (!conversation.assignedTo && conversation.status === 'queue') continue;
    local.set(conversation.id, {
      assignedTo: conversation.assignedTo, assignedName: conversation.assignedName,
      assignedAt: conversation.assignedAt, status: conversation.status
    });
    added++;
  }
  return added;
}

/** Executa uma promessa com prazo; a partida do servidor não fica presa ao fluxo. */
export function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RestoreTimeoutError(message)), ms);
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export class RestoreTimeoutError extends Error {
  constructor(message: string) { super(message); this.name = 'RestoreTimeoutError'; }
}

/** Mensagem segura para o status: só textos nossos, que não carregam URL nem dados pessoais. */
export function safeRestoreError(error: unknown): string {
  if (error instanceof Error && ['FlowError', 'StorageUnavailableError', 'RestoreTimeoutError'].includes(error.name)) return error.message;
  return 'Falha inesperada ao ler as planilhas.';
}

export function initialRestoreStatus(enabled: boolean): RestoreStatus {
  return {
    state: enabled ? 'lendo' : 'desligado', startedAt: null, finishedAt: null,
    conversations: 0, messages: 0, orphanMessages: 0, attention: [], lastError: null
  };
}

export type StartupRestoreOptions = {
  read: () => Promise<RestoreResult>;
  /** Junta o resultado com a memória do servidor; devolve o que foi acrescentado. */
  apply: (result: RestoreResult) => { conversationsAdded: number; messagesAdded: number };
  status: RestoreStatus;
  /** Prazo de cada tentativa. Padrão: 60 s. */
  timeoutMs?: number;
  /** Esperas entre tentativas. Padrão: 5 s e 15 s (3 tentativas no total). */
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  log?: (message: string) => void;
};

/**
 * Lê as planilhas na partida, com prazo e poucas tentativas. Nunca lança: o resultado
 * (ou o motivo da falha) fica em `status`, que a rota /api/storage/status mostra.
 */
export async function runStartupRestore(options: StartupRestoreOptions): Promise<void> {
  const { status } = options;
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms).unref?.()));
  const log = options.log ?? (message => console.log(message));
  const delays = options.retryDelaysMs ?? [5_000, 15_000];
  status.state = 'lendo';
  status.startedAt = now().toISOString();
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await withTimeout(options.read(), options.timeoutMs ?? 60_000, 'As planilhas demoraram demais para responder.');
      const applied = options.apply(result);
      status.state = 'ok';
      status.conversations = applied.conversationsAdded;
      status.messages = applied.messagesAdded;
      status.orphanMessages = result.orphanMessages;
      status.attention = [];
      if (result.nearRowLimit) status.attention.push('As planilhas estão perto do limite de 5.000 linhas que o fluxo consegue ler. Acima disso parte do histórico não volta na partida.');
      if (result.orphanMessages) status.attention.push(`${result.orphanMessages} mensagem(ns) da planilha sem conversa correspondente não foram exibidas.`);
      status.lastError = null;
      status.finishedAt = now().toISOString();
      log(`[CRM][planilhas] Histórico lido das planilhas: ${applied.conversationsAdded} conversa(s) e ${applied.messagesAdded} mensagem(ns) acrescentadas.`);
      return;
    } catch (error) {
      status.lastError = safeRestoreError(error);
      if (attempt >= delays.length) {
        status.state = 'falhou';
        status.finishedAt = now().toISOString();
        log(`[CRM][planilhas] Não foi possível ler o histórico das planilhas; o CRM segue só com as conversas novas. Motivo: ${status.lastError}`);
        return;
      }
      log(`[CRM][planilhas] Leitura do histórico falhou; nova tentativa em ${delays[attempt] / 1000}s. Motivo: ${status.lastError}`);
      await sleep(delays[attempt]);
    }
  }
}
