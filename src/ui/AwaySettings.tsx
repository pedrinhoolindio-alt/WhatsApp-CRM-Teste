import { useEffect, useState } from 'react';

// Mensagem automática quando o cliente escreve fora do horário de atendimento.
export function AwaySettings({ apiFetch }: { apiFetch: (url: string, init?: RequestInit) => Promise<Response> }) {
  const [enabled, setEnabled] = useState(false);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [hoursConfigured, setHoursConfigured] = useState<boolean | null>(null);
  const [openNow, setOpenNow] = useState<boolean | null>(null);
  function apply(data: any) {
    setEnabled(data.enabled === true);
    setText(data.text || '');
    setHoursConfigured(data.businessHoursConfigured === true);
    setOpenNow(data.openNow === true);
  }
  useEffect(() => {
    apiFetch('/api/admin/away').then(r => r.json()).then(apply).catch(() => setStatus('Não foi possível carregar.'));
  }, []);
  async function save() {
    setBusy(true); setStatus('');
    try {
      const r = await apiFetch('/api/admin/away', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, text }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Falha ao salvar.');
      apply(data);
      setStatus('Salvo.');
    } catch (e) { setStatus(e instanceof Error ? e.message : 'Falha ao salvar.'); }
    finally { setBusy(false); }
  }
  return (
    <div className="welcome-settings away-settings">
      <span><b>Mensagem automática fora do expediente</b><small>Quando o cliente escreve fora do horário de atendimento (ou num feriado), o CRM responde sozinho uma vez. Se ele escrever de novo antes de o atendimento abrir, não repete. Não manda se um atendente respondeu a conversa nos últimos 30 minutos. Nesse horário a boas-vindas não é enviada, para não prometer atendimento "em instantes". Use <code>{'{nome}'}</code> e <code>{'{bem-vindo}'}</code> como na boas-vindas.</small></span>
      {hoursConfigured === false && <small className="away-hint" role="note">O horário de atendimento ainda está como 24 horas, então esta mensagem nunca sai. Configure o horário em Alertas de tempo de atendimento, mais abaixo.</small>}
      {hoursConfigured && openNow !== null && <small className="away-hint">Agora: {openNow ? 'dentro do expediente' : 'fora do expediente'}.</small>}
      <label className="welcome-toggle"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/> Ligada</label>
      <textarea rows={4} maxLength={1000} value={text} onChange={e => setText(e.target.value)} placeholder="Olá, {nome}! Estamos fora do horário de atendimento agora. Assim que voltarmos, respondemos por aqui."/>
      <div className="welcome-actions"><button type="button" onClick={save} disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>{status && <small>{status}</small>}</div>
    </div>
  );
}
