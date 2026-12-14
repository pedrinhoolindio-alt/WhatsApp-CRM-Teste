import { useCallback, useEffect, useRef, useState } from 'react';

// Cronômetros do atendimento, ao vivo. O servidor calcula os tempos (respeitando o expediente)
// a cada leitura; entre leituras, a tela soma os segundos localmente.
//  - Agora: o que está correndo (fila, cliente esperando resposta ou tempo de atendimento).
//  - 1ª resposta: da entrada na fila até a primeira resposta humana (boas-vindas não conta).
//  - Atendimento (TMA): desde que alguém pegou o atendimento.
//  - Aguardando cliente: desde a última mensagem do atendente sem resposta (não pesa contra ele).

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
  tmaSeconds: number | null;
  tmaAttentionSeconds: number;
  tmaBreachSeconds: number;
  customerWaitSeconds: number | null;
};
type Average = { count: number; averageSeconds: number | null };
export type CustomerWaitLimits = { followUpMinutes: number; closeMinutes: number };
type ApiFetch = (url: string, init?: RequestInit) => Promise<Response>;
type Level = SlaClock['level'];

export const CLOCK_LABELS: Record<SlaClock['indicator'], string> = {
  tme: 'Esperando na fila',
  tpr: 'Aguardando 1ª resposta',
  tma: 'Tempo de atendimento',
  noReply: 'Cliente esperando resposta'
};
export const LEVEL_LABELS: Record<Level, string> = { ok: 'No prazo', attention: 'Atenção', breach: 'Demora crítica' };
const STATUS_LABELS: Record<string, string> = { queue: 'Na fila', in_progress: 'Em atendimento', waiting: 'Aguardando cliente' };
const emptyAverage: Average = { count: 0, averageSeconds: null };
const average = (value: any): Average => ({ count: Number(value?.count) || 0, averageSeconds: typeof value?.averageSeconds === 'number' ? value.averageSeconds : null });

type State = {
  scope: 'all' | 'own'; clocks: Record<string, SlaClock>; list: SlaClock[]; fetchedAt: number;
  firstReplyToday: Average; tmaClosedToday: Average; customerWaitNow: Average; customerWait: CustomerWaitLimits;
};

export function useSlaClocks(apiFetch: ApiFetch, enabled: boolean) {
  const [state, setState] = useState<State>({ scope: 'own', clocks: {}, list: [], fetchedAt: Date.now(), firstReplyToday: emptyAverage, tmaClosedToday: emptyAverage, customerWaitNow: emptyAverage, customerWait: { followUpMinutes: 120, closeMinutes: 1440 } });
  const busy = useRef(false);
  const reload = useCallback(async () => {
    if (!enabled || busy.current) return;
    busy.current = true;
    try {
      const r = await apiFetch('/api/sla/clocks');
      if (!r.ok) return;
      const data = await r.json();
      const list: SlaClock[] = Array.isArray(data.clocks) ? data.clocks : [];
      setState({
        scope: data.scope === 'all' ? 'all' : 'own', list, clocks: Object.fromEntries(list.map(c => [c.conversationId, c])), fetchedAt: Date.now(),
        firstReplyToday: average(data.firstReplyToday), tmaClosedToday: average(data.tmaClosedToday), customerWaitNow: average(data.customerWaitNow),
        customerWait: { followUpMinutes: Number(data.customerWait?.followUpMinutes) || 120, closeMinutes: Number(data.customerWait?.closeMinutes) || 1440 }
      });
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

const levelOf = (seconds: number, attention: number, breach: number): Level => seconds >= breach ? 'breach' : seconds >= attention ? 'attention' : 'ok';
const tick = (base: number, fetchedAt: number, now: number) => Math.max(0, Math.floor(base + (now - fetchedAt) / 1000));

export function liveClock(clock: SlaClock, fetchedAt: number, now: number) {
  const seconds = tick(clock.elapsedSeconds, fetchedAt, now);
  return { seconds, level: levelOf(seconds, clock.attentionSeconds, clock.breachSeconds) };
}

export function liveFirstReply(clock: SlaClock, fetchedAt: number, now: number) {
  if (clock.firstReplySeconds !== null) {
    const seconds = clock.firstReplySeconds;
    return { seconds, done: true, level: levelOf(seconds, clock.firstReplyAttentionSeconds, clock.firstReplyBreachSeconds) };
  }
  if (clock.firstReplyRunningSeconds === null) return null;
  const seconds = tick(clock.firstReplyRunningSeconds, fetchedAt, now);
  return { seconds, done: false, level: levelOf(seconds, clock.firstReplyAttentionSeconds, clock.firstReplyBreachSeconds) };
}

export function liveTma(clock: SlaClock, fetchedAt: number, now: number) {
  if (clock.tmaSeconds === null) return null;
  const seconds = tick(clock.tmaSeconds, fetchedAt, now);
  return { seconds, level: levelOf(seconds, clock.tmaAttentionSeconds, clock.tmaBreachSeconds) };
}

/** Espera pelo cliente: neutro; "follow-up" depois do 1º limite; "sugerir encerrar" depois do 2º. */
export function liveCustomerWait(clock: SlaClock, fetchedAt: number, now: number, limits: CustomerWaitLimits) {
  if (clock.customerWaitSeconds === null) return null;
  const seconds = tick(clock.customerWaitSeconds, fetchedAt, now);
  const stage: 'waiting' | 'followUp' | 'close' = seconds >= limits.closeMinutes * 60 ? 'close' : seconds >= limits.followUpMinutes * 60 ? 'followUp' : 'waiting';
  return { seconds, stage };
}
const WAIT_TEXT = { waiting: 'Aguardando cliente', followUp: 'Hora do follow-up', close: 'Sugerido encerrar' };
const WAIT_CLASS = { waiting: 'sla-neutral', followUp: 'sla-attention', close: 'sla-breach' };

export function formatDuration(seconds: number) {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
const minutesText = (minutes: number) => minutes % 60 === 0 ? `${minutes / 60} h` : `${minutes} min`;

/** Item da lista: mostra o que importa agora (espera do cliente ou o cronômetro principal). */
export function ListClock({ clock, fetchedAt, limits }: { clock?: SlaClock; fetchedAt: number; limits: CustomerWaitLimits }) {
  const now = useNow();
  if (!clock) return null;
  const wait = liveCustomerWait(clock, fetchedAt, now, limits);
  if (wait) return <span className={`sla-timer compact ${WAIT_CLASS[wait.stage]}`} title={`${WAIT_TEXT[wait.stage]}: o cliente não respondeu à última mensagem há ${formatDuration(wait.seconds)}`}>⏳ <b>{formatDuration(wait.seconds)}</b></span>;
  const { seconds, level } = liveClock(clock, fetchedAt, now);
  return <span className={`sla-timer compact sla-${level}`} title={`${CLOCK_LABELS[clock.indicator]}: ${formatDuration(seconds)} · ${LEVEL_LABELS[level]}`}><span className="sla-timer-dot"/><b>{formatDuration(seconds)}</b></span>;
}

/** Faixa própria logo abaixo do cabeçalho do chat (pedido do Pedro, 14/12): antes os
 * cronômetros ficavam espremidos embaixo do telefone e o cabeçalho de altura fixa cortava o
 * nome do cliente e parte das pílulas. Cada pílula diz o que mede, o tempo e o estado em
 * texto (no prazo / atenção / demora crítica), nunca só pela cor. */
export function ChatClocks({ clock, fetchedAt, limits }: { clock?: SlaClock; fetchedAt: number; limits: CustomerWaitLimits }) {
  const now = useNow();
  if (!clock) return null;
  const wait = liveCustomerWait(clock, fetchedAt, now, limits);
  const main = liveClock(clock, fetchedAt, now);
  const reply = liveFirstReply(clock, fetchedAt, now);
  const tma = liveTma(clock, fetchedAt, now);
  return (
    <div className="chat-sla-bar" role="group" aria-label="Tempos deste atendimento">
      <span className="chat-sla-row">
        {wait ? (
          <span className={`sla-timer ${WAIT_CLASS[wait.stage]}`} title={`O cliente não respondeu à sua última mensagem. Follow-up em ${minutesText(limits.followUpMinutes)}, sugestão de encerrar em ${minutesText(limits.closeMinutes)}. Esse tempo não conta contra o atendente.`}>
            <span aria-hidden="true">⏳</span><span className="sla-timer-label">{WAIT_TEXT[wait.stage]}</span><b>{formatDuration(wait.seconds)}</b>
          </span>
        ) : clock.indicator !== 'tma' && (
          <span className={`sla-timer sla-${main.level}`} title={`Atenção em ${Math.round(clock.attentionSeconds / 60)} min, crítico em ${Math.round(clock.breachSeconds / 60)} min`}>
            <span className="sla-timer-dot"/><span className="sla-timer-label">{CLOCK_LABELS[clock.indicator]}</span><b>{formatDuration(main.seconds)}</b><span className="sla-timer-state">{LEVEL_LABELS[main.level]}</span>
          </span>
        )}
        {reply && clock.indicator !== 'tme' && (
          <span className={`sla-timer sla-${reply.level}`} title="Primeira resposta humana pelo CRM, desde que o atendimento foi assumido. A boas-vindas automática não conta.">
            <span className="sla-timer-dot"/><span className="sla-timer-label">{reply.done ? '1ª resposta' : 'Sem 1ª resposta'}</span><b>{formatDuration(reply.seconds)}</b><span className="sla-timer-state">{LEVEL_LABELS[reply.level]}</span>
          </span>
        )}
        {tma && (
          <span className={`sla-timer sla-${tma.level}`} title={`Tempo de atendimento desde que foi pego. Atenção em ${Math.round(clock.tmaAttentionSeconds / 60)} min, crítico em ${Math.round(clock.tmaBreachSeconds / 60)} min.`}>
            <span className="sla-timer-dot"/><span className="sla-timer-label">Atendimento</span><b>{formatDuration(tma.seconds)}</b><span className="sla-timer-state">{LEVEL_LABELS[tma.level]}</span>
          </span>
        )}
      </span>
    </div>
  );
}

/** Aviso no chat quando o cliente passou do limite sem responder: sugere encerrar (não encerra sozinho). */
export function CustomerWaitHint({ clock, fetchedAt, limits, onClose }: { clock?: SlaClock; fetchedAt: number; limits: CustomerWaitLimits; onClose: () => void }) {
  const now = useNow(5000);
  if (!clock) return null;
  const wait = liveCustomerWait(clock, fetchedAt, now, limits);
  if (!wait || wait.stage === 'waiting') return null;
  return wait.stage === 'close' ? (
    <div className="customer-wait-hint close"><span>O cliente não responde há <b>{formatDuration(wait.seconds)}</b>. Que tal encerrar como "Sem resposta do cliente"?</span><button type="button" onClick={onClose}>Encerrar como sem resposta</button></div>
  ) : (
    <div className="customer-wait-hint"><span>O cliente não responde há <b>{formatDuration(wait.seconds)}</b>. Hora de mandar um follow-up.</span></div>
  );
}

/** Painel do supervisor: todos os atendimentos abertos e seus três tempos, piores primeiro. */
export function SlaBoard({ clocks, fetchedAt, onOpen, firstReplyToday, tmaClosedToday, customerWaitNow, limits }: {
  clocks: SlaClock[]; fetchedAt: number; onOpen: (conversationId: string) => void;
  firstReplyToday?: Average; tmaClosedToday?: Average; customerWaitNow?: Average; limits: CustomerWaitLimits;
}) {
  const now = useNow();
  const rows = clocks.map(c => ({ c, ...liveClock(c, fetchedAt, now), wait: liveCustomerWait(c, fetchedAt, now, limits) }))
    .map(r => ({ ...r, level: (r.wait ? 'ok' : r.level) as Level }))
    .sort((a, b) => ({ breach: 0, attention: 1, ok: 2 }[a.level] - { breach: 0, attention: 1, ok: 2 }[b.level]) || b.seconds - a.seconds);
  const count = (level: Level) => rows.filter(r => r.level === level && !r.wait).length;
  const avg = (value?: Average) => value?.averageSeconds != null ? formatDuration(value.averageSeconds) : '—';
  return (
    <div className="sla-board">
      <div className="sla-board-head">
        <span><b>Painel de SLA ao vivo</b><small>Todos os atendimentos abertos, com os tempos correndo agora. Atualiza sozinho.</small></span>
        <div className="sla-board-totals">
          <span className="sla-timer sla-breach"><span className="sla-timer-dot"/><b>{count('breach')}</b><span>Demora crítica</span></span>
          <span className="sla-timer sla-attention"><span className="sla-timer-dot"/><b>{count('attention')}</b><span>Atenção</span></span>
          <span className="sla-timer sla-ok"><span className="sla-timer-dot"/><b>{count('ok')}</b><span>No prazo</span></span>
          <span className="sla-timer sla-neutral">⏳ <b>{rows.filter(r => r.wait).length}</b><span>Aguardando cliente</span></span>
        </div>
      </div>
      <div className="sla-board-averages">
        <div title="Da entrada na fila até a primeira resposta humana, nos atendimentos respondidos hoje. A boas-vindas não conta."><small>1ª resposta (média hoje)</small><b>{avg(firstReplyToday)}</b><span>{firstReplyToday?.count || 0} atendimento(s)</span></div>
        <div title="Tempo de atendimento dos atendimentos encerrados hoje."><small>Tempo de atendimento (média hoje)</small><b>{avg(tmaClosedToday)}</b><span>{tmaClosedToday?.count || 0} encerrado(s)</span></div>
        <div title="Há quanto tempo, em média, os clientes não respondem à última mensagem do atendente."><small>Espera pelo cliente (média agora)</small><b>{avg(customerWaitNow)}</b><span>{customerWaitNow?.count || 0} cliente(s) sem responder</span></div>
      </div>
      {rows.length === 0 ? <p className="sla-board-empty">Nenhum atendimento aberto agora.</p> : (
        <table className="sla-board-table">
          <thead><tr><th>Cliente</th><th>Atendente</th><th>Situação</th><th>Correndo agora</th><th>Estado</th><th>1ª resposta</th><th>Atendimento</th><th>Espera pelo cliente</th></tr></thead>
          <tbody>
            {rows.map(({ c, seconds, level, wait }) => {
              const reply = liveFirstReply(c, fetchedAt, now);
              const tma = liveTma(c, fetchedAt, now);
              return (
                <tr key={c.conversationId} className={wait ? 'sla-row-wait' : `sla-row-${level}`} onClick={() => onOpen(c.conversationId)} title="Abrir conversa">
                  <td>{c.name}</td>
                  <td>{c.assignedName || '—'}</td>
                  <td>{STATUS_LABELS[c.status] || c.status}</td>
                  <td>{wait ? 'Aguardando cliente' : CLOCK_LABELS[c.indicator]}</td>
                  <td>{wait ? <span className={`sla-timer ${WAIT_CLASS[wait.stage]}`}><span>{WAIT_TEXT[wait.stage]}</span></span> : <span className={`sla-timer sla-${level}`}><span className="sla-timer-dot"/><span>{LEVEL_LABELS[level]}</span></span>}</td>
                  <td>{reply ? <span className={`sla-board-time sla-text-${reply.level}`}>{formatDuration(reply.seconds)}{reply.done ? '' : ' (aguardando)'}</span> : '—'}</td>
                  <td>{tma ? <span className={`sla-board-time sla-text-${tma.level}`}>{formatDuration(tma.seconds)}</span> : c.indicator === 'tme' ? <span className={`sla-board-time sla-text-${level}`}>na fila {formatDuration(seconds)}</span> : '—'}</td>
                  <td>{wait ? <span className="sla-board-time">{formatDuration(wait.seconds)}</span> : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Configuração dos limites da espera pelo cliente (administrador). */
export function CustomerWaitSettings({ apiFetch }: { apiFetch: ApiFetch }) {
  const [followUp, setFollowUp] = useState('2');
  const [close, setClose] = useState('24');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiFetch('/api/admin/customer-wait').then(r => r.json()).then(data => {
      if (data.followUpMinutes) setFollowUp(String(data.followUpMinutes / 60));
      if (data.closeMinutes) setClose(String(data.closeMinutes / 60));
    }).catch(() => setStatus('Não foi possível carregar.'));
  }, []);
  async function save() {
    setBusy(true); setStatus('');
    try {
      const toMinutes = (v: string) => Math.round(Number(v.replace(',', '.')) * 60);
      const r = await apiFetch('/api/admin/customer-wait', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ followUpMinutes: toMinutes(followUp), closeMinutes: toMinutes(close) }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Falha ao salvar.');
      setStatus('Salvo.');
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Falha ao salvar.'); }
    finally { setBusy(false); }
  }
  return (
    <section className="customer-wait-settings cfg-card" aria-labelledby="cfg-customer-wait-title">
      <div className="cfg-card-head">
        <h3 id="cfg-customer-wait-title">Espera pelo cliente</h3>
        <p>Conta desde a última mensagem do atendente que o cliente não respondeu. Não pesa contra o atendente. O CRM nunca encerra sozinho: ele só avisa.</p>
      </div>
      <div className="customer-wait-fields">
        <label className="cfg-field"><span>Lembrar de fazer follow-up depois de (horas)</span><input inputMode="decimal" value={followUp} onChange={e => setFollowUp(e.target.value)}/></label>
        <label className="cfg-field"><span>Sugerir encerrar como "Sem resposta" depois de (horas)</span><input inputMode="decimal" value={close} onChange={e => setClose(e.target.value)}/></label>
      </div>
      <div className="welcome-actions cfg-actions"><button type="button" onClick={save} disabled={busy}>{busy ? 'Salvando...' : 'Salvar espera pelo cliente'}</button>{status && <small role="status">{status}</small>}</div>
    </section>
  );
}
