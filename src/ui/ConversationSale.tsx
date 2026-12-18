// Venda deste atendimento (painel de detalhes da conversa): mostra o produto e o valor
// vinculados ao negócio desta conversa, ou o botão para registrar a venda.
import { useEffect, useState } from 'react';
import { BadgeDollarSign } from 'lucide-react';
import { dealForConversation, formatBRL } from './finish-dialog';
import type { UiDeal } from './deals-view';
import { SaleDialog } from './SaleDialog';

export function ConversationSale({ conversationId, phone }: { conversationId: string; phone: string }) {
  const [deal, setDeal] = useState<UiDeal | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoaded(false); setDeal(null);
    fetch('/api/deals', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { deals: [] })
      .then(data => { if (alive) { setDeal(dealForConversation(Array.isArray(data.deals) ? data.deals as UiDeal[] : [], conversationId, phone)); setLoaded(true); } })
      .catch(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [conversationId, phone]);

  return <div className="detail-section conversation-sale">
    <span>VENDA DESTE ATENDIMENTO</span>
    {!loaded ? <small>Carregando…</small>
      : !deal ? <small>Este atendimento ainda não tem negócio. Ele aparece quando alguém assume a conversa.</small>
      : <>
        {deal.sale ? <p><small>Produto e valor</small><b>{deal.sale.product} · {formatBRL(deal.sale.priceCents)}</b></p> : <small>Nenhuma venda registrada.</small>}
        <button className="tag-add" type="button" onClick={() => setOpen(true)}><BadgeDollarSign size={14}/> {deal.sale ? 'Corrigir venda' : 'Registrar venda (produto e valor)'}</button>
      </>}
    {open && deal && <SaleDialog deal={deal} onClose={() => setOpen(false)} onSaved={next => { setDeal(next); setOpen(false); }}/>}
  </div>;
}
