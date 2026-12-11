// Recibos de entrega que chegam antes de a mensagem existir no CRM.
// Na mensagem enviada pelo CRM, o WhatsApp costuma mandar "entregue" antes do eco
// (messages.upsert) que grava a mensagem. Sem guardar o recibo, ele se perdia e a tela
// ficava com 1 check numa mensagem já entregue.
const MAX = 500;
const early = new Map<string, { statusName: string; errorCode: string | null }>();

export function rememberEarlyStatus(id: string, statusName: string, errorCode: string | null) {
  early.delete(id);
  early.set(id, { statusName, errorCode });
  if (early.size > MAX) early.delete(early.keys().next().value as string);
}

export function takeEarlyStatus(id: string) {
  const found = early.get(id);
  if (found) early.delete(id);
  return found ?? null;
}
