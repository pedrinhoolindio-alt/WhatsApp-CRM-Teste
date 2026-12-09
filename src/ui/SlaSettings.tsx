// F1.8 (ADR-002, seção 8A, PR 7a): horário de atendimento e limites dos alertas, em
// Configurações, só para o administrador geral. Cada alteração entra na auditoria.
import { useEffect, useState } from 'react';
import { SLA_INDICATORS, SLA_INDICATOR_LABELS, SLA_TIMEZONE, WEEKDAY_LABELS, type SlaSettings as Settings } from '../domain/sla-settings';
import { formError, formOf, settingsOf, type SlaForm } from './sla-settings-view';

const control: React.CSSProperties = { padding: 6, borderRadius: 8, border: '1px solid #64748b', background: 'transparent', color: 'inherit' };
const cell: React.CSSProperties = { padding: '4px 6px' };

export function SlaSettings() {
  const [form, setForm] = useState<SlaForm | null>(null);
  const [meta, setMeta] = useState<{ updatedAt: string | null }>({ updatedAt: null });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/settings', { credentials: 'same-origin' })
      .then(async r => { const body = await r.json().catch(() => ({})); if (!r.ok) throw new Error(body.error || 'Não foi possível ler as configurações.'); return body; })
      .then((body: { settings: Settings; updatedAt: string | null }) => { setForm(formOf(body.settings)); setMeta({ updatedAt: body.updatedAt }); })
      .catch(e => setError(e.message));
  }, []);

  if (!form) return error ? <p role="alert">{error}</p> : <p>Carregando configurações...</p>;
  const problem = formError(form);
  const update = (change: (draft: SlaForm) => void) => { const next = structuredClone(form); change(next); setForm(next); setMessage(''); };

  async function save() {
    if (problem || !form) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/admin/settings', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: settingsOf(form) }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Não foi possível salvar.');
      setForm(formOf(body.settings)); setMeta({ updatedAt: body.updatedAt });
      setMessage(body.unchanged ? 'Nada mudou.' : 'Configurações salvas. A alteração ficou registrada na auditoria.');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return <div data-testid="sla-settings">
    <p><small>Fuso {SLA_TIMEZONE}. {meta.updatedAt ? `Última alteração: ${new Date(meta.updatedAt).toLocaleString('pt-BR')}.` : 'Ainda com os valores iniciais.'}</small></p>
    <h3>Limites dos alertas (minutos)</h3>
    <table style={{ borderCollapse: 'collapse', fontSize: 14 }}>
      <thead><tr><th style={{ ...cell, textAlign: 'left' }}>Indicador</th><th style={cell}>Atenção</th><th style={cell}>Estourado</th></tr></thead>
      <tbody>{SLA_INDICATORS.map(indicator => <tr key={indicator}>
        <td style={cell}>{SLA_INDICATOR_LABELS[indicator]}</td>
        {(['attention', 'breach'] as const).map(level => <td key={level} style={cell}>
          <input style={{ ...control, width: 80 }} inputMode="numeric" aria-label={`${SLA_INDICATOR_LABELS[indicator]}: ${level === 'attention' ? 'atenção' : 'estourado'}`}
            value={form.thresholds[indicator][level]} onChange={e => update(d => { d.thresholds[indicator][level] = e.target.value; })}/>
        </td>)}
      </tr>)}</tbody>
    </table>
    <h3>Horário de atendimento</h3>
    <label><input type="checkbox" checked={form.allDay} onChange={e => update(d => { d.allDay = e.target.checked; })}/> 24 horas por dia, todos os dias</label>
    {!form.allDay && <>
      <table style={{ borderCollapse: 'collapse', fontSize: 14, marginTop: 8 }}>
        <tbody>{form.days.map((day, index) => <tr key={index}>
          <td style={cell}><label><input type="checkbox" checked={day.enabled} onChange={e => update(d => { d.days[index].enabled = e.target.checked; })}/> {WEEKDAY_LABELS[index]}</label></td>
          <td style={cell}><input type="time" style={control} aria-label={`${WEEKDAY_LABELS[index]}: início`} disabled={!day.enabled} value={day.start} onChange={e => update(d => { d.days[index].start = e.target.value; })}/></td>
          <td style={cell}><input type="time" style={control} aria-label={`${WEEKDAY_LABELS[index]}: fim`} disabled={!day.enabled} value={day.end} onChange={e => update(d => { d.days[index].end = e.target.value; })}/></td>
        </tr>)}</tbody>
      </table>
      <label style={{ display: 'block', marginTop: 8 }}>Datas sem expediente (uma por linha, AAAA-MM-DD)
        <textarea style={{ ...control, display: 'block', width: 220, minHeight: 80 }} value={form.holidaysText} onChange={e => update(d => { d.holidaysText = e.target.value; })}/>
      </label>
      <p><small>Fora do horário os tempos param de contar e nenhum alerta é disparado. Uma mensagem que chega fora do horário começa a contar na abertura seguinte.</small></p>
    </>}
    {problem && <p role="alert">{problem}</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <button type="button" className="tag-add" disabled={busy || Boolean(problem)} onClick={save}>Salvar configurações</button>
  </div>;
}
