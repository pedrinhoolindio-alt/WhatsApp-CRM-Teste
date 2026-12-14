// F1.8 (ADR-002, seção 8A, PR 7a): horário de atendimento e limites dos alertas, em
// Configurações, só para o administrador geral. Cada alteração entra na auditoria.
import { useEffect, useState } from 'react';
import { SLA_INDICATORS, SLA_INDICATOR_LABELS, SLA_TIMEZONE, WEEKDAY_LABELS, type SlaSettings as Settings } from '../domain/sla-settings';
import { formError, formOf, settingsOf, type SlaForm } from './sla-settings-view';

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

  return <div data-testid="sla-settings" className="cfg-stack">
    <section className="cfg-card" aria-labelledby="cfg-hours-title">
      <div className="cfg-card-head">
        <h3 id="cfg-hours-title">Horário de atendimento</h3>
        <p>Fora do horário os tempos param de contar e nenhum alerta é disparado. Uma mensagem que chega fora do horário começa a contar na abertura seguinte. Fuso: {SLA_TIMEZONE}.</p>
      </div>
      <label className="cfg-check"><input type="checkbox" checked={form.allDay} onChange={e => update(d => { d.allDay = e.target.checked; })}/> 24 horas por dia, todos os dias</label>
      {!form.allDay && <>
        <table className="cfg-table">
          <thead><tr><th>Dia</th><th>Abre às</th><th>Fecha às</th></tr></thead>
          <tbody>{form.days.map((day, index) => <tr key={index}>
            <td><label className="cfg-check"><input type="checkbox" checked={day.enabled} onChange={e => update(d => { d.days[index].enabled = e.target.checked; })}/> {WEEKDAY_LABELS[index]}</label></td>
            <td><input type="time" aria-label={`${WEEKDAY_LABELS[index]}: início`} disabled={!day.enabled} value={day.start} onChange={e => update(d => { d.days[index].start = e.target.value; })}/></td>
            <td><input type="time" aria-label={`${WEEKDAY_LABELS[index]}: fim`} disabled={!day.enabled} value={day.end} onChange={e => update(d => { d.days[index].end = e.target.value; })}/></td>
          </tr>)}</tbody>
        </table>
        <label className="cfg-field"><span>Datas sem expediente (uma por linha, AAAA-MM-DD)</span>
          <textarea className="cfg-narrow" value={form.holidaysText} onChange={e => update(d => { d.holidaysText = e.target.value; })}/>
        </label>
      </>}
    </section>
    <section className="cfg-card" aria-labelledby="cfg-limits-title">
      <div className="cfg-card-head">
        <h3 id="cfg-limits-title">Limites dos alertas</h3>
        <p>Em minutos. Ao passar do primeiro número o tempo fica em atenção; ao passar do segundo, estourado.</p>
      </div>
      <table className="cfg-table">
        <thead><tr><th>Indicador</th><th>Atenção (min)</th><th>Estourado (min)</th></tr></thead>
        <tbody>{SLA_INDICATORS.map(indicator => <tr key={indicator}>
          <td>{SLA_INDICATOR_LABELS[indicator]}</td>
          {(['attention', 'breach'] as const).map(level => <td key={level}>
            <input className="cfg-number" inputMode="numeric" aria-label={`${SLA_INDICATOR_LABELS[indicator]}: ${level === 'attention' ? 'atenção' : 'estourado'}`}
              value={form.thresholds[indicator][level]} onChange={e => update(d => { d.thresholds[indicator][level] = e.target.value; })}/>
          </td>)}
        </tr>)}</tbody>
      </table>
    </section>
    <div className="cfg-actions">
      <button type="button" disabled={busy || Boolean(problem)} onClick={save}>Salvar horário e limites</button>
      <small>{meta.updatedAt ? `Última alteração: ${new Date(meta.updatedAt).toLocaleString('pt-BR')}.` : 'Ainda com os valores iniciais.'}</small>
    </div>
    {problem && <p role="alert" className="cfg-status err">{problem}</p>}
    {error && <p role="alert" className="cfg-status err">{error}</p>}
    {message && <p role="status" className="cfg-status ok">{message}</p>}
  </div>;
}
