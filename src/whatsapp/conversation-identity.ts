// F1.7: um contato, uma conversa, venha ele pelo número (PN, @s.whatsapp.net) ou pelo LID.
// O WhatsApp identifica o mesmo contato pelos dois endereços: uma mensagem pode chegar por um
// e a resposta do CRM sair pelo outro (o envio prefere o LID quando o Baileys conhece o
// mapeamento). Antes, cada endereço virava uma conversa: a resposta do CRM ia parar numa
// conversa nova, sem telefone, e a original ficava sem ela.
// Regra para achar a conversa de um endereço, em ordem:
//   1. a conversa com esse id;
//   2. o apelido aprendido (envio do CRM para outro endereço da conversa, ou mensagem que
//      chegou com os dois endereços);
//   3. a conversa do endereço alternativo que o WhatsApp mandou junto (remoteJidAlt);
//   4. a única conversa com o mesmo telefone (nunca junta quando há mais de uma).
// Sem nenhum desses vínculos, o endereço abre conversa própria: contatos diferentes nunca são
// juntados por suposição. Os apelidos ficam em memória (limite de 5.000); depois de reiniciar,
// os passos 3 e 4 continuam valendo.
import { companyOfId } from '../crm/company-scope.js';
import type { StoredConversation } from '../crm/types.js';

const ALIAS_LIMIT = 5000;

export type ConversationAliases = {
  /** Registra que `jid` é outro endereço da conversa `conversationId`. */
  link(jid: string, conversationId: string): void;
  get(jid: string): string | undefined;
  size(): number;
};

export function createConversationAliases(limit = ALIAS_LIMIT): ConversationAliases {
  const aliases = new Map<string, string>();
  return {
    link(jid, conversationId) {
      if (!jid || !conversationId || jid === conversationId) return;
      aliases.delete(jid);
      aliases.set(jid, conversationId);
      while (aliases.size > limit) {
        const oldest = aliases.keys().next().value;
        if (oldest === undefined) break;
        aliases.delete(oldest);
      }
    },
    get(jid) { return aliases.get(jid); },
    size() { return aliases.size; }
  };
}

const digitsOf = (value: string | undefined) => (value || '').replace(/\D/g, '');

/** Conversa de um telefone, só quando há exatamente uma com esse número. */
export function conversationByPhone(conversations: Map<string, StoredConversation>, phone: string | undefined, companyId?: string) {
  const digits = digitsOf(phone);
  if (digits.length < 10) return undefined;
  let found: StoredConversation | undefined;
  for (const conversation of conversations.values()) {
    // Multiempresa: só procura entre as conversas da mesma empresa.
    if (companyId !== undefined && companyOfId(conversation.id) !== companyId) continue;
    if (digitsOf(conversation.phone) !== digits) continue;
    if (found) return undefined;
    found = conversation;
  }
  return found;
}

/** Id da conversa onde guardar uma mensagem deste endereço (ou o próprio jid, se nova). */
export function resolveConversationId(
  { jid, alternateJid, phone, companyId }: { jid: string; alternateJid?: string; phone?: string; companyId?: string },
  conversations: Map<string, StoredConversation>,
  aliases: ConversationAliases
): string {
  if (conversations.has(jid)) return jid;
  const aliased = aliases.get(jid);
  if (aliased && conversations.has(aliased)) return aliased;
  if (alternateJid && conversations.has(alternateJid)) return alternateJid;
  const alternateAlias = alternateJid ? aliases.get(alternateJid) : undefined;
  if (alternateAlias && conversations.has(alternateAlias)) return alternateAlias;
  const byPhone = conversationByPhone(conversations, phone, companyId);
  if (byPhone) return byPhone.id;
  return jid;
}
