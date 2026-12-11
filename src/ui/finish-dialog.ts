// Regras puras do "Finalizar atendimento" (pedido do Pedro, 11/12).
// Testadas em tests/distribuicao-leads.test.mjs.

/** "1.234,56", "R$ 1234,5", "990" → centavos. null se não for um preço válido maior que zero. */
export function parsePriceBRL(text: string): number | null {
  const clean = String(text ?? '').replace(/R\$|\s/gi, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$|^\d+(\.\d{1,2})$/.test(clean)) return null;
  let normalized: string;
  if (clean.includes(',')) normalized = clean.replace(/\./g, '').replace(',', '.');
  else if (/^\d+\.\d{1,2}$/.test(clean)) normalized = clean; // 990.50 (ponto decimal)
  else normalized = clean.replace(/\./g, '');
  const cents = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 100_000_000 ? cents : null;
}

export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export type FinishDeal = { id: string; version: number; stage: string; conversationId: string | null; phone: string | null };

/** Negócio do atendimento: o da conversa ou, se não houver, o do mesmo telefone. */
export function dealForConversation<T extends FinishDeal>(deals: T[], conversationId: string, phone: string): T | null {
  const digits = (phone || '').replace(/\D/g, '');
  return deals.find(deal => deal.conversationId === conversationId)
    ?? (digits ? deals.find(deal => (deal.phone || '').replace(/\D/g, '') === digits) ?? null : null);
}
