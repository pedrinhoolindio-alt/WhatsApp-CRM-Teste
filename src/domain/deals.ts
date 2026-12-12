// Negócios e oportunidades do funil comercial genérico. As etapas padrão podem evoluir sem depender do segmento da empresa.
//
// O negócio é separado do status do atendimento: a conversa diz "quem está atendendo agora";
// o negócio diz "em que ponto da matrícula este interessado está". Um negócio pode existir sem
// conversa (lead de formulário, telefone, presencial) e pode apontar para uma conversa.
//
// As 7 etapas vêm do Guia de Vendas da Faculdade Senac 2027.1 (handoff, seção 3). Os campos de
// qualificação são o mínimo da mesma seção: objetivo, curso, disponibilidade, forma de ingresso
// e próximo passo. Nenhum valor em reais, desconto ou SLA é codificado aqui (handoff, seções 3 e 4).
//
// Funções puras, sem estado e sem E/S.

export const DEAL_STAGES = [
  { id: 'novo_lead', label: 'Novo lead' },
  { id: 'contato_inicial', label: 'Contato inicial' },
  { id: 'qualificacao', label: 'Qualificação' },
  { id: 'proposta', label: 'Proposta enviada' },
  { id: 'negociacao', label: 'Em negociação' },
  { id: 'decisao', label: 'Aguardando decisão' },
  { id: 'ganho', label: 'Ganho' },
  { id: 'perdido', label: 'Perdido' }
] as const;
export type DealStage = (typeof DEAL_STAGES)[number]['id'] | 'lead_recebido' | 'contato_realizado' | 'interesse_qualificado' | 'inscricao_iniciada' | 'inscricao_concluida' | 'selecao_aprovacao' | 'matricula_confirmada';

/** Canais de origem previstos no handoff (seção 3). */
export const DEAL_ORIGINS = [
  { id: 'instagram', label: 'Instagram' },
  { id: 'site', label: 'Site / página de matrícula' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'telefone', label: 'Telefone' },
  { id: 'presencial', label: 'Atendimento presencial' },
  { id: 'formulario_campanha', label: 'Formulário ou campanha' },
  { id: 'evento_parceiro', label: 'Evento ou parceiro' },
  { id: 'meta_lead_ads', label: 'Meta Lead Ads' },
  { id: 'outro', label: 'Outro' }
] as const;
export type DealOrigin = (typeof DEAL_ORIGINS)[number]['id'];

const LEGACY_STAGE_MAP: Readonly<Record<string, (typeof DEAL_STAGES)[number]['id']>> = Object.freeze({
  lead_recebido: 'novo_lead',
  contato_realizado: 'contato_inicial',
  interesse_qualificado: 'qualificacao',
  inscricao_iniciada: 'proposta',
  inscricao_concluida: 'negociacao',
  selecao_aprovacao: 'decisao',
  matricula_confirmada: 'ganho'
});
const STAGE_IDS: ReadonlySet<string> = new Set([...DEAL_STAGES.map(stage => stage.id), ...Object.keys(LEGACY_STAGE_MAP)]);

/** Converte etapas antigas para o funil genérico sem descartar o histórico de movimentações. */
export function normalizeLegacyStage(stage: string): (typeof DEAL_STAGES)[number]['id'] {
  return LEGACY_STAGE_MAP[stage] ?? stage as (typeof DEAL_STAGES)[number]['id'];
}
const ORIGIN_IDS: ReadonlySet<string> = new Set(DEAL_ORIGINS.map(origin => origin.id));

export function isDealStage(value: unknown): value is DealStage {
  return typeof value === 'string' && STAGE_IDS.has(value);
}
export function isDealOrigin(value: unknown): value is DealOrigin {
  return typeof value === 'string' && ORIGIN_IDS.has(value);
}
export function stageIndex(stage: DealStage): number {
  return DEAL_STAGES.findIndex(item => item.id === stage);
}

/** Campos que a tela pode enviar. Tudo é texto curto; id do responsável é conferido na rota. */
export type DealFields = {
  name: string;
  phone: string | null;
  email: string | null;
  course: string | null;
  origin: DealOrigin;
  campaign: string | null;
  objective: string | null;
  availability: string | null;
  admissionType: string | null;
  nextStep: string | null;
  nextStepAt: string | null;
  conversationId: string | null;
};

export type DealStageChange = { stage: DealStage; at: string; by: string };

export type Deal = DealFields & {
  id: string;
  stage: DealStage;
  ownerId: string | null;
  version: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  stageHistory: DealStageChange[];
};

export const DEAL_FIELD_KEYS = [
  'name', 'phone', 'email', 'course', 'origin', 'campaign', 'objective', 'availability',
  'admissionType', 'nextStep', 'nextStepAt', 'conversationId'
] as const satisfies readonly (keyof DealFields)[];

const LIMITS: Readonly<Record<Exclude<keyof DealFields, 'origin' | 'nextStepAt'>, number>> = Object.freeze({
  name: 120, phone: 20, email: 160, course: 120, campaign: 120, objective: 300, availability: 200,
  admissionType: 120, nextStep: 300, conversationId: 200
});

const LABELS: Readonly<Record<keyof DealFields, string>> = Object.freeze({
  name: 'Nome', phone: 'Telefone', email: 'E-mail', course: 'Produto/serviço de interesse', origin: 'Origem',
  campaign: 'Campanha', objective: 'Objetivo', availability: 'Disponibilidade', admissionType: 'Forma de ingresso',
  nextStep: 'Próximo passo', nextStepAt: 'Data do próximo passo', conversationId: 'Conversa'
});

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

function optionalText(value: unknown, key: keyof typeof LIMITS): Checked<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${LABELS[key]} precisa ser texto.` };
  // Tira caracteres de controle (quebra de linha vira espaço) e espaços nas pontas.
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!text) return { ok: true, value: null };
  if (text.length > LIMITS[key]) return { ok: false, error: `${LABELS[key]}: no máximo ${LIMITS[key]} caracteres.` };
  return { ok: true, value: text };
}

/** Telefone só com dígitos (8 a 15), com ou sem +55. */
function phoneOf(value: unknown): Checked<string | null> {
  const text = optionalText(value, 'phone');
  if (!text.ok || text.value === null) return text;
  const digits = text.value.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return { ok: false, error: 'Telefone inválido: use de 8 a 15 dígitos.' };
  return { ok: true, value: digits };
}

function emailOf(value: unknown): Checked<string | null> {
  const text = optionalText(value, 'email');
  if (!text.ok || text.value === null) return text;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.value)) return { ok: false, error: 'E-mail inválido.' };
  return { ok: true, value: text.value.toLowerCase() };
}

/** Data e hora ISO com fuso (como o navegador envia de toISOString). */
function instantOf(value: unknown): Checked<string | null> {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) || Number.isNaN(Date.parse(value))) {
    return { ok: false, error: 'Data do próximo passo inválida.' };
  }
  return { ok: true, value: new Date(value).toISOString() };
}

function fieldOf(key: keyof DealFields, value: unknown): Checked<unknown> {
  switch (key) {
    case 'name': {
      const text = optionalText(value, 'name');
      if (!text.ok) return text;
      return text.value ? text : { ok: false, error: 'Informe o nome do interessado.' };
    }
    case 'phone': return phoneOf(value);
    case 'email': return emailOf(value);
    case 'origin': return isDealOrigin(value) ? { ok: true, value } : { ok: false, error: 'Origem desconhecida.' };
    case 'nextStepAt': return instantOf(value);
    default: return optionalText(value, key);
  }
}

/** Cadastro novo: nome e origem obrigatórios; o resto é opcional. Campos desconhecidos são ignorados. */
export function validateNewDeal(input: unknown): Checked<DealFields> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Dados do negócio inválidos.' };
  const source = input as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of DEAL_FIELD_KEYS) {
    const checked = fieldOf(key, source[key]);
    if (!checked.ok) return checked;
    result[key] = checked.value;
  }
  return { ok: true, value: result as DealFields };
}

/** Edição: só os campos enviados mudam. Lista vazia de mudanças é válida (nada a gravar). */
export function validateDealPatch(input: unknown): Checked<Partial<DealFields>> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Dados do negócio inválidos.' };
  const source = input as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of DEAL_FIELD_KEYS) {
    if (!(key in source)) continue;
    const checked = fieldOf(key, source[key]);
    if (!checked.ok) return checked;
    result[key] = checked.value;
  }
  return { ok: true, value: result as Partial<DealFields> };
}

/** Nomes dos campos que mudam de fato (vão para a auditoria sem os valores). */
export function changedDealFields(deal: DealFields, patch: Partial<DealFields>): (keyof DealFields)[] {
  return DEAL_FIELD_KEYS.filter(key => key in patch && patch[key] !== deal[key]);
}

/** Valida o registro lido do arquivo (falha fechada: qualquer desvio impede a partida). */
export function isStoredDeal(value: unknown): value is Deal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const deal = value as Record<string, unknown>;
  const checked = validateNewDeal(deal);
  if (!checked.ok) return false;
  for (const key of DEAL_FIELD_KEYS) if (checked.value[key] !== (deal[key] ?? null)) return false;
  const iso = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
  return typeof deal.id === 'string' && /^d_[A-Za-z0-9_-]{8,40}$/.test(deal.id)
    && isDealStage(deal.stage)
    && (deal.ownerId === null || (typeof deal.ownerId === 'string' && deal.ownerId.length > 0))
    && Number.isSafeInteger(deal.version) && (deal.version as number) >= 1
    && iso(deal.createdAt) && iso(deal.updatedAt)
    && typeof deal.createdBy === 'string' && deal.createdBy.length > 0
    && Array.isArray(deal.stageHistory) && deal.stageHistory.length > 0
    && deal.stageHistory.every(item => item && typeof item === 'object' && isDealStage(item.stage) && iso(item.at) && typeof item.by === 'string' && item.by.length > 0)
    && (deal.stageHistory[deal.stageHistory.length - 1] as DealStageChange).stage === deal.stage;
}
