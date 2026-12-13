// F1.8 — ADR-002, seção 8A (PR 7b): cálculo puro dos indicadores e alertas SLA.
import type { AssignmentRecord, ServiceTimelineEvent, StoredConversation } from '../crm/types.js';
import type { SlaSettings, SlaIndicator } from './sla-settings.js';

export type SlaAlert = {
  conversationId: string;
  indicator: SlaIndicator;
  level: 'attention' | 'breach';
  elapsedSeconds: number;
  thresholdSeconds: number;
};

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };
const formatters = new Map<string, Intl.DateTimeFormat>();
function partsAt(epochMs: number, timezone: string): LocalParts {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    formatters.set(timezone, formatter);
  }
  const values = Object.fromEntries(formatter.formatToParts(new Date(epochMs)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second };
}
const dateKey = (p: LocalParts) => `${String(p.year).padStart(4,'0')}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;
function parseDateKey(key: string) {
  const [year, month, day] = key.split('-').map(Number);
  return { year, month, day };
}
function addDate(key: string, days: number) {
  const p = parseDateKey(key);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return dateKey({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: 0, minute: 0, second: 0 });
}
function localDateTimeToEpoch(date: string, time: string, timezone: string): number {
  const { year, month, day } = parseDateKey(date);
  const [hour, minute] = time.split(':').map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = target;
  // Resolve local wall time to UTC using the IANA timezone offset; converges in at most a few passes.
  for (let i = 0; i < 4; i++) {
    const p = partsAt(guess, timezone);
    const represented = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const delta = target - represented;
    if (!delta) break;
    guess += delta;
  }
  return guess;
}

/** Segundos efetivos dentro do expediente. Com expediente null, conta 24x7. */
export function businessSecondsBetween(start: string | number, end: string | number, settings: SlaSettings): number {
  const from = typeof start === 'number' ? start : Date.parse(start);
  const to = typeof end === 'number' ? end : Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  if (settings.businessHours === null) return Math.floor((to - from) / 1000);
  const holidays = new Set(settings.businessHours.holidays);
  let day = dateKey(partsAt(from, settings.timezone));
  const lastDay = dateKey(partsAt(to, settings.timezone));
  let totalMs = 0;
  // Limite defensivo: datas válidas em dados operacionais não devem exigir iteração ilimitada.
  for (let guard = 0; day <= lastDay && guard < 36600; guard++, day = addDate(day, 1)) {
    if (holidays.has(day)) continue;
    const { year, month, day: dayOfMonth } = parseDateKey(day);
    const weekday = new Date(Date.UTC(year, month - 1, dayOfMonth)).getUTCDay();
    const schedule = settings.businessHours.days.find(item => item.day === weekday);
    if (!schedule) continue;
    const open = localDateTimeToEpoch(day, schedule.start, settings.timezone);
    const close = localDateTimeToEpoch(day, schedule.end, settings.timezone);
    totalMs += Math.max(0, Math.min(to, close) - Math.max(from, open));
  }
  return Math.floor(totalMs / 1000);
}

const validAt = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : null;
};
function orderedEvents(record?: AssignmentRecord): ServiceTimelineEvent[] {
  return [...(record?.serviceEvents ?? [])].filter(e => validAt(e.at) !== null).sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
}
function elapsed(start: number, now: number, settings: SlaSettings) {
  return businessSecondsBetween(start, now, settings);
}
function levelFor(indicator: SlaIndicator, seconds: number, settings: SlaSettings): SlaAlert['level'] | null {
  const limits = settings.thresholds[indicator];
  if (seconds >= limits.breach * 60) return 'breach';
  if (seconds >= limits.attention * 60) return 'attention';
  return null;
}

export function calculateConversationSla(
  conversation: StoredConversation,
  assignment: AssignmentRecord | undefined,
  settings: SlaSettings,
  now: number | Date = Date.now()
): SlaAlert[] {
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(nowMs)) return [];
  const events = orderedEvents(assignment);
  const status = assignment?.status ?? conversation.status ?? 'queue';
  const alerts: SlaAlert[] = [];
  const add = (indicator: SlaIndicator, seconds: number) => {
    const level = levelFor(indicator, seconds, settings);
    if (!level) return;
    alerts.push({
      conversationId: conversation.id, indicator, level, elapsedSeconds: seconds,
      thresholdSeconds: settings.thresholds[indicator][level] * 60
    });
  };

  // TME: somente a espera atualmente aberta. Retornos à fila iniciam novo ciclo.
  if (status === 'queue') {
    const lastQueue = [...events].reverse().find(e => e.type === 'queue_entered');
    if (lastQueue) add('tme', elapsed(Date.parse(lastQueue.at), nowMs, settings));
  }

  // TPR: só começa quando o atendente pega/inicia a conversa (claimed).
  // Entrada na fila mede TME; mensagem automática anterior ao claim não conta como resposta humana.
  // Transferência (assigned) não reinicia o relógio; retorno à fila exige um novo claim.
  const lastQueueAt = [...events].reverse().find(e => e.type === 'queue_entered');
  const lastClaim = [...events].reverse().find(e => e.type === 'claimed'
    && (!lastQueueAt || Date.parse(e.at) >= Date.parse(lastQueueAt.at)));
  const firstReplyAt = validAt(assignment?.firstReplyAt);
  if (lastClaim && status !== 'closed' && (firstReplyAt === null || firstReplyAt < Date.parse(lastClaim.at) || firstReplyAt > nowMs)) {
    add('tpr', elapsed(Date.parse(lastClaim.at), nowMs, settings));
  }

  // TMA: soma dos intervalos de atendimento. Waiting continua dentro do intervalo.
  let activeStart: number | null = null;
  let closedSeconds = 0;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (event.type === 'claimed' && activeStart === null) activeStart = at;
    else if (event.type === 'assigned' && activeStart === null) activeStart = at;
    else if ((event.type === 'queue_entered' || event.type === 'closed') && activeStart !== null) {
      closedSeconds += elapsed(activeStart, at, settings);
      activeStart = null;
    }
  }
  if (activeStart !== null && (status === 'in_progress' || status === 'waiting')) {
    add('tma', closedSeconds + elapsed(activeStart, nowMs, settings));
  }

  // Cliente sem resposta: usa marcos explícitos. Mensagens enviadas pelo celular não contam
  // como resposta do CRM; timestamps ausentes em registros antigos não são inventados.
  if (status === 'in_progress' || status === 'waiting') {
    const lastCustomerAt = validAt(assignment?.lastCustomerMessageAt);
    const lastReplyAt = validAt(assignment?.lastReplyAt);
    if (lastCustomerAt !== null && lastCustomerAt <= nowMs && (lastReplyAt === null || lastReplyAt < lastCustomerAt || lastReplyAt > nowMs)) {
      add('noReply', elapsed(lastCustomerAt, nowMs, settings));
    }
  }
  return alerts;
}

export function calculateSlaAlerts(
  conversations: Iterable<StoredConversation>,
  assignments: Map<string, AssignmentRecord>,
  settings: SlaSettings,
  now: number | Date = Date.now()
): SlaAlert[] {
  const out: SlaAlert[] = [];
  for (const conversation of conversations) {
    if (conversation.id === 'demo-1') continue;
    out.push(...calculateConversationSla(conversation, assignments.get(conversation.id), settings, now));
  }
  return out;
}

/** Relógio ao vivo de um atendimento aberto: qual tempo está correndo agora e em que nível. */
export type SlaClock = {
  conversationId: string;
  indicator: SlaIndicator;
  level: 'ok' | 'attention' | 'breach';
  elapsedSeconds: number;
  attentionSeconds: number;
  breachSeconds: number;
  /** Tempo até a primeira resposta humana pelo CRM neste ciclo (a boas-vindas automática não conta).
   * null enquanto ninguém respondeu; aí firstReplyRunningSeconds traz o tempo correndo. */
  firstReplySeconds: number | null;
  firstReplyRunningSeconds: number | null;
  firstReplyAttentionSeconds: number;
  firstReplyBreachSeconds: number;
  /** Tempo de atendimento acumulado (null antes de alguém pegar). */
  tmaSeconds: number | null;
  tmaAttentionSeconds: number;
  tmaBreachSeconds: number;
  /** Segundos desde a última mensagem do atendente sem resposta do cliente (null se não está esperando o cliente). */
  customerWaitSeconds: number | null;
};

/** Primeira resposta humana de um ciclo: do claim do atendente até a 1ª resposta do CRM. */
export function firstReplyOf(assignment: AssignmentRecord | undefined, settings: SlaSettings, nowMs: number) {
  const events = orderedEvents(assignment);
  const lastQueue = [...events].reverse().find(e => e.type === 'queue_entered');
  const claim = [...events].reverse().find(e => e.type === 'claimed'
    && (!lastQueue || Date.parse(e.at) >= Date.parse(lastQueue.at)));
  if (!claim) return { seconds: null as number | null, running: null as number | null };
  const start = Date.parse(claim.at);
  const firstReplyAt = validAt(assignment?.firstReplyAt);
  if (firstReplyAt !== null && firstReplyAt >= start && firstReplyAt <= nowMs) return { seconds: elapsed(start, firstReplyAt, settings), running: null };
  return { seconds: null, running: elapsed(start, nowMs, settings) };
}

/** Tempo de atendimento (TMA): soma dos intervalos entre pegar/atribuir e voltar à fila/encerrar. */
export function tmaSecondsOf(assignment: AssignmentRecord | undefined, settings: SlaSettings, nowMs: number): number | null {
  let activeStart: number | null = null;
  let total = 0;
  let any = false;
  for (const event of orderedEvents(assignment)) {
    const at = Date.parse(event.at);
    if ((event.type === 'claimed' || event.type === 'assigned') && activeStart === null) { activeStart = at; any = true; }
    else if ((event.type === 'queue_entered' || event.type === 'closed') && activeStart !== null) {
      total += elapsed(activeStart, at, settings);
      activeStart = null;
    }
  }
  if (activeStart !== null) total += elapsed(activeStart, nowMs, settings);
  return any ? total : null;
}

export function calculateConversationClock(
  conversation: StoredConversation,
  assignment: AssignmentRecord | undefined,
  settings: SlaSettings,
  now: number | Date = Date.now()
): SlaClock | null {
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(nowMs)) return null;
  const status = assignment?.status ?? conversation.status ?? 'queue';
  if (status === 'closed') return null;
  const events = orderedEvents(assignment);
  const firstReply = firstReplyOf(assignment, settings, nowMs);
  const tma = status === 'queue' ? null : tmaSecondsOf(assignment, settings, nowMs);
  const lastCustomerAt = validAt(assignment?.lastCustomerMessageAt);
  const lastReplyAt = validAt(assignment?.lastReplyAt);
  // Aguardando cliente: o atendente mandou a última mensagem (pelo CRM) e o cliente não respondeu.
  // Conta em horas corridas e não pesa contra o atendente.
  const customerWaitSeconds = status !== 'queue' && lastReplyAt !== null && lastReplyAt <= nowMs && (lastCustomerAt === null || lastCustomerAt < lastReplyAt)
    ? Math.floor((nowMs - lastReplyAt) / 1000) : null;
  const make = (indicator: SlaIndicator, seconds: number): SlaClock => ({
    firstReplySeconds: firstReply.seconds,
    firstReplyRunningSeconds: firstReply.running,
    firstReplyAttentionSeconds: settings.thresholds.tpr.attention * 60,
    firstReplyBreachSeconds: settings.thresholds.tpr.breach * 60,
    tmaSeconds: tma,
    tmaAttentionSeconds: settings.thresholds.tma.attention * 60,
    tmaBreachSeconds: settings.thresholds.tma.breach * 60,
    customerWaitSeconds,
    conversationId: conversation.id,
    indicator,
    level: levelFor(indicator, seconds, settings) ?? 'ok',
    elapsedSeconds: seconds,
    attentionSeconds: settings.thresholds[indicator].attention * 60,
    breachSeconds: settings.thresholds[indicator].breach * 60
  });
  if (status === 'queue') {
    const lastQueue = [...events].reverse().find(e => e.type === 'queue_entered');
    return lastQueue ? make('tme', elapsed(Date.parse(lastQueue.at), nowMs, settings)) : null;
  }
  // Em atendimento: o que importa é o cliente esperando resposta; senão, mostra o TMA.
  if (lastCustomerAt !== null && lastCustomerAt <= nowMs && (lastReplyAt === null || lastReplyAt < lastCustomerAt || lastReplyAt > nowMs)) {
    return make('noReply', elapsed(lastCustomerAt, nowMs, settings));
  }
  if (tma === null) return null;
  return make('tma', tma);
}
