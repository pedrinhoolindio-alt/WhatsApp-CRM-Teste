// F1.8 (ADR-002, seção 8): migração assistida do Kanban antigo, que ficava só no navegador
// (localStorage, chave conversacrm-kanban-v1, formato { "<telefone>": "<etapa>" }).
//
// Regras (puras, usadas pelo servidor e pela tela):
// - cada cartão local é casado com uma conversa pelo telefone normalizado (só dígitos, de 10
//   a 15) e só quando há exatamente uma conversa com aquele número;
// - ficam de fora, para decisão manual: cartão sem telefone válido, telefone que casa com
//   mais de uma conversa (ou que aparece em mais de um cartão) e telefone sem conversa;
// - o quadro antigo nunca guardou `movedAt`: pela seção 8, cartão sem `movedAt` não
//   sobrescreve nada e só aparece como sugestão. Aplicar uma sugestão é uma escolha do
//   proprietário, cartão a cartão, pela mesma rota de status (regras, versão e auditoria).

export const LEGACY_KANBAN_KEY = 'conversacrm-kanban-v1';
export const LEGACY_STAGES = ['novo', 'andamento', 'aguardando', 'finalizado'] as const;
export type LegacyStage = (typeof LEGACY_STAGES)[number];
export type ServerStatus = 'queue' | 'in_progress' | 'waiting' | 'closed';

const STATUS_OF: Record<LegacyStage, ServerStatus> = { novo: 'queue', andamento: 'in_progress', aguardando: 'waiting', finalizado: 'closed' };
const STAGE_OF: Record<ServerStatus, LegacyStage> = { queue: 'novo', in_progress: 'andamento', waiting: 'aguardando', closed: 'finalizado' };

/** Limites do quadro enviado ao servidor (o antigo nunca passou de algumas centenas). */
export const MAX_LEGACY_CARDS = 5000;
export const MAX_LEGACY_KEY = 64;
export const MAX_LEGACY_VALUE = 32;

export type LegacyBoard = Record<string, string>;

export type MigrationOutcome =
  /** Mesma etapa no quadro e no servidor: nada a fazer. */
  | 'same'
  /** Etapa diferente: sugestão, só aplicada se o proprietário escolher. */
  | 'suggestion'
  /** Chave sem telefone válido (10 a 15 dígitos). */
  | 'no_phone'
  /** Telefone casa com mais de uma conversa, ou aparece em mais de um cartão. */
  | 'ambiguous'
  /** Nenhuma conversa com esse telefone (por exemplo, número trocado depois do cartão). */
  | 'not_found'
  /** Etapa que o quadro antigo não conhecia. */
  | 'invalid_stage';

export type MigrationItem = {
  key: string;
  localStage: string;
  outcome: MigrationOutcome;
  conversationId?: string;
  name?: string;
  serverStage?: LegacyStage;
  statusVersion?: number;
  statusChangedAt?: string | null;
};

export type MigrationConversation = {
  id: string;
  phone?: string | null;
  name?: string | null;
  status?: ServerStatus | null;
  statusVersion?: number;
  statusChangedAt?: string | null;
};

export function isLegacyStage(value: unknown): value is LegacyStage {
  return typeof value === 'string' && (LEGACY_STAGES as readonly string[]).includes(value);
}

export function statusOfLegacyStage(stage: LegacyStage): ServerStatus {
  return STATUS_OF[stage];
}

/** Só dígitos, de 10 a 15; fora disso null. */
export function normalizeLegacyPhone(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/\D/g, '');
  return /^\d{10,15}$/.test(digits) ? digits : null;
}

/**
 * Quadro bem formado: objeto simples, chaves e valores texto dentro dos limites.
 * Devolve null se não for (o servidor responde 400; a tela trata como quadro ilegível).
 */
export function validateLegacyBoard(value: unknown): LegacyBoard | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_LEGACY_CARDS) return null;
  const board: LegacyBoard = {};
  for (const [key, stage] of entries) {
    if (typeof stage !== 'string' || key.length > MAX_LEGACY_KEY || stage.length > MAX_LEGACY_VALUE) return null;
    board[key] = stage;
  }
  return board;
}

/** Lê o texto guardado no navegador. Ausente ou vazio = null; ilegível = 'invalid'. */
export function parseLegacyBoard(raw: string | null | undefined): LegacyBoard | null | 'invalid' {
  if (raw === null || raw === undefined || raw === '') return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return 'invalid'; }
  const board = validateLegacyBoard(parsed);
  if (!board) return 'invalid';
  return Object.keys(board).length ? board : null;
}

/** Forma canônica (chaves em ordem) para o hash: o mesmo quadro sempre dá o mesmo texto. */
export function canonicalLegacyBoard(board: LegacyBoard): string {
  return JSON.stringify(Object.keys(board).sort().map(key => [key, board[key]]));
}

/** Compara o quadro antigo com as conversas do servidor, cartão a cartão, em ordem de chave. */
export function planLegacyMigration(board: LegacyBoard, conversations: MigrationConversation[]): MigrationItem[] {
  const byPhone = new Map<string, MigrationConversation[]>();
  for (const conversation of conversations) {
    const phone = normalizeLegacyPhone(conversation.phone ?? '');
    if (!phone) continue;
    const list = byPhone.get(phone) ?? [];
    list.push(conversation);
    byPhone.set(phone, list);
  }
  const keys = Object.keys(board).sort();
  const cardsPerPhone = new Map<string, number>();
  for (const key of keys) {
    // Conta todo cartão do número, inclusive o de etapa desconhecida: dois cartões para o mesmo
    // telefone tornam o número ambíguo, seja qual for a etapa de cada um.
    const phone = normalizeLegacyPhone(key);
    if (phone) cardsPerPhone.set(phone, (cardsPerPhone.get(phone) ?? 0) + 1);
  }
  return keys.map(key => {
    const localStage = board[key];
    if (!isLegacyStage(localStage)) return { key, localStage, outcome: 'invalid_stage' };
    const phone = normalizeLegacyPhone(key);
    if (!phone) return { key, localStage, outcome: 'no_phone' };
    const matches = byPhone.get(phone) ?? [];
    if (matches.length === 0) return { key, localStage, outcome: 'not_found' };
    if (matches.length > 1 || (cardsPerPhone.get(phone) ?? 0) > 1) return { key, localStage, outcome: 'ambiguous' };
    const conversation = matches[0];
    const serverStage = STAGE_OF[conversation.status ?? 'queue'];
    return {
      key,
      localStage,
      outcome: serverStage === localStage ? 'same' : 'suggestion',
      conversationId: conversation.id,
      name: conversation.name ?? undefined,
      serverStage,
      statusVersion: conversation.statusVersion ?? 0,
      statusChangedAt: conversation.statusChangedAt ?? null
    };
  });
}

export type MigrationCounts = { same: number; suggestion: number; unmatched: number; invalid: number };

export function countMigration(items: MigrationItem[]): MigrationCounts {
  const counts: MigrationCounts = { same: 0, suggestion: 0, unmatched: 0, invalid: 0 };
  for (const item of items) {
    if (item.outcome === 'same') counts.same++;
    else if (item.outcome === 'suggestion') counts.suggestion++;
    else if (item.outcome === 'invalid_stage') counts.invalid++;
    else counts.unmatched++;
  }
  return counts;
}
