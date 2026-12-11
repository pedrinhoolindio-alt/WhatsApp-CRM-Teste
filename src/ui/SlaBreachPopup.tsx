// Aviso na tela de tempo estourado e de lead novo entregue automaticamente.
// Acessível (baixa visão): texto grande, contraste alto, ícone + palavra "ATRASADO" (nunca só cor),
// role="alertdialog" para leitor de tela, botões grandes e foco no botão principal.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, UserPlus } from 'lucide-react';
import { POPUP_INDICATOR_TEXT, alertKey, formatWait, popupAlerts, pruneAcknowledged, REMIND_MS, type PopupAlert } from './sla-popup';

const ACK_STORAGE = 'pulse-crm-sla-ack';

function readAck(): Record<string, number> {
  try { const raw = JSON.parse(sessionStorage.getItem(ACK_STORAGE) || '{}'); return raw && typeof raw === 'object' ? raw : {}; } catch { return {}; }
}

/** Bipe curto para chamar atenção (falha em silêncio se o navegador bloquear o som). */
function beep() {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.value = 0.08;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
    osc.onended = () => ctx.close?.();
  } catch { /* sem som: o aviso visual continua */ }
}

export function SlaBreachPopup({ alerts, nameOf, onOpen, assigned, onAssignedSeen }: {
  alerts: PopupAlert[];
  nameOf: (conversationId: string) => string;
  onOpen: (conversationId: string) => void;
  /** Lead novo entregue automaticamente a este atendente. */
  assigned: { conversationId: string; name: string } | null;
  onAssignedSeen: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState<Record<string, number>>(readAck);
  const [now, setNow] = useState(() => Date.now());
  const primaryRef = useRef<HTMLButtonElement>(null);
  const lastBeepKeys = useRef('');

  // Relógio para o lembrete voltar depois do "Ciente".
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  useEffect(() => { setAcknowledged(current => pruneAcknowledged(alerts, current)); }, [alerts]);
  useEffect(() => { try { sessionStorage.setItem(ACK_STORAGE, JSON.stringify(acknowledged)); } catch { /* só nesta tela */ } }, [acknowledged]);

  const visible = useMemo(() => popupAlerts(alerts, acknowledged, now), [alerts, acknowledged, now]);
  const keys = visible.map(alertKey).join('|');
  useEffect(() => {
    if ((keys && keys !== lastBeepKeys.current) || assigned) { beep(); primaryRef.current?.focus(); }
    lastBeepKeys.current = keys;
  }, [keys, assigned?.conversationId]);

  // Título da aba pisca a contagem, para quem está em outra aba.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+ atrasado[s]?\) /, '');
    document.title = visible.length ? `(${visible.length} atrasado${visible.length > 1 ? 's' : ''}) ${base}` : base;
  }, [visible.length]);

  if (!visible.length && !assigned) return null;

  const acknowledge = (items: PopupAlert[]) => setAcknowledged(current => {
    const next = { ...current };
    for (const item of items) next[alertKey(item)] = Date.now();
    return next;
  });
  const top = visible[0];

  if (!top && assigned) {
    return <div className="sla-popup sla-popup-info" role="alertdialog" aria-modal="false" aria-labelledby="lead-assigned-title" aria-describedby="lead-assigned-text">
      <div className="sla-popup-head"><UserPlus size={26} aria-hidden="true"/><h2 id="lead-assigned-title">NOVO LEAD PARA VOCÊ</h2></div>
      <p id="lead-assigned-text"><b>{assigned.name}</b> foi distribuído automaticamente para você. Responda o quanto antes.</p>
      <div className="sla-popup-actions">
        <button ref={primaryRef} type="button" className="sla-popup-primary" onClick={() => { onOpen(assigned.conversationId); onAssignedSeen(); }}>Abrir conversa</button>
        <button type="button" onClick={onAssignedSeen}>Fechar</button>
      </div>
    </div>;
  }

  const minutesLate = formatWait(top.elapsedSeconds);
  return <div className="sla-popup" role="alertdialog" aria-modal="false" aria-labelledby="sla-popup-title" aria-describedby="sla-popup-text">
    <div className="sla-popup-head"><AlertTriangle size={26} aria-hidden="true"/><h2 id="sla-popup-title">ATRASADO: TEMPO ESTOURADO</h2></div>
    <p id="sla-popup-text"><b>{nameOf(top.conversationId)}</b> {POPUP_INDICATOR_TEXT[top.indicator]} há <b>{minutesLate}</b> (limite {formatWait(top.thresholdSeconds)}).</p>
    {visible.length > 1 && <p className="sla-popup-more">Mais {visible.length - 1} atendimento{visible.length > 2 ? 's' : ''} atrasado{visible.length > 2 ? 's' : ''}: {visible.slice(1, 4).map(item => nameOf(item.conversationId)).join(', ')}{visible.length > 4 ? '…' : ''}</p>}
    <div className="sla-popup-actions">
      <button ref={primaryRef} type="button" className="sla-popup-primary" onClick={() => { acknowledge([top]); onOpen(top.conversationId); }}>Abrir conversa</button>
      <button type="button" onClick={() => acknowledge([top])}>Ciente, lembrar em {Math.round(REMIND_MS / 60000)} min</button>
      {visible.length > 1 && <button type="button" onClick={() => acknowledge(visible)}>Ciente de todos</button>}
    </div>
  </div>;
}
