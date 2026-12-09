// F1.8 (ADR-002, seção 8A, PR 7a): horário de atendimento e limites dos alertas de tempo.
//
// Regras puras, usadas pelo servidor (validação que vale) e pela tela (mesmas mensagens):
// - dias de 0 (domingo) a 6 (sábado), sem repetição; horários HH:MM com início antes do fim;
// - datas sem expediente AAAA-MM-DD válidas, sem repetição, no máximo 366;
// - limites em minutos, inteiros de 1 a 1.440, com a atenção menor que o estouro;
// - sem horário configurado (businessHours = null) os tempos correm 24 horas por dia;
// - fuso fixo America/Fortaleza.
// Valor fora disso é recusado inteiro (400 no servidor) e nada é gravado.

export const SLA_TIMEZONE = 'America/Fortaleza';
export const SLA_INDICATORS = ['tme', 'tpr', 'tma', 'noReply'] as const;
export type SlaIndicator = (typeof SLA_INDICATORS)[number];

export const SLA_INDICATOR_LABELS: Readonly<Record<SlaIndicator, string>> = Object.freeze({
  tme: 'TME (tempo de espera na fila)',
  tpr: 'TPR (tempo da primeira resposta)',
  tma: 'TMA (tempo de atendimento)',
  noReply: 'Cliente sem resposta'
});

export const MAX_HOLIDAYS = 366;
export const MIN_LIMIT_MINUTES = 1;
export const MAX_LIMIT_MINUTES = 1440;

export type Threshold = { attention: number; breach: number };
export type BusinessDay = { day: number; start: string; end: string };
export type BusinessHours = { days: BusinessDay[]; holidays: string[] };
export type SlaSettings = {
  timezone: typeof SLA_TIMEZONE;
  /** null = 24 horas por dia, todos os dias. */
  businessHours: BusinessHours | null;
  thresholds: Record<SlaIndicator, Threshold>;
};

/** Valores iniciais da seção 8A: só um ponto de partida para o Pedro ajustar no CRM. */
export const DEFAULT_SLA_SETTINGS: Readonly<SlaSettings> = Object.freeze({
  timezone: SLA_TIMEZONE,
  businessHours: null,
  thresholds: {
    tme: { attention: 5, breach: 15 },
    tpr: { attention: 2, breach: 5 },
    tma: { attention: 30, breach: 60 },
    noReply: { attention: 5, breach: 15 }
  }
});

export const WEEKDAY_LABELS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'] as const;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export type SlaValidation = { ok: true; value: SlaSettings } | { ok: false; error: string };

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Confere tudo e devolve uma cópia limpa (sem campos extras), ou o primeiro erro, em português. */
export function validateSlaSettings(input: unknown): SlaValidation {
  if (!isPlainObject(input)) return { ok: false, error: 'Configuração inválida.' };
  if (input.timezone !== undefined && input.timezone !== SLA_TIMEZONE) return { ok: false, error: `O fuso é sempre ${SLA_TIMEZONE}.` };

  if (!isPlainObject(input.thresholds)) return { ok: false, error: 'Informe os limites dos alertas.' };
  const thresholds = {} as Record<SlaIndicator, Threshold>;
  for (const indicator of SLA_INDICATORS) {
    const item = (input.thresholds as Record<string, unknown>)[indicator];
    const label = SLA_INDICATOR_LABELS[indicator];
    if (!isPlainObject(item)) return { ok: false, error: `Informe os limites de ${label}.` };
    const { attention, breach } = item;
    for (const value of [attention, breach]) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_LIMIT_MINUTES || value > MAX_LIMIT_MINUTES) {
        return { ok: false, error: `${label}: use minutos inteiros de ${MIN_LIMIT_MINUTES} a ${MAX_LIMIT_MINUTES}.` };
      }
    }
    if ((attention as number) >= (breach as number)) return { ok: false, error: `${label}: a atenção precisa ser menor que o estouro.` };
    thresholds[indicator] = { attention: attention as number, breach: breach as number };
  }
  const extra = Object.keys(input.thresholds).find(key => !(SLA_INDICATORS as readonly string[]).includes(key));
  if (extra) return { ok: false, error: 'Indicador desconhecido nos limites.' };

  let businessHours: BusinessHours | null = null;
  if (input.businessHours !== null && input.businessHours !== undefined) {
    if (!isPlainObject(input.businessHours)) return { ok: false, error: 'Horário de atendimento inválido.' };
    const { days, holidays } = input.businessHours;
    if (!Array.isArray(days) || days.length === 0 || days.length > 7) return { ok: false, error: 'Marque de 1 a 7 dias de atendimento.' };
    const seen = new Set<number>();
    const cleanDays: BusinessDay[] = [];
    for (const item of days) {
      if (!isPlainObject(item)) return { ok: false, error: 'Dia de atendimento inválido.' };
      const { day, start, end } = item;
      if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) return { ok: false, error: 'Os dias vão de 0 (domingo) a 6 (sábado).' };
      if (seen.has(day)) return { ok: false, error: `${WEEKDAY_LABELS[day]} aparece mais de uma vez.` };
      seen.add(day);
      if (typeof start !== 'string' || typeof end !== 'string' || !TIME.test(start) || !TIME.test(end)) return { ok: false, error: `${WEEKDAY_LABELS[day]}: use horários no formato HH:MM.` };
      if (minutesOf(start) >= minutesOf(end)) return { ok: false, error: `${WEEKDAY_LABELS[day]}: o início precisa ser antes do fim.` };
      cleanDays.push({ day, start, end });
    }
    const holidayList = holidays === undefined ? [] : holidays;
    if (!Array.isArray(holidayList)) return { ok: false, error: 'Datas sem expediente inválidas.' };
    if (holidayList.length > MAX_HOLIDAYS) return { ok: false, error: `No máximo ${MAX_HOLIDAYS} datas sem expediente.` };
    const dates = new Set<string>();
    for (const date of holidayList) {
      if (!isValidDate(date)) return { ok: false, error: `Data sem expediente inválida: ${String(date).slice(0, 20)}. Use AAAA-MM-DD.` };
      if (dates.has(date)) return { ok: false, error: `A data ${date} aparece mais de uma vez.` };
      dates.add(date);
    }
    businessHours = { days: cleanDays.sort((a, b) => a.day - b.day), holidays: [...dates].sort() };
  }

  return { ok: true, value: { timezone: SLA_TIMEZONE, businessHours, thresholds } };
}

/** Quais partes mudaram (para a auditoria, sem os valores). */
export function changedSections(before: SlaSettings, after: SlaSettings): string[] {
  const out: string[] = [];
  if (JSON.stringify(before.businessHours) !== JSON.stringify(after.businessHours)) out.push('businessHours');
  for (const indicator of SLA_INDICATORS) {
    if (JSON.stringify(before.thresholds[indicator]) !== JSON.stringify(after.thresholds[indicator])) out.push(`thresholds.${indicator}`);
  }
  return out;
}
