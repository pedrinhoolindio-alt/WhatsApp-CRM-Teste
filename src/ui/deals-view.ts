// Regras de tela do Pipeline de negócios (PR 3 do novo layout). Funções puras, testáveis sem
// navegador. Quem decide de verdade é o servidor (src/crm/routes/deals.ts): aqui só se agrupa,
// filtra e converte o formulário.

export type UiDealStage = { id: string; label: string };
export type UiDealOrigin = { id: string; label: string };
export type UiDeal = {
  id: string; name: string; phone: string | null; email: string | null; course: string | null;
  origin: string; campaign: string | null; objective: string | null; availability: string | null;
  admissionType: string | null; nextStep: string | null; nextStepAt: string | null; conversationId: string | null;
  stage: string; ownerId: string | null; version: number; createdAt: string; updatedAt: string;
  stageHistory: Array<{ stage: string; at: string; by: string }>;
};

export type OwnerFilter = 'all' | 'mine' | 'none';
export type DealFilters = { text: string; owner: OwnerFilter; origin: string; course: string };
export const EMPTY_FILTERS: DealFilters = Object.freeze({ text: '', owner: 'all', origin: '', course: '' }) as DealFilters;

function norm(value: string | null | undefined): string {
  return (value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Busca por nome, telefone, e-mail ou curso; filtros de responsável, origem e curso. */
export function filterDeals(deals: readonly UiDeal[], filters: DealFilters, userId: string): UiDeal[] {
  const text = norm(filters.text);
  const digits = filters.text.replace(/\D/g, '');
  const course = norm(filters.course);
  return deals.filter(deal => {
    if (filters.owner === 'mine' && deal.ownerId !== userId) return false;
    if (filters.owner === 'none' && deal.ownerId !== null) return false;
    if (filters.origin && deal.origin !== filters.origin) return false;
    if (course && norm(deal.course) !== course) return false;
    if (!text) return true;
    return norm(deal.name).includes(text) || norm(deal.email).includes(text) || norm(deal.course).includes(text)
      || (digits.length >= 3 && (deal.phone ?? '').includes(digits));
  });
}

/** Uma coluna por etapa, na ordem do funil; dentro da coluna, o mais recente primeiro. */
export function groupByStage(deals: readonly UiDeal[], stages: readonly UiDealStage[]): Array<{ stage: UiDealStage; deals: UiDeal[] }> {
  return stages.map(stage => ({
    stage,
    deals: deals.filter(deal => deal.stage === stage.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }));
}

/** Cursos já usados, para o filtro (sem repetir, em ordem alfabética). */
export function courseOptions(deals: readonly UiDeal[]): string[] {
  const seen = new Map<string, string>();
  for (const deal of deals) if (deal.course && !seen.has(norm(deal.course))) seen.set(norm(deal.course), deal.course);
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function labelOf(list: readonly { id: string; label: string }[], id: string | null | undefined): string {
  return list.find(item => item.id === id)?.label ?? (id || '');
}

export function ownerLabel(ownerId: string | null, userId: string): string {
  if (ownerId === null) return 'Sem responsável';
  return ownerId === userId ? 'Você' : 'Outro atendente';
}

/** Próximo passo com data curta (dd/mm HH:mm) e aviso de atraso. */
export function nextStepText(deal: Pick<UiDeal, 'nextStep' | 'nextStepAt'>, now = new Date()): { text: string; late: boolean } | null {
  if (!deal.nextStep && !deal.nextStepAt) return null;
  let when = '';
  let late = false;
  if (deal.nextStepAt) {
    const at = new Date(deal.nextStepAt);
    if (!Number.isNaN(at.getTime())) {
      when = at.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      late = at.getTime() < now.getTime();
    }
  }
  return { text: [deal.nextStep, when].filter(Boolean).join(' · '), late };
}

// ---------------------------------------------------------------------------------------
// Formulário

export const DEAL_FORM_FIELDS = ['name', 'phone', 'email', 'course', 'origin', 'campaign', 'objective', 'availability', 'admissionType', 'nextStep', 'nextStepAt'] as const;
export type DealFormField = (typeof DEAL_FORM_FIELDS)[number];
export type DealForm = Record<DealFormField, string>;

export const EMPTY_DEAL_FORM: DealForm = Object.freeze({
  name: '', phone: '', email: '', course: '', origin: 'whatsapp', campaign: '', objective: '', availability: '',
  admissionType: '', nextStep: '', nextStepAt: ''
}) as DealForm;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** ISO (UTC) → valor do <input type="datetime-local"> no fuso do navegador. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Valor do datetime-local → ISO com fuso, ou null quando vazio ou inválido. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function formOf(deal: UiDeal): DealForm {
  const form = { ...EMPTY_DEAL_FORM };
  for (const key of DEAL_FORM_FIELDS) {
    if (key === 'nextStepAt') form.nextStepAt = toLocalInput(deal.nextStepAt);
    else form[key] = (deal[key] as string | null) ?? '';
  }
  return form;
}

/** Corpo para a API: texto vazio vira null; a data vai em ISO. */
export function fieldsOf(form: DealForm): Record<DealFormField, string | null> {
  const out = {} as Record<DealFormField, string | null>;
  for (const key of DEAL_FORM_FIELDS) {
    if (key === 'nextStepAt') out.nextStepAt = fromLocalInput(form.nextStepAt);
    else if (key === 'origin' || key === 'name') out[key] = form[key].trim();
    else out[key] = form[key].trim() || null;
  }
  return out;
}

/** Só os campos alterados em relação ao negócio aberto (o PUT recebe só eles). */
export function changedFields(deal: UiDeal, form: DealForm): Partial<Record<DealFormField, string | null>> {
  const next = fieldsOf(form);
  const out: Partial<Record<DealFormField, string | null>> = {};
  for (const key of DEAL_FORM_FIELDS) {
    const before = key === 'nextStepAt' ? fromLocalInput(toLocalInput(deal.nextStepAt)) : (deal[key] as string | null) ?? null;
    if (next[key] !== before) out[key] = next[key];
  }
  return out;
}


/** Tarefa pendente mais próxima de um negócio; não mistura notas nem tarefas de outros negócios. */
export type UiDealActivity = {
  id: string;
  dealId: string | null;
  kind: 'task' | 'note';
  title: string;
  dueAt: string | null;
  assigneeId: string | null;
  doneAt: string | null;
  createdAt: string;
  overdue: boolean;
};

export function nextDealTask(activities: UiDealActivity[], dealId: string): UiDealActivity | null {
  return activities
    .filter(item => item.dealId === dealId && item.kind === 'task' && !item.doneAt)
    .sort((a, b) => (a.dueAt || '9999').localeCompare(b.dueAt || '9999') || a.createdAt.localeCompare(b.createdAt))[0] ?? null;
}

/** Nome legível do responsável sem expor identificadores internos quando a conta não está na lista. */
export function activityAssigneeLabel(
  activity: Pick<UiDealActivity, 'assigneeId'>,
  members: Array<{ id: string; name: string }>,
  currentUserId: string
): string {
  if (!activity.assigneeId) return 'Não atribuído';
  const member = members.find(item => item.id === activity.assigneeId);
  if (member?.name) return member.name;
  return activity.assigneeId === currentUserId ? 'Você' : 'Responsável não disponível';
}

/** Data/hora local para leitura no cartão, sem alterar o instante armazenado pela API. */
export function activityDueText(value: string | null): string {
  if (!value) return 'sem prazo';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'prazo inválido' : date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
