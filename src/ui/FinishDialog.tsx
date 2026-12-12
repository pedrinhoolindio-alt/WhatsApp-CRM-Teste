// "Finalizar atendimento" (pedido do Pedro, 11/12): ao encerrar, o atendente escolhe o destino.
//  1) Mudar a etapa do funil (e encerrar com motivo);
//  2) Venda concluída: confirma e obriga produto e preço (vai para o negócio; etapa final);
//  3) Transferir o negócio para outro atendente (a conversa vai junto);
//  4) Devolver o lead para a Sala de Espera;
//  5) Encerrar sem venda (motivo, como antes).
// Visual acessível: botões grandes com texto (nunca só cor/ícone), foco visível, rótulos em
// todos os campos e mensagens de erro em role="alert".
import { useEffect, useState } from 'react';
import { ArrowRightLeft, BadgeCheck, GitBranch, Undo2, XCircle } from 'lucide-react';
import { QUEUE_NAME } from './labels';
import { dealForConversation, formatBRL, parsePriceBRL, type FinishDeal } from './finish-dialog';

type Stage = { id: string; label: string };
type Deal = FinishDeal & { sale?: { product: string; priceCents: number } };
type Reason = { id: string; label: string };
type Option = 'menu' | 'stage' | 'sale' | 'transfer' | 'return' | 'close';

export function FinishDialog({ conversation, reasons, members, currentUserId, canTransfer, busy, apiFetch, onCloseConversation, onTransfer, onReturn, onDismiss }: {
  conversation: { id: string; name: string; phone: string; assignedTo?: string | null };
  reasons: Reason[];
  members: Array<{ id: string; name: string }>;
  currentUserId: string;
  canTransfer: boolean;
  busy: boolean;
  apiFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onCloseConversation: (reason: string, note: string) => Promise<boolean>;
  onTransfer: (userId: string) => Promise<boolean>;
  onReturn: () => Promise<boolean>;
  onDismiss: () => void;
}) {
  const [option, setOption] = useState<Option>('menu');
  const [deal, setDeal] = useState<Deal | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [stage, setStage] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [product, setProduct] = useState('');
  const [price, setPrice] = useState('');
  const [target, setTarget] = useState('');

  useEffect(() => {
    let alive = true;
    apiFetch('/api/deals').then(r => r.ok ? r.json() : null).then(data => {
      if (!alive || !data) return;
      setStages(Array.isArray(data.stages) ? data.stages : []);
      const found = dealForConversation<Deal>(Array.isArray(data.deals) ? data.deals : [], conversation.id, conversation.phone);
      setDeal(found);
      if (found) setStage(found.stage);
    }).catch(() => undefined).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [conversation.id]);

  const disabled = busy || working;
  const others = members.filter(m => m.id !== (conversation.assignedTo ?? currentUserId));
  const cents = parsePriceBRL(price);

  async function dealCall(path: string, body: Record<string, unknown>): Promise<boolean> {
    if (!deal) { setError('Este atendimento ainda não tem negócio em Negócios.'); return false; }
    const response = await apiFetch(`/api/deals/${encodeURIComponent(deal.id)}/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, expectedVersion: deal.version })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 409 && data.deal) setDeal(data.deal);
      setError(data.error || 'Não foi possível atualizar o negócio.');
      return false;
    }
    if (data.deal) setDeal(data.deal);
    return true;
  }

  async function run(work: () => Promise<boolean>) {
    setWorking(true); setError('');
    try { if (await work()) onDismiss(); }
    catch { setError('Sem conexão com o servidor. Tente de novo.'); }
    finally { setWorking(false); }
  }

  const back = <button type="button" onClick={() => { setOption('menu'); setError(''); }} disabled={disabled}>Voltar</button>;
  const reasonFields = <>
    <label>Motivo do encerramento
      <select required value={reason} onChange={e => setReason(e.target.value)}>
        <option value="">Selecione o motivo...</option>
        {reasons.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </label>
    <label>Observação (opcional)
      <textarea rows={3} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} placeholder="Ex.: retornar em janeiro, interessado no curso noturno..."/>
    </label>
  </>;

  return <div className="close-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="finish-title">
    <div className="close-dialog finish-dialog">
      <h3 id="finish-title">Finalizar atendimento de {conversation.name}</h3>
      {error && <p role="alert" className="finish-error">{error}</p>}

      {option === 'menu' && <>
        <p>O que fazer com este atendimento?</p>
        <div className="finish-options">
          <button type="button" onClick={() => setOption('stage')} disabled={disabled}><GitBranch size={20} aria-hidden="true"/><span><b>Mudar etapa do funil</b><small>Registra a etapa em Negócios e encerra.</small></span></button>
          <button type="button" onClick={() => setOption('sale')} disabled={disabled}><BadgeCheck size={20} aria-hidden="true"/><span><b>Venda concluída</b><small>Confirma a venda com produto e preço.</small></span></button>
          <button type="button" onClick={() => setOption('transfer')} disabled={disabled || !canTransfer}><ArrowRightLeft size={20} aria-hidden="true"/><span><b>Transferir negócio</b><small>{canTransfer ? 'Passa a conversa e o negócio para outro atendente.' : 'Sua conta não transfere atendimentos.'}</small></span></button>
          <button type="button" onClick={() => setOption('return')} disabled={disabled}><Undo2 size={20} aria-hidden="true"/><span><b>Devolver para a {QUEUE_NAME}</b><small>Outro atendente pega depois.</small></span></button>
          <button type="button" onClick={() => setOption('close')} disabled={disabled}><XCircle size={20} aria-hidden="true"/><span><b>Encerrar sem venda</b><small>Encerra com o motivo.</small></span></button>
        </div>
        <div className="close-dialog-actions"><button type="button" onClick={onDismiss} disabled={disabled}>Cancelar</button></div>
      </>}

      {option === 'stage' && <form onSubmit={e => { e.preventDefault(); if (!stage || !reason) return; void run(async () => {
        if (deal && stage !== deal.stage && !(await dealCall('stage', { stage }))) return false;
        return onCloseConversation(reason, note);
      }); }}>
        <h4>Mudança de etapa</h4>
        {loading ? <p>Carregando o negócio...</p> : !deal ? <p role="alert">Este atendimento ainda não tem negócio em Negócios. Encerre sem venda ou abra o negócio antes.</p> : <>
          <label>Etapa
            <select required value={stage} onChange={e => setStage(e.target.value)}>
              {stages.map(item => <option key={item.id} value={item.id}>{item.label}{item.id === deal.stage ? ' (atual)' : ''}</option>)}
            </select>
          </label>
          {reasonFields}
        </>}
        <div className="close-dialog-actions">{back}<button type="submit" className="primary" disabled={disabled || !deal || !stage || !reason}>{working ? 'Registrando...' : 'Registrar e encerrar'}</button></div>
      </form>}

      {option === 'sale' && <form onSubmit={e => { e.preventDefault(); if (!cents || !product.trim()) return; void run(async () => {
        if (!(await dealCall('sale', { product: product.trim(), priceCents: cents }))) return false;
        return onCloseConversation('matriculado', note || `Venda: ${product.trim()} (${formatBRL(cents)})`);
      }); }}>
        <h4>Venda concluída com sucesso?</h4>
        {loading ? <p>Carregando o negócio...</p> : !deal ? <p role="alert">Este atendimento ainda não tem negócio em Negócios para registrar a venda.</p> : <>
          {deal.sale && <p>Venda já registrada: <b>{deal.sale.product}</b>, {formatBRL(deal.sale.priceCents)}. Confirmar de novo substitui.</p>}
          <label>Produto vendido (curso)
            <input required maxLength={120} value={product} onChange={e => setProduct(e.target.value)} placeholder="Ex.: Graduação em Gastronomia 2027.1"/>
          </label>
          <label>Preço (R$)
            <input required inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="Ex.: 1.250,00" aria-invalid={price !== '' && !cents} aria-describedby="finish-price-help"/>
          </label>
          <small id="finish-price-help">{price && !cents ? 'Preço inválido: use números, como 1.250,00.' : cents ? `Valor: ${formatBRL(cents)}` : 'Obrigatório para concluir a venda.'}</small>
          <label>Observação (opcional)
            <textarea rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)}/>
          </label>
          <p>O negócio vai para a etapa final e o atendimento é encerrado como venda realizada.</p>
        </>}
        <div className="close-dialog-actions">{back}<button type="submit" className="primary" disabled={disabled || !deal || !cents || !product.trim()}>{working ? 'Registrando...' : 'Confirmar venda'}</button></div>
      </form>}

      {option === 'transfer' && <form onSubmit={e => { e.preventDefault(); if (!target) return; void run(() => onTransfer(target)); }}>
        <h4>Transferir negócio</h4>
        <label>Enviar para o atendente
          <select required value={target} onChange={e => setTarget(e.target.value)}>
            <option value="">Selecione...</option>
            {others.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </label>
        <p>A conversa e o card em Negócios passam para o atendente escolhido.</p>
        <div className="close-dialog-actions">{back}<button type="submit" className="primary" disabled={disabled || !target}>{working ? 'Transferindo...' : 'Transferir'}</button></div>
      </form>}

      {option === 'return' && <div>
        <h4>Devolver para a {QUEUE_NAME}</h4>
        <p>O lead volta para a {QUEUE_NAME} e fica disponível para outro atendente (ou para a distribuição automática).</p>
        <div className="close-dialog-actions">{back}<button type="button" className="primary" disabled={disabled} onClick={() => run(onReturn)}>{working ? 'Enviando...' : 'Enviar'}</button></div>
      </div>}

      {option === 'close' && <form onSubmit={e => { e.preventDefault(); if (!reason) return; void run(() => onCloseConversation(reason, note)); }}>
        <h4>Encerrar sem venda</h4>
        {reasonFields}
        <div className="close-dialog-actions">{back}<button type="submit" className="danger" disabled={disabled || !reason}>{working ? 'Encerrando...' : 'Encerrar'}</button></div>
      </form>}
    </div>
  </div>;
}
