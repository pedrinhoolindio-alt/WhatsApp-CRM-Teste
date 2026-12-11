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
    <div className="welcome-settings">
      <span><b>Mensagem automática de boas-vindas</b><small>Enviada uma vez, quando um cliente abre um novo atendimento. Use <code>{'{nome}'}</code> para o primeiro nome do contato (nome no CRM, depois o da agenda do WhatsApp, depois o do perfil). Sem nome, a variável some: "Olá, {'{nome}'}!" vira "Olá!". Use <code>{'{bem-vindo}'}</code> para concordar com o nome: bem-vindo, bem-vinda, ou bem-vindo(a) quando o nome não deixa claro.</small></span>
      <label className="welcome-toggle"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Ligada</label>
      <textarea rows={4} maxLength={1000} value={text} onChange={e => setText(e.target.value)} placeholder="Olá, {nome}! Seja {bem-vindo} ao atendimento do Pedro Alves..."/>
      <div className="welcome-actions"><button type="button" onClick={save} disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>{status && <small>{status}</small>}</div>
    </div>
  );
}
