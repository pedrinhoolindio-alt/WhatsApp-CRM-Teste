import { useCallback, useEffect, useRef, useState } from 'react';

// Temporizadores de SLA ao vivo. O servidor calcula o tempo (respeitando o expediente) a cada
// leitura; entre leituras, a tela soma os segundos localmente.

export type SlaClock = {
  conversationId: string;
  indicator: 'tme' | 'tpr' | 'tma' | 'noReply';
  level: 'ok' | 'attention' | 'breach';
  elapsedSeconds: number;
  attentionSeconds: number;
  breachSeconds: number;
  name: string;
  status: string;
  assignedName: string | null;
  firstReplySeconds: number | null;
  firstReplyRunningSeconds: number | null;
  firstReplyAttentionSeconds: number;
  firstReplyBreachSeconds: number;
};
type FirstReplyToday = { count: number; averageSeconds: number | null };
type ApiFetch = (url: string, init?: RequestInit) => Promise<Response>;

export const CLOCK_LABELS: Record<SlaClock['indicator'], string> = {
  tme: 'Esperando na fila',
  tpr: 'Aguardando 1ª resposta',
  tma: 'Tempo de atendimento',
  noReply: 'Cliente sem resposta'
};
export const LEVEL_LABELS: Record<SlaClock['level'], string> = { ok: 'No prazo', attention: 'Atenção', breach: 'Demora crítica' };
const STATUS_LABELS: Record<string, string> = { queue: 'Na fila', in_progress: 'Em atendimento', waiting: 'Aguardando cliente' };

export function useSlaClocks(apiFetch: ApiFetch, enabled: boolean) {
  const [state, setState] = useState<{ scope: 'all' | 'own'; clocks: Record<string, SlaClock>; list: SlaClock[]; fetchedAt: number; firstReplyToday: FirstReplyToday }>({ scope: 'own', clocks: {}, list: [], fetchedAt: Date.now(), firstReplyToday: { count: 0, averageSeconds: null } });
  const busy = useRef(false);
  const reload = useCallback(async () => {
    if (!enabled || busy.current) return;
    busy.current = true;
    try {
      const r = await apiFetch('/api/sla/clocks');
      if (!r.ok) return;
      const data = await r.json();
      const list: SlaClock[] = Array.isArray(data.clocks) ? data.clocks : [];
      setState({ scope: data.scope === 'all' ? 'all' : 'own', list, clocks: Object.fromEntries(list.map(c => [c.conversationId, c])), fetchedAt: Date.now(), firstReplyToday: { count: Number(data.firstReplyToday?.count) || 0, averageSeconds: typeof data.firstReplyToday?.averageSeconds === 'number' ? data.firstReplyToday.averageSeconds : null } });
    } catch { /* tenta de novo na próxima volta */ }
    finally { busy.current = false; }
  }, [apiFetch, enabled]);
  useEffect(() => {
    if (!enabled) return;
    void reload();
    const timer = setInterval(() => { void reload(); }, 20_000);
    return () => clearInterval(timer);
  }, [reload, enabled]);
  return { ...state, reload };
}

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return now;
}

export function liveClock(clock: SlaClock, fetchedAt: number, now: number) {
  const seconds = Math.max(0, Math.floor(clock.elapsedSeconds + (now - fetchedAt) / 1000));
  const level: SlaClock['level'] = seconds >= clock.breachSeconds ? 'breach' : seconds >= clock.attentionSeconds ? 'attention' : 'ok';
  return { seconds, level };
}

export function formatDuration(seconds: number) {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function liveFirstReply(clock: SlaClock, fetchedAt: number, now: number) {
  if (clock.firstReplySeconds !== null) {
    const seconds = clock.firstReplySeconds;
    return { seconds, done: true, level: (seconds >= clock.firstReplyBreachSeconds ? 'breach' : seconds >= clock.firstReplyAttentionSeconds ? 'attention' : 'ok') as SlaClock['level'] };
  }
  if (clock.firstReplyRunningSeconds === null) return null;
  const seconds = Math.max(0, Math.floor(clock.firstReplyRunningSeconds + (now - fetchedAt) / 1000));
  return { seconds, done: false, level: (seconds >= clock.firstReplyBreachSeconds ? 'breach' : seconds >= clock.firstReplyAttentionSeconds ? 'attention' : 'ok') as SlaClock['level'] };
}

/** Tempo da primeira resposta humana (a boas-vindas automática não conta). */
export function FirstReplyChip({ clock, fetchedAt }: { clock?: SlaClock; fetchedAt: number }) {
  const now = useNow();
  if (!clock || clock.indicator === 'tme') return null;
  const reply = liveFirstReply(clock, fetchedAt, now);
  if (!reply) return null;
  return (
    <span className={`sla-timer sla-${reply.level}`} title="Primeira resposta humana pelo CRM, contada desde a entrada na fila. A boas-vindas automática não conta.">
      <b>{formatDuration(reply.seconds)}</b><span>{reply.done ? '1ª resposta' : 'Sem 1ª resposta'}</span>
    </span>
  );
}

/** Chip do temporizador. compact = só o tempo (lista de conversas); senão, tempo + o que mede + estado. */
export function SlaTimer({ clock, fetchedAt, compact = false }: { clock?: SlaClock; fetchedAt: number; compact?: boolean }) {
  const now = useNow();
  if (!clock) return null;
  const { seconds, level } = liveClock(clock, fetchedAt, now);
  const title = `${CLOCK_LABELS[clock.indicator]}: ${formatDuration(seconds)} · ${LEVEL_LABELS[level]} (atenção em ${Math.round(clock.attentionSeconds / 60)} min, crítico em ${Math.round(clock.breachSeconds / 60)} min)`;
  return (
    <span className={`sla-timer sla-${level}${compact ? ' compact' : ''}`} title={title}>
      <span className="sla-timer-dot"/>
      <b>{formatDuration(seconds)}</b>
      {!compact && <span>{CLOCK_LABELS[clock.indicator]} · {LEVEL_LABELS[level]}</span>}
    </span>
  );
}

/** Painel do supervisor: todos os atendimentos abertos e seus temporizadores, piores primeiro. */
export function SlaBoard({ clocks, fetchedAt, onOpen, firstReplyToday }: { clocks: SlaClock[]; fetchedAt: number; onOpen: (conversationId: string) => void; firstReplyToday?: FirstReplyToday }) {
  const now = useNow();
  const rows = clocks.map(c => ({ c, ...liveClock(c, fetchedAt, now) }))
    .sort((a, b) => ({ breach: 0, attention: 1, ok: 2 }[a.level] - { breach: 0, attention: 1, ok: 2 }[b.level]) || b.seconds - a.seconds);
  const count = (level: SlaClock['level']) => rows.filter(r => r.level === level).length;
  return (
    <div className="sla-board">
      <div className="sla-board-head">
        <span><b>Painel de SLA ao vivo</b><small>Todos os atendimentos abertos, com o tempo correndo agora. Atualiza sozinho.</small></span>
        <div className="sla-board-totals">
          <span className="sla-timer sla-breach"><span className="sla-timer-dot"/><b>{count('breach')}</b><span>Demora crítica</span></span>
          <span className="sla-timer sla-attention"><span className="sla-timer-dot"/><b>{count('attention')}</b><span>Atenção</span></span>
          <span className="sla-timer sla-ok"><span className="sla-timer-dot"/><b>{count('ok')}</b><span>No prazo</span></span>
          <span className="sla-timer sla-neutral" title="Média do tempo até a primeira resposta humana, nos atendimentos respondidos hoje. A boas-vindas automática não conta."><b>{firstReplyToday?.averageSeconds != null ? formatDuration(firstReplyToday.averageSeconds) : '—'}</b><span>Média da 1ª resposta hoje{firstReplyToday?.count ? ` (${firstReplyToday.count})` : ''}</span></span>
        </div>
      </div>
      {rows.length === 0 ? <p className="sla-board-empty">Nenhum atendimento aberto agora.</p> : (
        <table className="sla-board-table">
          <thead><tr><th>Cliente</th><th>Atendente</th><th>Situação</th><th>O que está medindo</th><th>Tempo</th><th>Estado</th><th>1ª resposta</th></tr></thead>
          <tbody>
            {rows.map(({ c, seconds, level }) => (
              <tr key={c.conversationId} className={`sla-row-${level}`} onClick={() => onOpen(c.conversationId)} title="Abrir conversa">
                <td>{c.name}</td>
                <td>{c.assignedName || '—'}</td>
                <td>{STATUS_LABELS[c.status] || c.status}</td>
                <td>{CLOCK_LABELS[c.indicator]}</td>
                <td className="sla-board-time">{formatDuration(seconds)}</td>
                <td><span className={`sla-timer sla-${level}`}><span className="sla-timer-dot"/><span>{LEVEL_LABELS[level]}</span></span></td>
                <td>{(() => { const r = liveFirstReply(c, fetchedAt, now); return r ? <span className={`sla-first-reply sla-text-${r.level}`}>{formatDuration(r.seconds)}{r.done ? '' : ' (aguardando)'}</span> : '—'; })()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
