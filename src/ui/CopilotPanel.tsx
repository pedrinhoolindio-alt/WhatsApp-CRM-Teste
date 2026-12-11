import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Copy, RefreshCw, Sparkles, X } from 'lucide-react';

type Suggestion = { text: string; provider: 'ollama' | 'gemini' | 'demo'; model: string; createdAt: string };
type Props = { conversationId?: string; disabled: boolean; hasTextMessages: boolean; socket: Socket; onUseSuggestion: (text: string) => void; embedded?: boolean };

// A IA responde em três partes (ver src/ai/prompt.ts). Sem os marcadores, tudo é a sugestão.
function sectionsOf(text: string) {
  const grab = (label: string, next: string[]) => {
    const start = text.search(new RegExp(label + '\\s*:', 'i'));
    if (start < 0) return '';
    const rest = text.slice(start).replace(new RegExp('^' + label + '\\s*:', 'i'), '');
    const ends = next.map(n => rest.search(new RegExp(n + '\\s*:', 'i'))).filter(i => i >= 0);
    return (ends.length ? rest.slice(0, Math.min(...ends)) : rest).trim();
  };
  const all = ['TEMPERATURA', 'ETAPA', 'RESUMO', 'COMO CONDUZIR', 'SUGESTÃO DE RESPOSTA'];
  const after = (label: string) => all.slice(all.indexOf(label) + 1);
  const heatLine = grab('TEMPERATURA', after('TEMPERATURA'));
  const stage = grab('ETAPA', after('ETAPA'));
  const summary = grab('RESUMO', after('RESUMO'));
  const tips = grab('COMO CONDUZIR', after('COMO CONDUZIR'));
  const reply = grab('SUGESTÃO DE RESPOSTA', []);
  const heatMatch = /^(QUENTE|MORNA|FRIA)\s*[-–—:]?\s*(.*)$/is.exec(heatLine);
  const heat = heatMatch ? heatMatch[1].toLowerCase() : '';
  const heatReason = heatMatch ? heatMatch[2].trim() : heatLine;
  return summary || tips || reply ? { heat, heatReason, stage, summary, tips, reply } : { heat: '', heatReason: '', stage: '', summary: '', tips: '', reply: text.trim() };
}

export function CopilotPanel({ conversationId, disabled, hasTextMessages, socket, onUseSuggestion, embedded = false }: Props) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Ícone flutuante discreto: o painel só abre quando o atendente clica (decisão do Pedro).
  const [open, setOpen] = useState(embedded);
  const activeConversationRef = useRef(conversationId);

  useEffect(() => {
    activeConversationRef.current = conversationId;
    setSuggestion(null);
    setError('');
    setOpen(embedded);
    if (!conversationId) return;
    const receive = (payload: { conversationId?: string; suggestion?: Suggestion }) => {
      if (payload?.conversationId === conversationId && typeof payload.suggestion?.text === 'string') {
        setSuggestion(payload.suggestion);
        setError('');
      }
    };
    socket.on('crm:copilot:suggestion', receive);
    return () => { socket.off('crm:copilot:suggestion', receive); };
  }, [conversationId, socket]);

  // Aberto pelo botão Copiloto da conversa: já lê e analisa a conversa, sem outro clique.
  useEffect(() => {
    if (embedded && conversationId && hasTextMessages && !disabled) void generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, conversationId]);

  async function generate() {
    if (!conversationId || disabled || busy) return;
    const requestedConversationId = conversationId;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/ai/suggest', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: requestedConversationId })
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
      if (!response.ok) throw new Error(data.error || 'Não foi possível gerar uma sugestão.');
      if (!data.suggestion || typeof data.suggestion.text !== 'string') throw new Error('O serviço retornou uma sugestão inválida.');
      if (activeConversationRef.current === requestedConversationId) setSuggestion(data.suggestion as Suggestion);
    } catch (cause) {
      if (activeConversationRef.current === requestedConversationId) setError(cause instanceof Error ? cause.message : 'Falha ao solicitar sugestão.');
    } finally { setBusy(false); }
  }

  async function copySuggestion() {
    if (!suggestion) return;
    const value = sectionsOf(suggestion.text).reply || suggestion.text;
    // navigator.clipboard só existe em https/localhost; aberto pelo IP da rede, usa o método antigo.
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const area = document.createElement('textarea');
        area.value = value; area.style.position = 'fixed'; area.style.opacity = '0';
        document.body.appendChild(area); area.select();
        const ok = document.execCommand('copy'); area.remove();
        if (!ok) throw new Error('copy');
      }
      setError('Sugestão copiada.');
    } catch { setError('Não foi possível copiar automaticamente.'); }
  }

  const providerLabel = suggestion?.provider === 'demo'
    ? 'Demonstração (sem IA)'
    : suggestion?.provider === 'gemini' ? 'Gemini' : 'Modelo local';

  if (!open) {
    return (
      <button type="button" className="copilot-fab" onClick={() => setOpen(true)} aria-label={suggestion ? 'Abrir Copiloto: há uma sugestão nova' : 'Abrir Copiloto do Atendente'} title={suggestion ? 'Copiloto: há uma sugestão nova' : 'Copiloto do Atendente'}>
        <Sparkles size={19}/>{suggestion && <i className="copilot-fab-indicator"/>}
      </button>
    );
  }

  return (
    <div className={'copilot-card' + (embedded ? ' copilot-embedded' : ' copilot-popover')} role="dialog" aria-label="Copiloto do Atendente">
      <div className="copilot-head">
        <span><Sparkles size={14}/> COPILOTO DO ATENDENTE</span>
        <span className="copilot-head-right"><small>Revisão humana</small>{!embedded && <button type="button" className="copilot-close" onClick={() => setOpen(false)} aria-label="Fechar Copiloto" title="Fechar"><X size={15}/></button>}</span>
      </div>
      <p className="copilot-intro">Resumo da conversa, dicas de condução e uma sugestão de resposta. Nada é enviado automaticamente.</p>
      {suggestion ? <div className="copilot-suggestion">
        <div className="copilot-meta">
          <span>{providerLabel} · {suggestion.model}</span>
          <button type="button" onClick={() => { setSuggestion(null); setError(''); }} aria-label="Descartar sugestão" title="Descartar sugestão"><X size={14}/></button>
        </div>
        {(() => { const part = sectionsOf(suggestion.text); return <>
          {part.heat && <div className={'copilot-heat heat-' + part.heat}><span>{part.heat === 'quente' ? '🔥 Quente' : part.heat === 'morna' ? '🌤️ Morna' : '❄️ Fria'}</span>{part.heatReason && <small>{part.heatReason}</small>}</div>}
          {part.stage && <div className="copilot-stage">Etapa: <b>{part.stage}</b></div>}
          {part.summary && <div className="copilot-section"><b>Resumo</b><p className="copilot-text">{part.summary}</p></div>}
          {part.tips && <div className="copilot-section"><b>Como conduzir</b><p className="copilot-text">{part.tips}</p></div>}
          {part.reply && <div className="copilot-section"><b>Sugestão de resposta</b><p className="copilot-text">{part.reply}</p></div>}
        </>; })()}
        <div className="copilot-actions">
          <button type="button" onClick={() => { onUseSuggestion(sectionsOf(suggestion.text).reply || suggestion.text); if (!embedded) setOpen(false); }} className="copilot-use">Usar na mensagem</button>
          <button type="button" onClick={copySuggestion} aria-label="Copiar sugestão" title="Copiar sugestão" className="copilot-copy"><Copy size={14}/> Copiar</button>
        </div>
      </div> : <div className="copilot-empty"><Sparkles size={18}/> Quando houver uma sugestão, ela aparecerá aqui para você revisar.</div>}
      {error && <small role="status" className={'copilot-status' + (error.includes('copiada') ? ' ok' : '')}>{error}</small>}
      <button type="button" onClick={generate} disabled={disabled || !hasTextMessages || busy} className="copilot-generate">
        {busy ? <><RefreshCw size={14} className="spin"/> Analisando a conversa...</> : <><Sparkles size={14}/> {suggestion ? 'Analisar de novo' : 'Analisar conversa'}</>}
      </button>
      <small className="copilot-note">A IA analisa o histórico autorizado. Confira e edite a resposta antes de enviar.</small>
    </div>
  );
}
