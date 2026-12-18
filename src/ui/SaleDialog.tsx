// Registrar venda (pedido do Pedro, 14/12): vincula um produto e o preço ao negócio do
// atendimento, para contar no faturamento. Usado no cartão de Negócios e no painel da conversa.
// O servidor confere permissão e versão (POST /api/deals/:id/sale).
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { formatBRL, parsePriceBRL } from './finish-dialog';
import type { UiDeal } from './deals-view';

type Product = { id: string; name: string; type: string; price: string };

export function SaleDialog({ deal, onClose, onSaved }: { deal: UiDeal; onClose: () => void; onSaved: (deal: UiDeal) => void }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [product, setProduct] = useState(deal.sale?.product ?? deal.course ?? '');
  const [price, setPrice] = useState(deal.sale ? (deal.sale.priceCents / 100).toFixed(2).replace('.', ',') : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    fetch('/api/products', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : { products: [] })
      .then(data => { if (alive) setProducts(Array.isArray(data.products) ? data.products : []); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  function pick(name: string) {
    setProduct(name);
    const found = products.find(item => item.name === name);
    if (found && !price && parsePriceBRL(found.price) !== null) setPrice(found.price.replace(/R\$\s*/i, ''));
  }

  async function save() {
    const cents = parsePriceBRL(price);
    if (!product.trim()) return setError('Informe o produto vendido.');
    if (cents === null) return setError('Informe o preço, por exemplo 1.250,00.');
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/deals/${encodeURIComponent(deal.id)}/sale`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product: product.trim(), priceCents: cents, expectedVersion: deal.version })
      });
      if (response.status === 401) window.dispatchEvent(new Event('crm:session-expired'));
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.deal) { onSaved(data.deal); return; }
      if (response.status === 409 && data.deal) onSaved(data.deal);
      setError(data.error || 'Não foi possível registrar a venda.');
    } catch { setError('Não foi possível registrar a venda.'); }
    finally { setBusy(false); }
  }

  const cents = parsePriceBRL(price);
  // Portal: o diálogo pode abrir de dentro de outro formulário (Encerrar atendimento).
  return createPortal(<div className="modal-backdrop sale-backdrop" role="presentation">
    <form className="qr-modal deal-modal sale-modal" role="dialog" aria-modal="true" aria-label={'Registrar venda de ' + deal.name} onSubmit={e => { e.preventDefault(); e.stopPropagation(); void save(); }}>
      <div className="deal-modal-head"><h2>{deal.sale ? 'Corrigir venda' : 'Registrar venda'}</h2><button type="button" onClick={onClose} aria-label="Fechar"><X size={18}/></button></div>
      <p className="deal-modal-sub">{deal.name}{deal.phone ? ' · ' + deal.phone : ''}. A venda entra no faturamento e o negócio vai para a última etapa do funil.</p>
      <div className="deal-form">
        <label className="deal-field"><span>Produto vendido *</span>
          <input list="sale-products" value={product} onChange={e => pick(e.target.value)} maxLength={120} required autoFocus placeholder="Escolha da lista ou digite"/>
          <datalist id="sale-products">{products.map(item => <option key={item.id} value={item.name}>{[item.type, item.price].filter(Boolean).join(' · ')}</option>)}</datalist>
        </label>
        <label className="deal-field"><span>Valor da venda (R$) *</span>
          <input value={price} onChange={e => setPrice(e.target.value)} inputMode="decimal" placeholder="1.250,00" required aria-describedby="sale-price-hint"/>
          <small id="sale-price-hint">{cents !== null ? 'Vai contar: ' + formatBRL(cents) : 'Use vírgula para os centavos.'}</small>
        </label>
      </div>
      {error && <p className="deal-form-error" role="alert">{error}</p>}
      <div className="contact-editor-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={busy}>{busy ? 'Salvando...' : 'Registrar venda'}</button></div>
    </form>
  </div>, document.body);
}
