import { useEffect, useState } from 'react';

// Mensagem automática enviada uma vez quando um cliente abre um novo atendimento.
export function WelcomeSettings({ apiFetch }: { apiFetch: (url: string, init?: RequestInit) => Promise<Response> }) {
  const [enabled, setEnabled] = useState(false);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiFetch('/api/admin/welcome').then(r => r.json()).then(data => { setEnabled(data.enabled === true); setText(data.text || ''); }).catch(() => setStatus('Não foi possível carregar.'));
  }, []);
  async function save() {
    setBusy(true); setStatus('');
    try {
      const r = await apiFetch('/api/admin/welcome', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, text }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Falha ao salvar.');
      setStatus('Salvo.');
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Falha ao salvar.'); }
    finally { setBusy(false); }
  }
  return (
    <section className="welcome-settings cfg-card" aria-labelledby="cfg-welcome-title">
      <div className="cfg-card-head">
        <h3 id="cfg-welcome-title">Mensagem de boas-vindas</h3>
        <p>Enviada uma única vez, quando um cliente abre um novo atendimento.</p>
      </div>
      <label className="welcome-toggle cfg-check"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Enviar mensagem de boas-vindas <b>({enabled ? 'ligada' : 'desligada'})</b></label>
      <label className="cfg-field">
        <span>Texto da mensagem</span>
        <textarea rows={4} maxLength={1000} value={text} onChange={e => setText(e.target.value)} placeholder="Olá, {nome}! Seja {bem-vindo} ao atendimento do Pedro Alves..."/>
      </label>
      <div className="cfg-help">
        <b>Palavras que o CRM troca sozinho</b>
        <ul>
          <li><code>{'{nome}'}</code>: primeiro nome do contato (nome no CRM, depois o da agenda do WhatsApp, depois o do perfil). Sem nome, ela some: "Olá, {'{nome}'}!" vira "Olá!".</li>
          <li><code>{'{bem-vindo}'}</code>: concorda com o nome: bem-vindo, bem-vinda, ou bem-vindo(a) quando o nome não deixa claro.</li>
        </ul>
      </div>
      <div className="welcome-actions cfg-actions"><button type="button" onClick={save} disabled={busy}>{busy ? 'Salvando...' : 'Salvar mensagem'}</button>{status && <small role="status">{status}</small>}</div>
    </section>
  );
}
