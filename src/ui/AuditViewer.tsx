// F1.8 (ADR-002, seção 7): consulta da auditoria pelo administrador geral, em Configurações.
// Só leitura. Mostra o resultado de cada operação (a intenção aparece só quando não há resultado).
import { useEffect, useState } from 'react';
import { actionLabel, actorLabel, auditQueryUrl, detailsText, resultLabel, type AuditRow } from './audit-view';

type Page = { month: string; page: number; pages: number; total: number; unreadable: number; events: AuditRow[]; months: string[]; actions: string[] };

export function AuditViewer() {
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState('');
  const [month, setMonth] = useState('');
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [page, setPage] = useState(1);
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch('/api/admin/users', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null)
      .then(body => { if (body?.users) setNames(Object.fromEntries(body.users.map((u: { id: string; name: string }) => [u.id, u.name]))); }).catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(auditQueryUrl({ month, action, result, page, pageSize: 50 }), { credentials: 'same-origin' })
      .then(async r => { const body = await r.json().catch(() => ({})); if (!r.ok) throw new Error(body.error || 'Não foi possível ler a auditoria.'); return body as Page; })
      .then(body => { if (!cancelled) { setData(body); setError(''); if (!month) setMonth(body.month); } })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [month, action, result, page]);

  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p>Carregando auditoria...</p>;
  const months = data.months.includes(data.month) ? data.months : [data.month, ...data.months];
  return <div data-testid="audit-viewer" className="cfg-stack">
    <section className="cfg-card" aria-labelledby="cfg-audit-filter-title">
      <div className="cfg-card-head"><h3 id="cfg-audit-filter-title">Filtrar registros</h3></div>
      <div className="cfg-row">
        <label className="cfg-field"><span>Mês</span><select value={month || data.month} onChange={e => { setMonth(e.target.value); setPage(1); }}>{months.map(m => <option key={m} value={m}>{m}</option>)}</select></label>
        <label className="cfg-field"><span>Ação</span><select value={action} onChange={e => { setAction(e.target.value); setPage(1); }}><option value="">Todas as ações</option>{data.actions.map(a => <option key={a} value={a}>{actionLabel(a)}</option>)}</select></label>
        <label className="cfg-field"><span>Resultado</span><select value={result} onChange={e => { setResult(e.target.value); setPage(1); }}><option value="">Todos os resultados</option>{['ok', 'denied', 'error', 'unknown', 'pending'].map(r => <option key={r} value={r}>{resultLabel(r)}</option>)}</select></label>
      </div>
    </section>
    <section className="cfg-card" aria-labelledby="cfg-audit-list-title">
      <div className="cfg-card-head"><h3 id="cfg-audit-list-title">Registros ({data.total})</h3>{data.unreadable ? <p>{data.unreadable} linha(s) ilegível(is) no arquivo deste mês.</p> : null}</div>
      <div className="cfg-scroll">
        <table className="cfg-table cfg-table-wide">
          <thead><tr>{['Quando', 'Quem', 'O quê', 'Resultado', 'Conversa / alvo', 'Detalhes'].map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{data.events.map(row => <tr key={row.id} data-testid="audit-row">
            <td style={{ whiteSpace: 'nowrap' }}>{new Date(row.at).toLocaleString('pt-BR')}</td>
            <td>{actorLabel(row.actor, names)}</td>
            <td>{actionLabel(row.action)}{row.phase === 'intent' ? ' (intenção)' : ''}</td>
            <td>{resultLabel(row.result)}</td>
            <td>{row.conversationId ?? (row.target.type === 'account' ? names[row.target.id] ?? row.target.id : row.target.id)}</td>
            <td>{detailsText(row, names)}</td>
          </tr>)}</tbody>
        </table>
        {data.events.length === 0 && <p>Nenhum registro neste filtro.</p>}
      </div>
      <div className="cfg-actions">
        <button type="button" className="cfg-secondary" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>Anterior</button>
        <span>Página {data.page} de {data.pages}</span>
        <button type="button" className="cfg-secondary" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>Próxima</button>
      </div>
    </section>
  </div>;
}
