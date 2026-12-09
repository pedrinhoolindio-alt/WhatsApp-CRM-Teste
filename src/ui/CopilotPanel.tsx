import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { Copy, RefreshCw, Sparkles, X } from 'lucide-react';

type Suggestion = { text: string; provider: 'ollama' | 'gemini' | 'demo'; model: string; createdAt: string };
type Props = { conversationId?: string; disabled: boolean; hasTextMessages: boolean; socket: Socket; onUseSuggestion: (text: string) => void };

export function CopilotPanel({ conversationId, disabled, hasTextMessages, socket, onUseSuggestion }: Props) {
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const activeConversationRef = useRef(conversationId);

  useEffect(() => {
    activeConversationRef.current = conversationId;
    setSuggestion(null);
    setError('');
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

  return (
    <div className="detail-section" style={{ background: '#14271f', border: '1px solid #315341', borderRadius: 10, padding: 13 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#9be2b9', fontSize: 9, letterSpacing: '.6px' }}><Sparkles size={14}/> COPILOTO DO ATENDENTE</span>
        <small style={{ color: '#8da99a', fontSize: 8 }}>Revisão humana</small>
      </div>
      <p style={{ color: '#91a69a', fontSize: 9, lineHeight: 1.5, margin: '9px 0 12px' }}>Sugestões de resposta para apoiar o atendimento. Nada é enviado automaticamente.</p>
      {suggestion ? <div style={{ border: '1px solid #365c47', borderRadius: 8, background: '#0e1c16', padding: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#8fc8a4', fontSize: 8 }}>
          <span>{providerLabel} · {suggestion.model}</span>
          <button type="button" onClick={() => { setSuggestion(null); setError(''); }} aria-label="Descartar sugestão" title="Descartar sugestão" style={{ border: 0, background: 'transparent', color: '#9eb4a7', cursor: 'pointer' }}><X size={14}/></button>
        </div>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: '#e0eee5', fontSize: 10, lineHeight: 1.6, margin: '9px 0 12px' }}>{suggestion.text}</p>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" disabled={disabled} onClick={() => onUseSuggestion(suggestion.text)} style={{ flex: 1, border: '1px solid #32744f', borderRadius: 7, background: '#19432e', color: '#c5f1d5', padding: 8, fontSize: 9, cursor: 'pointer' }}>Revisar no campo de mensagem</button>
          <button type="button" onClick={copySuggestion} aria-label="Copiar sugestão" title="Copiar sugestão" style={{ border: '1px solid #365344', borderRadius: 7, background: 'transparent', color: '#9eb4a7', padding: 7, cursor: 'pointer' }}><Copy size={14}/></button>
        </div>
      </div> : <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 12, border: '1px dashed #365644', borderRadius: 8, color: '#8ea99a', fontSize: 9, lineHeight: 1.45 }}><Sparkles size={18}/> Quando houver uma sugestão, ela aparecerá aqui para você revisar.</div>}
      {error && <small role="status" style={{ display: 'block', marginTop: 8, color: error.includes('copiada') ? '#9be2b9' : '#f3b6a9', fontSize: 9 }}>{error}</small>}
      <button type="button" onClick={generate} disabled={disabled || !hasTextMessages || busy} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 10, border: '1px solid #248455', borderRadius: 7, background: '#17613f', color: '#effff4', padding: 8, fontSize: 9, fontWeight: 700, cursor: 'pointer', opacity: disabled || !hasTextMessages || busy ? .45 : 1 }}>
        {busy ? <><RefreshCw size={14} className="spin"/> Gerando sugestão...</> : <><Sparkles size={14}/> Gerar sugestão</>}
      </button>
      <small style={{ display: 'block', marginTop: 8, color: '#81968b', fontSize: 8, lineHeight: 1.45 }}>A IA analisa o histórico autorizado. Confira e edite a resposta antes de enviar.</small>
    </div>
  );
}
