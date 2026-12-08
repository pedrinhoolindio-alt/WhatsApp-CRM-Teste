// F1.8 (ADR-002, seção 8, PR 6c): migração assistida do Kanban que ficava neste navegador.
// Só para o administrador geral. Mostra as diferenças, não muda nada sem escolha dele e só apaga
// a chave local depois que o servidor confirma a migração e a lista de conversas é relida.
import { useEffect, useState } from 'react';
import { LEGACY_KANBAN_KEY, parseLegacyBoard, type LegacyBoard, type MigrationCounts, type MigrationItem } from '../domain/kanban-migration';
import { migrationOffered, stageLabel, suggestionApplicable, suggestionRequestBody, UNMATCHED_LABELS, unmatchedItems } from './kanban-migration-view';
import type { UiUser } from './permissions';

type Preview = { hash: string; migration: { at: string } | null; items: MigrationItem[]; counts: MigrationCounts };

function readBoard(): LegacyBoard | null | 'invalid' {
  try { return parseLegacyBoard(localStorage.getItem(LEGACY_KANBAN_KEY)); } catch { return null; }
}

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

const box: React.CSSProperties = { border: '1px solid #64748b55', borderRadius: 10, padding: 12, margin: '0 0 14px' };

export function KanbanMigration({ user, onReload }: { user: UiUser; onReload: () => Promise<boolean> }) {
  const [board, setBoard] = useState<LegacyBoard | null | 'invalid'>(() => readBoard());
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);

  async function loadPreview() {
    if (!board || board === 'invalid') return;
    setBusy(true); setError('');
    try {
      const { response, data } = await postJson('/api/kanban-migration/preview', { board });
      if (!response.ok) throw new Error(data.error || 'Não foi possível comparar o quadro antigo.');
      setPreview(data as Preview);
      setSelected(new Set());
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  useEffect(() => { if (open && !preview) void loadPreview(); }, [open]);

  if (!migrationOffered(user) || board === null) return null;
  if (board === 'invalid') {
    return <div style={box} role="status">O quadro antigo guardado neste navegador está ilegível e não pode ser migrado. Nada foi alterado.</div>;
  }

  async function applySelected() {
    if (!preview) return;
    setBusy(true); setError(''); setMessage('');
    let ok = 0; const failed: string[] = [];
    for (const item of preview.items) {
      if (!selected.has(item.key) || !suggestionApplicable(user, item)) continue;
      const { response, data } = await postJson('/api/conversations/' + encodeURIComponent(item.conversationId!) + '/status', suggestionRequestBody(item));
      if (response.ok) ok++;
      else failed.push(`${item.name || item.key}: ${data.code === 'stale_version' ? 'mudou no servidor depois da revisão' : data.error || 'recusado'}`);
    }
    await onReload();
    setMessage(`${ok} sugestão(ões) aplicada(s).` + (failed.length ? ` Não aplicadas: ${failed.join('; ')}.` : ''));
    setBusy(false);
    await loadPreview();
  }

  async function finish() {
    if (!preview || !board || board === 'invalid') return;
    setBusy(true); setError('');
    try {
      const { response, data } = await postJson('/api/kanban-migration/confirm', { board, hash: preview.hash });
      if (!response.ok) {
        if (data.code === 'board_changed') { setPreview(null); await loadPreview(); }
        throw new Error(data.error || 'Não foi possível registrar a migração.');
      }
      // Só depois da confirmação do servidor e da releitura dos status a chave local sai.
      if (!(await onReload())) throw new Error('A migração foi registrada, mas a lista não pôde ser relida. O quadro antigo continua neste navegador; tente concluir de novo.');
      try { localStorage.removeItem(LEGACY_KANBAN_KEY); } catch { /* armazenamento indisponível */ }
      setBoard(null);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); setConfirming(false); }
  }

  if (!open) {
    return <div style={box} data-testid="kanban-migration-banner">
      <b>Há um quadro Kanban antigo neste navegador.</b> Antes o Kanban ficava só aqui; agora ele mostra o status do servidor.{' '}
      <button type="button" className="tag-add" onClick={() => setOpen(true)}>Revisar quadro antigo</button>
    </div>;
  }

  const suggestions = preview?.items.filter(item => item.outcome === 'suggestion') ?? [];
  const unmatched = preview ? unmatchedItems(preview.items) : [];
  return <div style={box} data-testid="kanban-migration">
    <h3 style={{ marginTop: 0 }}>Migração do quadro antigo</h3>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!preview ? <p>{busy ? 'Comparando com o servidor...' : ''}</p> : preview.migration ? <>
      <p>Este quadro já foi migrado em {new Date(preview.migration.at).toLocaleString('pt-BR')}. A cópia neste navegador pode ser apagada.</p>
      <button type="button" className="tag-add" disabled={busy} onClick={finish}>Apagar quadro antigo deste navegador</button>
    </> : <>
      <p>{preview.counts.same} cartão(ões) já estão na mesma etapa. O quadro antigo não guardava quando cada cartão foi movido, então nada é aplicado sozinho: marque só as sugestões que quer levar para o servidor.</p>
      {suggestions.length > 0 && <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead><tr>{['Aplicar', 'Conversa', 'Quadro antigo', 'Servidor agora'].map(h => <th key={h} style={{ textAlign: 'left', padding: '4px 6px' }}>{h}</th>)}</tr></thead>
        <tbody>{suggestions.map(item => {
          const allowed = suggestionApplicable(user, item);
          return <tr key={item.key} data-testid="migration-suggestion">
            <td style={{ padding: '4px 6px' }}><input type="checkbox" aria-label={'Aplicar ' + (item.name || item.key)} disabled={!allowed || busy} checked={selected.has(item.key)} onChange={e => setSelected(prev => { const next = new Set(prev); if (e.target.checked) next.add(item.key); else next.delete(item.key); return next; })}/></td>
            <td style={{ padding: '4px 6px' }}>{item.name || item.key}<br/><small>{item.key}</small></td>
            <td style={{ padding: '4px 6px' }}>{stageLabel(item.localStage)}</td>
            <td style={{ padding: '4px 6px' }}>{stageLabel(item.serverStage)}{!allowed && <><br/><small>Essa mudança não é permitida a partir do status atual.</small></>}</td>
          </tr>;
        })}</tbody>
      </table>}
      {unmatched.length > 0 && <details style={{ marginTop: 10 }}><summary>{unmatched.length} cartão(ões) sem conversa correspondente (decisão manual)</summary>
        <ul>{unmatched.map(item => <li key={item.key} data-testid="migration-unmatched">{item.key}: {UNMATCHED_LABELS[item.outcome]} (etapa antiga: {stageLabel(item.localStage)})</li>)}</ul>
      </details>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <button type="button" className="tag-add" disabled={busy || selected.size === 0} onClick={applySelected}>Aplicar marcadas ({selected.size})</button>
        {!confirming ? <button type="button" className="tag-add" disabled={busy} onClick={() => setConfirming(true)}>Concluir migração</button> : <>
          <span>Concluir registra a migração no servidor e apaga o quadro antigo deste navegador. Sugestões não aplicadas ficam de fora.</span>
          <button type="button" className="tag-add" disabled={busy} onClick={finish}>Confirmar e concluir</button>
          <button type="button" className="tag-add" disabled={busy} onClick={() => setConfirming(false)}>Voltar</button>
        </>}
        <button type="button" className="tag-add" disabled={busy} onClick={() => setOpen(false)}>Fechar</button>
      </div>
    </>}
  </div>;
}
