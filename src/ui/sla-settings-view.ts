// F1.8 (ADR-002, seção 8A, PR 7a): formulário de horário e limites, sem React, para testar.
// A tela monta o pedido e mostra o erro da mesma validação do servidor (validateSlaSettings).
import { SLA_INDICATORS, validateSlaSettings, type SlaIndicator, type SlaSettings } from '../domain/sla-settings';

export type DayForm = { enabled: boolean; start: string; end: string };
export type SlaForm = {
  allDay: boolean;
  days: DayForm[]; // 7 posições, de domingo (0) a sábado (6)
  holidaysText: string; // uma data por linha (AAAA-MM-DD)
  thresholds: Record<SlaIndicator, { attention: string; breach: string }>;
};

const DEFAULT_DAY: DayForm = { enabled: false, start: '08:00', end: '18:00' };

/** Configuração gravada → campos do formulário. */
export function formOf(settings: SlaSettings): SlaForm {
  const days = Array.from({ length: 7 }, (_, day) => {
    const found = settings.businessHours?.days.find(item => item.day === day);
    return found ? { enabled: true, start: found.start, end: found.end } : { ...DEFAULT_DAY, enabled: !settings.businessHours && day >= 1 && day <= 5 };
  });
  const thresholds = {} as SlaForm['thresholds'];
  for (const indicator of SLA_INDICATORS) {
    thresholds[indicator] = { attention: String(settings.thresholds[indicator].attention), breach: String(settings.thresholds[indicator].breach) };
  }
  return { allDay: settings.businessHours === null, days, holidaysText: (settings.businessHours?.holidays ?? []).join('\n'), thresholds };
}

/** Número inteiro só quando o texto é só dígitos; o resto vira NaN e a validação recusa. */
function minutes(text: string): number {
  return /^\d{1,5}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
}

/** Campos do formulário → corpo do pedido (a validação final é a do servidor). */
export function settingsOf(form: SlaForm): unknown {
  const thresholds: Record<string, { attention: number; breach: number }> = {};
  for (const indicator of SLA_INDICATORS) {
    thresholds[indicator] = { attention: minutes(form.thresholds[indicator].attention), breach: minutes(form.thresholds[indicator].breach) };
  }
  const businessHours = form.allDay ? null : {
    days: form.days.map((item, day) => ({ ...item, day })).filter(item => item.enabled).map(({ day, start, end }) => ({ day, start, end })),
    holidays: form.holidaysText.split(/[\s,;]+/).map(line => line.trim()).filter(Boolean)
  };
  return { businessHours, thresholds };
}

/** Erro que o servidor daria, para mostrar antes de enviar (null = pode enviar). */
export function formError(form: SlaForm): string | null {
  const checked = validateSlaSettings(settingsOf(form));
  return checked.ok ? null : checked.error;
}
