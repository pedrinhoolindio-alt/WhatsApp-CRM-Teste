// F1.8 (ADR-002, seção 8A, PR 7b): cálculo dos tempos de atendimento e do nível de alerta.
//
// Regras puras (sem relógio, sem arquivo): recebem a linha do tempo da conversa (PR #100), os
// marcos de mensagem e o horário configurado (PR #101) e devolvem segundos e níveis.
// - Cada indicador soma só os trechos dentro do horário de atendimento, no fuso
//   America/Fortaleza. Sem horário configurado, conta 24 horas por dia.
// - TME: da entrada na fila até ser assumida. Indicador "agora" = espera em curso.
// - TMA: de assumida até encerrada ou devolvida; o tempo em `waiting` conta e é mostrado à
//   parte. Devolver para a fila fecha o intervalo; a próxima atribuição abre outro; o TMA da
//   conversa é a soma dos intervalos.
// - TPR: da entrada na fila (mensagem do cliente) até a primeira resposta de um usuário do CRM
//   naquele ciclo. Enquanto não há resposta, conta como em curso.
// - Cliente sem resposta: tempo desde a última mensagem do cliente sem resposta, com a
//   conversa em `in_progress` ou `waiting`.
// - Fora do horário nenhum alerta é disparado (os tempos simplesmente não correm).
import { SLA_INDICATORS, SLA_TIMEZONE, type SlaIndicator, type SlaSettings } from './sla-settings.js';

export type TimelineEvent = {
  type: 'queue_entered' | 'claimed' | 'assigned' | 'waiting_started' | 'resumed' | 'closed';
  at: string;
};
export type SlaStatus = 'queue' | 'in_progress' | 'waiting' | 'closed';

export type SlaInput = {
  status: SlaStatus;
  events: TimelineEvent[];
  /** Primeira resposta de um usuário do CRM no ciclo atual (depois da última entrada na fila). */
  firstReplyAt?: string | null;
  /** Última mensagem do cliente e última resposta de um usuário do CRM. */
  lastCustomerMessageAt?: string | null;
  lastReplyAt?: string | null;
};

export type SlaLevel = 'ok' | 'attention' | 'breach';

export type SlaResult = {
  /** Agora está dentro do horário de atendimento? Fora dele, nenhum alerta. */
  withinHours: boolean;
  /** Segundos (dentro do horário) do que está correndo agora; null quando não se aplica. */
  running: Record<SlaIndicator, number | null>;
  /** Totais da conversa (segundos dentro do horário). */
  totals: { tme: number; tma: number; tmaWaiting: number; tpr: number | null };
  /** Nível de cada indicador em curso. Fora do horário, tudo `ok`. */
  levels: Record<SlaIndicator, SlaLevel>;
};

// ---------- horário de atendimento ----------

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SLA_TIMEZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
});

/** Data e hora locais (no fuso do CRM) de um instante. */
function localParts(ms: number) {
  const parts = Object.fromEntries(partsFormatter.formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}

/** Diferença (ms) entre o relógio local e o UTC naquele instante. */
function offsetAt(ms: number): number {
  const p = localParts(ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Instante UTC de uma data/hora local (no fuso do CRM). */
export function localToUtc(year: number, month: number, day: number, minutesOfDay: number): number {
  const guess = Date.UTC(year, month - 1, day) + minutesOfDay * MINUTE;
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}

const pad = (n: number) => String(n).padStart(2, '0');
const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Janelas de atendimento [início, fim) em UTC que tocam o intervalo [from, to). */
function windows(from: number, to: number, hours: NonNullable<SlaSettings['businessHours']>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const holidays = new Set(hours.holidays);
  const start = localParts(from);
  // Começa no dia local anterior para não perder janela que atravessa a meia-noite UTC.
  let cursor = Date.UTC(start.year, start.month - 1, start.day) - DAY;
  const last = to + DAY;
  for (; cursor <= last; cursor += DAY) {
    const date = new Date(cursor);
    const [y, m, d] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    if (holidays.has(`${y}-${pad(m)}-${pad(d)}`)) continue;
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const config = hours.days.find(item => item.day === weekday);
    if (!config) continue;
    const open = localToUtc(y, m, d, toMinutes(config.start));
    const close = localToUtc(y, m, d, toMinutes(config.end));
    if (close > from && open < to) out.push([open, close]);
  }
  return out;
}

/** Segundos de [from, to) que caem dentro do horário de atendimento. */
export function businessSeconds(from: number, to: number, settings: Pick<SlaSettings, 'businessHours'>): number {
  if (!(to > from)) return 0;
  if (!settings.businessHours) return Math.floor((to - from) / 1000);
  let total = 0;
  for (const [open, close] of windows(from, to, settings.businessHours)) {
    total += Math.max(0, Math.min(close, to) - Math.max(open, from));
  }
  return Math.floor(total / 1000);
}

/** O instante está dentro do horário de atendimento? */
export function isWithinHours(at: number, settings: Pick<SlaSettings, 'businessHours'>): boolean {
  if (!settings.businessHours) return true;
  return windows(at, at + 1, settings.businessHours).some(([open, close]) => at >= open && at < close);
}

// ---------- indicadores ----------

const parse = (value: string | null | undefined): number | null => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

function level(seconds: number | null, threshold: { attention: number; breach: number }): SlaLevel {
  if (seconds === null) return 'ok';
  if (seconds >= threshold.breach * 60) return 'breach';
  if (seconds >= threshold.attention * 60) return 'attention';
  return 'ok';
}

/** Calcula tempos e níveis de uma conversa no instante `now`. */
export function computeSla(input: SlaInput, settings: SlaSettings, now: number): SlaResult {
  const events = input.events
    .map(event => ({ type: event.type, at: parse(event.at) }))
    .filter((event): event is { type: TimelineEvent['type']; at: number } => event.at !== null && event.at <= now)
    .sort((a, b) => a.at - b.at);
  const seconds = (from: number, to: number) => businessSeconds(from, to, settings);

  let tme = 0, tma = 0, tmaWaiting = 0;
  let queueSince: number | null = null; // fila aberta
  let serviceSince: number | null = null; // atendimento aberto
  let waitingSince: number | null = null; // trecho em waiting dentro do atendimento
  let cycleStart: number | null = null; // última entrada na fila
  const closeService = (at: number) => {
    if (serviceSince !== null) tma += seconds(serviceSince, at);
    if (waitingSince !== null) tmaWaiting += seconds(waitingSince, at);
    serviceSince = null; waitingSince = null;
  };
  for (const event of events) {
    switch (event.type) {
      case 'queue_entered':
        closeService(event.at);
        if (queueSince === null) queueSince = event.at;
        cycleStart = event.at;
        break;
      case 'claimed':
      case 'assigned':
        if (queueSince !== null) { tme += seconds(queueSince, event.at); queueSince = null; }
        if (serviceSince === null) serviceSince = event.at;
        break;
      case 'waiting_started':
        if (serviceSince !== null && waitingSince === null) waitingSince = event.at;
        break;
      case 'resumed':
        if (waitingSince !== null) { tmaWaiting += seconds(waitingSince, event.at); waitingSince = null; }
        break;
      case 'closed':
        if (queueSince !== null) { tme += seconds(queueSince, event.at); queueSince = null; }
        closeService(event.at);
        break;
    }
  }

  const runningTme = queueSince !== null && input.status === 'queue' ? seconds(queueSince, now) : null;
  const runningTma = serviceSince !== null && (input.status === 'in_progress' || input.status === 'waiting') ? seconds(serviceSince, now) : null;
  const totalTme = tme + (runningTme ?? 0);
  const totalTma = tma + (runningTma ?? 0);
  const totalWaiting = tmaWaiting + (waitingSince !== null && runningTma !== null ? seconds(waitingSince, now) : 0);

  // TPR do ciclo atual: resposta depois da entrada na fila.
  const firstReply = parse(input.firstReplyAt);
  const replied = cycleStart !== null && firstReply !== null && firstReply >= cycleStart;
  const tprTotal = cycleStart !== null && replied ? seconds(cycleStart, firstReply!) : null;
  const runningTpr = cycleStart !== null && !replied && input.status !== 'closed' ? seconds(cycleStart, now) : null;

  // Cliente sem resposta: última mensagem do cliente depois da última resposta.
  const lastCustomer = parse(input.lastCustomerMessageAt);
  const lastReply = parse(input.lastReplyAt);
  const unanswered = lastCustomer !== null && lastCustomer <= now && (lastReply === null || lastReply < lastCustomer);
  const runningNoReply = unanswered && (input.status === 'in_progress' || input.status === 'waiting') ? seconds(lastCustomer!, now) : null;

  const running: Record<SlaIndicator, number | null> = { tme: runningTme, tpr: runningTpr, tma: runningTma, noReply: runningNoReply };
  const withinHours = isWithinHours(now, settings);
  const levels = {} as Record<SlaIndicator, SlaLevel>;
  for (const indicator of SLA_INDICATORS) levels[indicator] = withinHours ? level(running[indicator], settings.thresholds[indicator]) : 'ok';

  return { withinHours, running, totals: { tme: totalTme, tma: totalTma, tmaWaiting: totalWaiting, tpr: tprTotal }, levels };
}
