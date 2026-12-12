// Notas e atividades do Cliente (PR 5 do novo layout, issue #128).
//
// - Ligadas ao CLIENTE (clientKey = telefone só com dígitos, ou o jid quando não há telefone,
//   como em contactKey); o negócio é opcional (dealId).
// - Tarefa: título, descrição, responsável obrigatório (conta ativa; padrão = quem cria), prazo
//   opcional e pendente/concluída.
//   "Atrasada" NÃO é gravada: é derivada do prazo na leitura.
//   A cadência do Guia de Vendas Senac 2027.1 (T0, D+1, D+3, D+5 e D+7) vira 5 tarefas.
// - Nota: título e texto, sem prazo, sem responsável e sem estado. Pode ser excluída (autor/admin).
// - Nada é enviado ao cliente: a tarefa só lembra o atendente (handoff, seção 11).
//
// Funções puras, sem estado e sem E/S.

export const ACTIVITY_KINDS = ['task', 'note'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** Cadência de contato do Guia de Vendas (dias depois do início). Textos são sugestões editáveis. */
export const CADENCE = [
  { step: 'T0', days: 0, title: 'Primeiro contato (T0)' },
  { step: 'D+1', days: 1, title: 'Follow-up D+1' },
  { step: 'D+3', days: 3, title: 'Follow-up D+3' },
  { step: 'D+5', days: 5, title: 'Follow-up D+5' },
  { step: 'D+7', days: 7, title: 'Follow-up D+7 (último da cadência)' }
] as const;
export type CadenceStep = (typeof CADENCE)[number]['step'];
const CADENCE_STEPS: ReadonlySet<string> = new Set(CADENCE.map(item => item.step));

export type ActivityFields = { title: string; body: string | null; dueAt: string | null };

/** Registro mínimo e sem conteúdo sensível de cada alteração feita após a criação. */
export type ActivityChange = { at: string; actorId: string; fields: string[]; action: 'updated' | 'completed' | 'reopened' };

export type Activity = ActivityFields & {
  id: string;
  clientKey: string;
  dealId: string | null;
  assigneeId: string | null;
  kind: ActivityKind;
  cadenceStep: CadenceStep | null;
  doneAt: string | null;
  doneBy: string | null;
  version: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  /** Opcional para leitura de arquivos antigos; novas atividades sempre inicializam []. */
  history?: ActivityChange[];
};

export const ACTIVITY_FIELD_KEYS = ['title', 'body', 'dueAt'] as const satisfies readonly (keyof ActivityFields)[];
const LIMITS = Object.freeze({ title: 200, body: 2000 });

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

function text(value: unknown, key: 'title' | 'body', label: string, multiline: boolean): Checked<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${label} precisa ser texto.` };
  // Controle fora: no título tudo vira espaço; no texto da nota a quebra de linha fica.
  const clean = (multiline ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ') : value.replace(/[\u0000-\u001f\u007f]+/g, ' ')).trim();
  if (!clean) return { ok: true, value: null };
  if (clean.length > LIMITS[key]) return { ok: false, error: `${label}: no máximo ${LIMITS[key]} caracteres.` };
  return { ok: true, value: clean };
}

function instantOf(value: unknown): Checked<string | null> {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
    return { ok: false, error: 'Prazo inválido.' };
  }
  return { ok: true, value: new Date(value).toISOString() };
}

function fieldOf(key: keyof ActivityFields, value: unknown): Checked<unknown> {
  if (key === 'title') {
    const checked = text(value, 'title', 'Título', false);
    if (!checked.ok) return checked;
    return checked.value ? checked : { ok: false, error: 'Informe o título.' };
  }
  if (key === 'body') return text(value, 'body', 'Texto', true);
  return instantOf(value);
}

/** Chave do cliente: telefone (8 a 15 dígitos) ou jid do WhatsApp quando não há telefone. */
export function isClientKey(value: unknown): value is string {
  return typeof value === 'string' && /^(\d{8,15}|[A-Za-z0-9._:-]{1,80}@[A-Za-z0-9.-]{1,40})$/.test(value);
}

/** Mesmo telefone com ou sem DDI (o menor com pelo menos 10 dígitos), ou chaves iguais. */
export function sameClient(key: string | null | undefined, phone: string | null | undefined): boolean {
  const a = (key ?? '').replace(/\D/g, '');
  const b = (phone ?? '').replace(/\D/g, '');
  if (key && phone && key === phone) return true;
  if (!a || !b || (key ?? '').includes('@')) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 10 && long.endsWith(short);
}

/** Atrasada é derivada: tarefa pendente com prazo no passado. */
export function isOverdue(activity: Pick<Activity, 'kind' | 'doneAt' | 'dueAt'>, now: Date): boolean {
  return activity.kind === 'task' && !activity.doneAt && !!activity.dueAt && Date.parse(activity.dueAt) < now.getTime();
}

export function isActivityKind(value: unknown): value is ActivityKind {
  return typeof value === 'string' && (ACTIVITY_KINDS as readonly string[]).includes(value);
}

/** Nova atividade: título obrigatório; nota não tem prazo. */
export function validateNewActivity(input: unknown, kind: ActivityKind): Checked<ActivityFields> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Dados da atividade inválidos.' };
  const source = input as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ACTIVITY_FIELD_KEYS) {
    const checked = fieldOf(key, source[key]);
    if (!checked.ok) return checked;
    result[key] = checked.value;
  }
  if (kind === 'note' && result.dueAt !== null) return { ok: false, error: 'Nota não tem prazo.' };
  return { ok: true, value: result as ActivityFields };
}

/** Edição: só os campos enviados mudam. */
export function validateActivityPatch(input: unknown, kind: ActivityKind): Checked<Partial<ActivityFields>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Dados da atividade inválidos.' };
  const source = input as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ACTIVITY_FIELD_KEYS) {
    if (!(key in source)) continue;
    const checked = fieldOf(key, source[key]);
    if (!checked.ok) return checked;
    result[key] = checked.value;
  }
  if (kind === 'note' && 'dueAt' in result && result.dueAt !== null) return { ok: false, error: 'Nota não tem prazo.' };
  return { ok: true, value: result as Partial<ActivityFields> };
}

export function changedActivityFields(activity: ActivityFields, patch: Partial<ActivityFields>): (keyof ActivityFields)[] {
  return ACTIVITY_FIELD_KEYS.filter(key => key in patch && patch[key] !== activity[key]);
}

/** As 5 tarefas da cadência a partir do início (prazo = início + N dias, mesmo horário). */
export function cadenceTasks(start: Date): Array<ActivityFields & { cadenceStep: CadenceStep }> {
  return CADENCE.map(item => ({
    title: item.title, body: null, cadenceStep: item.step,
    dueAt: new Date(start.getTime() + item.days * 86_400_000).toISOString()
  }));
}

/** Valida o registro lido do arquivo (falha fechada). */
export function isStoredActivity(value: unknown): value is Activity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (!isActivityKind(item.kind)) return false;
  const checked = validateNewActivity(item, item.kind);
  if (!checked.ok) return false;
  for (const key of ACTIVITY_FIELD_KEYS) if (checked.value[key] !== (item[key] ?? null)) return false;
  const iso = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
  const done = item.doneAt === null ? item.doneBy === null : iso(item.doneAt) && typeof item.doneBy === 'string' && item.doneBy.length > 0;
  const historyValid = item.history === undefined || (Array.isArray(item.history) && item.history.length <= 100 && item.history.every((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const change = entry as Record<string, unknown>;
    return iso(change.at) && typeof change.actorId === 'string' && change.actorId.length > 0 && change.actorId.length <= 128
      && Array.isArray(change.fields) && change.fields.length >= 1 && change.fields.length <= 4
      && change.fields.every(field => typeof field === 'string' && ['title', 'body', 'dueAt', 'assigneeId', 'done'].includes(field))
      && (change.action === 'updated'
        ? !change.fields.includes('done')
        : item.kind === 'task' && change.fields.includes('done') && (change.action === 'completed' || change.action === 'reopened'));
  }));
  return historyValid && typeof item.id === 'string' && /^a_[A-Za-z0-9_-]{8,40}$/.test(item.id)
    && isClientKey(item.clientKey)
    && (item.dealId === null || (typeof item.dealId === 'string' && /^d_[A-Za-z0-9_-]{8,40}$/.test(item.dealId)))
    && (item.kind === 'task' ? (typeof item.assigneeId === 'string' && item.assigneeId.length > 0) : item.assigneeId === null)
    && (item.cadenceStep === null || (typeof item.cadenceStep === 'string' && CADENCE_STEPS.has(item.cadenceStep) && item.kind === 'task'))
    && done && (item.kind === 'task' || item.doneAt === null)
    && Number.isSafeInteger(item.version) && (item.version as number) >= 1
    && iso(item.createdAt) && iso(item.updatedAt)
    && typeof item.createdBy === 'string' && item.createdBy.length > 0;
}
