import { useEffect, useState } from 'react';

// Mapa de calor dos encerramentos: linha = etapa em que a conversa parou (pela última análise
// do Copiloto), coluna = motivo do encerramento. Quanto mais escura a célula, mais atendimentos.
const REASON_LABELS: Record<string, string> = {
  matriculado: 'Matriculado', vai_retornar: 'Vai pensar', sem_interesse: 'Sem interesse', sem_resposta: 'Sem resposta',
  preco: 'Preço', horario: 'Horário/local', concorrente: 'Outra instituição', informacao: 'Só informação', outro: 'Outro', 'sem motivo': 'Sem motivo'
};
type Data = { closed: number; cells: Record<string, Record<string, number>>; heat: Record<string, number> };

export function HeatmapReport({ apiFetch }: { apiFetch: (url: string, init?: RequestInit) => Promise<Response> }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const load = () => {
    apiFetch('/api/reports/heatmap').then(async r => { const body = await r.json(); if (!r.ok) throw new Error(body.error || 'Falha ao carregar.'); setData(body); setError(''); })
      .catch(e => setError(e instanceof Error ? e.message : 'Falha ao carregar.'));
  };
  useEffect(load, []);
  if (error) return <div className="heatmap-card"><h3>Onde os atendimentos param</h3><p className="heatmap-empty">{error}</p></div>;
  if (!data) return <div className="heatmap-card"><h3>Onde os atendimentos param</h3><p className="heatmap-empty">Carregando...</p></div>;
  const stages = Object.keys(data.cells).sort((a, b) => total(data.cells[b]) - total(data.cells[a]));
  const reasons = [...new Set(stages.flatMap(s => Object.keys(data.cells[s])))];
  const max = Math.max(1, ...stages.flatMap(s => Object.values(data.cells[s])));
  return (
    <div className="heatmap-card">
      <div className="heatmap-head"><h3>Onde os atendimentos param</h3><button type="button" onClick={load}>Atualizar</button></div>
      <p className="heatmap-sub">{data.closed} atendimento(s) encerrado(s) · 🔥 {data.heat.quente} quentes · 🌤️ {data.heat.morna} mornos · ❄️ {data.heat.fria} frios · {data.heat.sem_analise} sem análise</p>
      {stages.length === 0 ? <p className="heatmap-empty">Ainda não há atendimentos encerrados. Encerre com motivo e use o Copiloto durante a conversa para alimentar o mapa.</p> :
      <div className="heatmap-scroll"><table className="heatmap-table"><thead><tr><th>Etapa em que parou</th>{reasons.map(r => <th key={r}>{REASON_LABELS[r] || r}</th>)}<th>Total</th></tr></thead>
        <tbody>{stages.map(s => <tr key={s}><th>{s}</th>{reasons.map(r => { const n = data.cells[s][r] ?? 0; return <td key={r} style={{ background: n ? `rgba(239,68,68,${0.12 + 0.75 * n / max})` : undefined, color: n / max > 0.55 ? '#fff' : undefined }}>{n || ''}</td>; })}<td className="heatmap-total">{total(data.cells[s])}</td></tr>)}</tbody>
      </table></div>}
    </div>
  );
}

function total(row: Record<string, number>) { return Object.values(row).reduce((a, b) => a + b, 0); }
