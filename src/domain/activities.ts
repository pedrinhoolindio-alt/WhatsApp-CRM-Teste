// Atividades do funil (PR 5 do novo layout): tarefas de follow-up e notas ligadas a um negócio.
//
// - Tarefa: título, descrição opcional, prazo opcional e "feita/aberta". A cadência do Guia de
//   Vendas Senac 2027.1 (handoff, seção 3: T0, D+1, D+3, D+5 e D+7) vira 5 tarefas com prazo.
// - Nota: título e texto, sem prazo e sem "feita". Serve de registro do atendimento.
// - Nada é enviado ao cliente: a tarefa só lembra o atendente (handoff, seção 11).
// - Quem vê ou mexe numa atividade é quem vê ou edita o negócio dela (canViewDeal/canEditDeal).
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

export type Activity = ActivityFields & {
  id: string;
  dealId: string;
  kind: ActivityKind;
  cadenceStep: CadenceStep | null;
  doneAt: string | null;
  doneBy: string | null;
  version: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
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
  return typeof item.id === 'string' && /^a_[A-Za-z0-9_-]{8,40}$/.test(item.id)
    && typeof item.dealId === 'string' && /^d_[A-Za-z0-9_-]{8,40}$/.test(item.dealId)
    && (item.cadenceStep === null || (typeof item.cadenceStep === 'string' && CADENCE_STEPS.has(item.cadenceStep) && item.kind === 'task'))
    && done && (item.kind === 'task' || item.doneAt === null)
    && Number.isSafeInteger(item.version) && (item.version as number) >= 1
    && iso(item.createdAt) && iso(item.updatedAt)
    && typeof item.createdBy === 'string' && item.createdBy.length > 0;
}
