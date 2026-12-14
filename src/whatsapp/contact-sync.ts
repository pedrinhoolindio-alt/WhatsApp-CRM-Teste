// Sincronização de contatos e status de mensagens vindos do WhatsApp. Extraído do
// startWhatsApp no server.ts na F1.4 sem mudar comportamento; o estado chega por injeção.
import { phoneFromJid } from './messages.js';
import { rememberEarlyStatus, takeEarlyStatus } from './early-status.js';
import { contactKey } from '../crm/stores.js';
import { companyOfId, scopedId } from '../crm/company-scope.js';
import { DEFAULT_COMPANY_ID } from '../accounts/companies-store.js';
import type { DeliveryStatusName, StoredContact, StoredConversation, StoredMessage } from '../crm/types.js';

export type ContactSyncDeps = {
  contacts: Map<string, StoredContact>;
  conversations: Map<string, StoredConversation>;
  persistContacts: () => void;
  emitConversationEvent: (event: string, payload: any, chatId: string) => void;
  /** Multiempresa: empresa do número que mandou os contatos (só mexe nos dela). */
  companyId?: string;
};

export function syncWhatsAppContacts(items: any[], { contacts, conversations, persistContacts, emitConversationEvent, companyId = DEFAULT_COMPANY_ID }: ContactSyncDeps) {
  if (!Array.isArray(items) || items.length === 0) return;
  let changed = false;
  for (const item of items) {
    const jid = typeof item?.id === 'string' ? item.id : typeof item?.jid === 'string' ? item.jid : '';
    // "name" é o nome salvo na agenda sincronizada. "notify" é o pushName
    // do perfil e pode ser o nome da própria conta conectada; não usar como agenda.
    const whatsappName = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!whatsappName) continue;
    if (!jid || !whatsappName) continue;

    const phone = phoneFromJid(jid) || (typeof item?.phoneNumber === 'string' ? item.phoneNumber.replace(/\D/g, '') : '');
    const existing = [...contacts.values()].find(contact => companyOfId(contact.id) === companyId &&
      (contact.jid === jid || (phone && contact.phone === phone))
    );
    const id = existing?.id || scopedId(contactKey(phone, jid), companyId);
    const updated: StoredContact = {
      id,
      jid,
      phone: phone || existing?.phone || '',
      whatsappName,
      crmName: existing?.crmName || '',
      updatedAt: new Date().toISOString()
    };
    contacts.set(id, updated);
    changed = true;

    for (const conversation of conversations.values()) {
      if (companyOfId(conversation.id) !== companyId) continue;
      const matches = conversation.id === scopedId(jid, companyId) || (phone && conversation.phone.replace(/\D/g, '') === phone);
      if (matches) {
        conversation.name = whatsappName;
        emitConversationEvent('whatsapp:contact-updated', {
          chatId: conversation.id,
          name: whatsappName,
          whatsappName,
          phone: updated.phone
        }, conversation.id);
      }
    }
  }
  if (changed) persistContacts();
}

/** Apaga dos contatos o nome da própria conta conectada (pushName que vazou como nome de agenda). */
export function clearOwnWhatsAppName(me: any, { contacts, conversations, persistContacts, emitConversationEvent, companyId = DEFAULT_COMPANY_ID }: ContactSyncDeps) {
  const ownWhatsAppName = String((me as any)?.name || '').trim().toLocaleLowerCase('pt-BR');
  if (ownWhatsAppName) {
    let staleNamesRemoved = false;
    for (const contact of contacts.values()) {
      if (companyOfId(contact.id) !== companyId) continue;
      if (contact.whatsappName.trim().toLocaleLowerCase('pt-BR') === ownWhatsAppName) {
        contact.whatsappName = '';
        contact.updatedAt = new Date().toISOString();
        staleNamesRemoved = true;
        for (const conversation of conversations.values()) {
          if (companyOfId(conversation.id) !== companyId) continue;
          if (conversation.phone && contact.phone && conversation.phone.replace(/\D/g, '') === contact.phone.replace(/\D/g, '')) {
            conversation.name = contact.crmName || contact.phone;
            emitConversationEvent('whatsapp:contact-updated', {
              chatId: conversation.id,
              name: conversation.name,
              whatsappName: '',
              clearWhatsappName: true,
              phone: contact.phone
            }, conversation.id);
          }
        }
      }
    }
    if (staleNamesRemoved) persistContacts();
  }
}

/** Registra e repassa aos clientes o status de envio (enviado, entregue, lido, falha). */
const STATUS_NAMES: Record<number, DeliveryStatusName> = { 0: 'failed', 1: 'pending', 2: 'sent', 3: 'delivered', 4: 'read', 5: 'played' };
const STATUS_RANK: Record<DeliveryStatusName, number> = { failed: 0, pending: 1, sent: 2, delivered: 3, read: 4, played: 5 };

/**
 * F1.7: o status de entrega só avança. O WhatsApp repete e reordena recibos (ex.: "entregue"
 * chegando depois de "lido"); repetir ou voltar não muda nada nem é reenviado à tela.
 * Falha vale enquanto a mensagem não foi lida; um recibo de entrega ou leitura posterior
 * (ex.: reenvio interno do WhatsApp) prevalece sobre a falha.
 */
export function nextDeliveryStatus(current: DeliveryStatusName | undefined, incoming: DeliveryStatusName): boolean {
  if (current === incoming) return false;
  if (!current) return true;
  if (incoming === 'failed') return STATUS_RANK[current] < STATUS_RANK.read;
  if (current === 'failed') return STATUS_RANK[incoming] >= STATUS_RANK.delivered;
  return STATUS_RANK[incoming] > STATUS_RANK[current];
}

export function handleMessageStatusUpdates(updates: any[], { conversations, emitConversationEvent }: Pick<ContactSyncDeps, 'conversations' | 'emitConversationEvent'>) {
  for (const item of updates || []) {
    const update = item.update || {};
    if (typeof update.status !== 'number') continue;

    const statusName = (STATUS_NAMES[update.status] as DeliveryStatusName | undefined) ?? 'unknown';
    const stubCodes = Array.isArray((update as any).messageStubParameters)
      ? (update as any).messageStubParameters.map((value: unknown) => String(value)).slice(0, 5)
      : [];
    const messageId = item.key?.id || null;

    // O retorno de sendMessage() confirma apenas a aceitação inicial.
    // Este evento posterior informa se o WhatsApp marcou como enviado,
    // entregue, lido ou se houve falha (ex.: stub 463).
    console.log('[WhatsApp][message-status]', {
      id: messageId,
      status: update.status,
      statusName,
      stubCodes,
      messageStubType: (update as any).messageStubType ?? null,
      hasReceipt: Array.isArray((update as any).userReceipt) && (update as any).userReceipt.length > 0
    });

    if (!messageId || statusName === 'unknown') continue;
    // Procura de trás para frente: recibos são quase sempre de mensagens recentes.
    let owner: StoredConversation | undefined;
    let message: StoredMessage | undefined;
    for (const conversation of conversations.values()) {
      for (let i = conversation.messages.length - 1; i >= 0; i--) {
        if (conversation.messages[i].id === messageId) { owner = conversation; message = conversation.messages[i]; break; }
      }
      if (message) break;
    }
    const errorCode = statusName === 'failed' && stubCodes.length ? stubCodes.join(',') : null;
    if (!owner || !message) {
      // Guarda o maior status visto até a mensagem ser gravada (ver early-status.ts).
      const previous = takeEarlyStatus(messageId);
      const keep = previous && !nextDeliveryStatus(previous.statusName as DeliveryStatusName, statusName);
      rememberEarlyStatus(messageId, keep ? previous!.statusName : statusName, keep ? previous!.errorCode : errorCode);
      continue;
    }
    if (!nextDeliveryStatus(message.deliveryStatus, statusName)) continue;

    message.deliveryStatus = statusName;
    if (errorCode) message.deliveryErrorCode = errorCode;
    else delete message.deliveryErrorCode;
    emitConversationEvent('whatsapp:message-status', {
      id: messageId,
      status: update.status,
      statusName,
      errorCode
    }, owner.id);
  }
}
