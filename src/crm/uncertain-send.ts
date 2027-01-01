// R-4 (parecer v3 do PR #141): conferência de um envio com resultado incerto, no navegador.
// O servidor marca com code 'send_uncertain' as respostas em que a mensagem pode ter saído
// (409 de intenção pendente; 502 depois de chamar o WhatsApp). O atendente confere a conversa e
// decide: 'sent' (já foi: nada é reenviado e a chave é descartada) ou 'not_sent' (não saiu: a
// intenção é apagada no servidor e o envio é refeito com a mesma chave). Nunca há reenvio sem
// essa decisão explícita.
import type { SendKeys } from './send-keys';

export const SEND_UNCERTAIN = 'send_uncertain';
export type SendScope = 'send' | 'send-media';
export type UncertainSend = { scope: SendScope; key: string; signature: string; conversationId: string; text: string; file?: File };

export const isUncertainResponse = (status: number, body: unknown) =>
  (status === 409 || status >= 500) && Boolean(body && typeof body === 'object' && (body as { code?: unknown }).code === SEND_UNCERTAIN);

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Grava a decisão no servidor e atualiza a chave guardada no navegador. Devolve true quando o
 * chamador deve refazer o envio (decisão 'not_sent').
 */
export async function resolveUncertainSend(fetchFn: Fetch, keys: SendKeys, pending: Pick<UncertainSend, 'scope' | 'key' | 'signature'>, decision: 'sent' | 'not_sent'): Promise<boolean> {
  const response = await fetchFn('/api/messages/send-intents/resolve', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: pending.scope, key: pending.key, decision })
  });
  let data: { error?: string } = {};
  try { data = await response.json(); } catch { /* corpo vazio */ }
  // 404: o servidor já não tem pendente com esta chave (ex.: o eco do WhatsApp concluiu o envio,
  // ou outra aba já conferiu). Para 'sent' isso basta; para 'not_sent' o refazer com a mesma
  // chave recebe o resultado já gravado (sem reenviar) ou envia uma vez.
  if (!response.ok && response.status !== 404) throw new Error(data.error || 'Não foi possível registrar a conferência.');
  if (decision === 'sent') { keys.confirm(pending.signature); return false; }
  keys.clearUncertain(pending.signature);
  return true;
}
