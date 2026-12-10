import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Check, Copy, RefreshCw, Sparkles, X } from 'lucide-react';

type Suggestion = { text: string; provider: 'ollama' | 'gemini' | 'demo'; model: string; createdAt: string };
type Props = { conversationId?: string; disabled: boolean; hasTextMessages: boolean; socket: Socket; onUseSuggestion: (text: string) => void };

export function CopilotPanel({ conversationId, disabled, hasTextMessages, socket, onUseSuggestion }: Props) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const activeConversationRef = useRef(conversationId);

  useEffect(() => {
    activeConversationRef.current = conversationId;
    setSuggestion(null);
    setError('');
    setOpen(false);
    setCopied(false);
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
    if (!conversationId || disabled || busy || !hasTextMessages) return;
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
    try {
      await navigator.clipboard.writeText(suggestion.text);
      setCopied(true);
      setError('');
      window.setTimeout(() => setCopied(false), 1800);
    } catch { setError('Não foi possível copiar automaticamente.'); }
  }

  const providerLabel = suggestion?.provider === 'demo'
    ? 'Demonstração (sem IA)'
    : suggestion?.provider === 'gemini' ? 'Gemini' : 'Modelo local';

  return (
    <div className="copilot-widget">
      {open && <section className="copilot-popover" aria-label="Copiloto do atendente">
        <header className="copilot-popover-head">
          <div className="copilot-popover-title"><span className="copilot-title-icon"><Sparkles size={16}/></span><span><b>Copiloto do atendente</b><small>Assistente de respostas</small></span></div>
          <button type="button" className="copilot-close" onClick={() => setOpen(false)} aria-label="Fechar copiloto" title="Fechar"><X size={17}/></button>
        </header>
        <p className="copilot-description">Receba uma sugestão com base no histórico desta conversa. Você revisa e decide o que enviar.</p>
        {suggestion ? <div className="copilot-suggestion">
          <div className="copilot-suggestion-meta"><span>{providerLabel} · {suggestion.model}</span><button type="button" onClick={() => { setSuggestion(null); setError(''); }} aria-label="Descartar sugestão" title="Descartar sugestão"><X size={14}/></button></div>
          <p>{suggestion.text}</p>
          <div className="copilot-suggestion-actions">
            <button type="button" disabled={disabled} onClick={() => { onUseSuggestion(suggestion.text); setOpen(false); }}>Usar no campo de mensagem</button>
            <button type="button" className="copilot-copy" onClick={copySuggestion} aria-label="Copiar sugestão" title="Copiar sugestão">{copied ? <Check size={15}/> : <Copy size={15}/>}</button>
          </div>
        </div> : <div className="copilot-empty"><Sparkles size={19}/><span>Clique em “Gerar sugestão” para receber uma resposta que você poderá revisar.</span></div>}
        {error && <small role="status" className="copilot-error">{error}</small>}
        <button type="button" className="copilot-generate" onClick={generate} disabled={disabled || !hasTextMessages || busy}>
          {busy ? <><RefreshCw size={15} className="spin"/> Gerando sugestão...</> : <><Sparkles size={15}/> {suggestion ? 'Gerar outra sugestão' : 'Gerar sugestão'}</>}
        </button>
        <small className="copilot-footnote">Nada é enviado automaticamente. Revise a resposta antes de enviar.</small>
      </section>}
      <button type="button" className={'copilot-fab' + (open ? ' is-open' : '')} onClick={() => setOpen(value => !value)} disabled={disabled} aria-label={open ? 'Fechar copiloto do atendente' : 'Abrir copiloto do atendente'} aria-expanded={open} title="Copiloto do atendente">
        {open ? <X size={20}/> : <Sparkles size={20}/>}
        {!open && suggestion && <i className="copilot-fab-indicator" />}
      </button>
    </div>
  );
}
