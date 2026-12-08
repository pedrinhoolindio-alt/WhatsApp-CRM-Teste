// Sincronização de contatos e status de mensagens vindos do WhatsApp. Extraído do
// startWhatsApp no server.ts na F1.4 sem mudar comportamento; o estado chega por injeção.
import { phoneFromJid } from './messages.js';
import { contactKey } from '../crm/stores.js';
import type { StoredContact, StoredConversation } from '../crm/types.js';

export type ContactSyncDeps = {
  contacts: Map<string, StoredContact>;
  conversations: Map<string, StoredConversation>;
  persistContacts: () => void;
  emitConversationEvent: (event: string, payload: any, chatId: string) => void;
};

export function syncWhatsAppContacts(items: any[], { contacts, conversations, persistContacts, emitConversationEvent }: ContactSyncDeps) {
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
    const existing = [...contacts.values()].find(contact =>
      contact.jid === jid || (phone && contact.phone === phone)
    );
    const id = existing?.id || contactKey(phone, jid);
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
      const matches = conversation.id === jid || (phone && conversation.phone.replace(/\D/g, '') === phone);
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
export function clearOwnWhatsAppName(me: any, { contacts, conversations, persistContacts, emitConversationEvent }: ContactSyncDeps) {
  const ownWhatsAppName = String((me as any)?.name || '').trim().toLocaleLowerCase('pt-BR');
  if (ownWhatsAppName) {
    let staleNamesRemoved = false;
    for (const contact of contacts.values()) {
      if (contact.whatsappName.trim().toLocaleLowerCase('pt-BR') === ownWhatsAppName) {
        contact.whatsappName = '';
        contact.updatedAt = new Date().toISOString();
        staleNamesRemoved = true;
        for (const conversation of conversations.values()) {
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
export function handleMessageStatusUpdates(updates: any[], { conversations, emitConversationEvent }: Pick<ContactSyncDeps, 'conversations' | 'emitConversationEvent'>) {
  for (const item of updates || []) {
    const update = item.update || {};
    if (typeof update.status !== 'number') continue;

    const statusNames: Record<number, string> = {
      0: 'failed',
      1: 'pending',
      2: 'sent',
      3: 'delivered',
      4: 'read',
      5: 'played'
    };
    const statusName = statusNames[update.status] || 'unknown';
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

    if (messageId) {
      const owningConversation = [...conversations.values()].find(conversation => conversation.messages.some(message => message.id === messageId));
      if (owningConversation) emitConversationEvent('whatsapp:message-status', {
        id: messageId,
        status: update.status,
        statusName,
        errorCode: statusName === 'failed' && stubCodes.length ? stubCodes.join(',') : null
      }, owningConversation.id);
    }
  }
}
