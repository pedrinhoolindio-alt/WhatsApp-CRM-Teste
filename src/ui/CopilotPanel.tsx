import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Copy, RefreshCw, Sparkles, X } from 'lucide-react';

type Suggestion = { text: string; provider: 'ollama' | 'gemini' | 'demo'; model: string; createdAt: string };
type Props = { conversationId?: string; disabled: boolean; hasTextMessages: boolean; socket: Socket; onUseSuggestion: (text: string) => void };

export function CopilotPanel({ conversationId, disabled, hasTextMessages, socket, onUseSuggestion }: Props) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Ícone flutuante discreto: o painel só abre quando o atendente clica (decisão do Pedro).
  const [open, setOpen] = useState(false);
  const activeConversationRef = useRef(conversationId);

  useEffect(() => {
    activeConversationRef.current = conversationId;
    setSuggestion(null);
    setError('');
    setOpen(false);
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
    try { await navigator.clipboard.writeText(suggestion.text); setError('Sugestão copiada.'); }
    catch { setError('Não foi possível copiar automaticamente.'); }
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
    <div className="copilot-card copilot-popover" role="dialog" aria-label="Copiloto do Atendente">
      <div className="copilot-head">
        <span><Sparkles size={14}/> COPILOTO DO ATENDENTE</span>
        <span className="copilot-head-right"><small>Revisão humana</small><button type="button" className="copilot-close" onClick={() => setOpen(false)} aria-label="Fechar Copiloto" title="Fechar"><X size={15}/></button></span>
      </div>
      <p className="copilot-intro">Sugestões de resposta para apoiar o atendimento. Nada é enviado automaticamente.</p>
      {suggestion ? <div className="copilot-suggestion">
        <div className="copilot-meta">
          <span>{providerLabel} · {suggestion.model}</span>
          <button type="button" onClick={() => { setSuggestion(null); setError(''); }} aria-label="Descartar sugestão" title="Descartar sugestão"><X size={14}/></button>
        </div>
        <p className="copilot-text">{suggestion.text}</p>
        <div className="copilot-actions">
          <button type="button" disabled={disabled} onClick={() => { onUseSuggestion(suggestion.text); setOpen(false); }} className="copilot-use">Revisar no campo de mensagem</button>
          <button type="button" onClick={copySuggestion} aria-label="Copiar sugestão" title="Copiar sugestão" className="copilot-copy"><Copy size={14}/></button>
        </div>
      </div> : <div className="copilot-empty"><Sparkles size={18}/> Quando houver uma sugestão, ela aparecerá aqui para você revisar.</div>}
      {error && <small role="status" className={'copilot-status' + (error.includes('copiada') ? ' ok' : '')}>{error}</small>}
      <button type="button" onClick={generate} disabled={disabled || !hasTextMessages || busy} className="copilot-generate">
        {busy ? <><RefreshCw size={14} className="spin"/> Gerando sugestão...</> : <><Sparkles size={14}/> Gerar sugestão</>}
      </button>
      <small className="copilot-note">A IA analisa o histórico autorizado. Confira e edite a resposta antes de enviar.</small>
    </div>
  );
}
