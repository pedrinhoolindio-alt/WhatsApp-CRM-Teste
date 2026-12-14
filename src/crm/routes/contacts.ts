// Rotas de contatos (iniciar conversa, listar, editar). Extraídas do server.ts na F1.4 sem
// mudar comportamento; o estado e o socket do WhatsApp chegam por injeção.
import express from 'express';
import { currentUser, type CrmUser } from '../../auth.js';
import { actorOf } from '../access.js';
import { canEditContact, canViewAllContacts } from '../../domain/access-contract.js';
import { contactKey } from '../stores.js';
import { publicErrorMessage } from '../durable.js';
import { phoneFromJid, formatTime, validRecipientJid } from '../../whatsapp/messages.js';
import type { StoredContact, StoredConversation } from '../types.js';

export type WhatsAppAccess = {
  /** Socket do Baileys lido a cada uso. Com conversa: o do número dela; sem: qualquer número ligado. */
  socket: (conversationId?: string) => any | null;
  connected: (conversationId?: string) => boolean;
  /** Texto para quando o número da conversa está desligado. */
  unavailableMessage?: (conversationId: string) => string;
  /** Número para iniciar conversa (ativo): o pedido, se ligado; senão o primeiro ligado. */
  startLine?: (lineId?: string) => { lineId: string; socket: any } | null;
};

import { createConversationAliases, conversationByPhone, type ConversationAliases } from '../../whatsapp/conversation-identity.js';

import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied } from '../audited.js';

export type ContactRoutesDeps = {
  whatsapp: WhatsAppAccess;
  contacts: Map<string, StoredContact>;
  conversations: Map<string, StoredConversation>;
  upsertContact: (input: { jid: string; phone?: string; whatsappName?: string }) => StoredContact;
  persistContacts: () => void;
  resolveRecipientJidFromPhone: (phone: string) => Promise<string | null>;
  canViewConversation: (user: CrmUser, conversation: StoredConversation) => boolean;
  /** F1.8 (PR 5): contato ou conversa existente fora do alcance gera uma linha `denied`. */
  audit?: AuditLog;
  visibleConversations: (user: CrmUser) => unknown[];
  emitConversationHistory: () => void;
  emitConversationEvent: (event: string, payload: any, chatId: string) => void;
  /** F1.7: outros endereços (PN/LID) de cada conversa. */
  conversationAliases?: ConversationAliases;
  /** Ativo: quem inicia a conversa já fica como responsável; ela não entra na fila (Aquário). */
  assignToStarter?: (conversationId: string, user: CrmUser) => void;
};

export function contactRoutes({ whatsapp, contacts, conversations, upsertContact, persistContacts, resolveRecipientJidFromPhone, canViewConversation, visibleConversations, emitConversationHistory, emitConversationEvent, conversationAliases = createConversationAliases(), audit, assignToStarter }: ContactRoutesDeps) {
  const router = express.Router();

  // Conversa aberta na tela = lida. Sem isto o contador vivia só no navegador e voltava a
  // aparecer a cada atualização da lista.
  router.post('/api/conversations/:id/read', (req, res) => {
    const id = String(req.params.id ?? '');
    const conversation = conversations.get(id) ?? conversations.get(conversationAliases.get(id) ?? '');
    if (!conversation || !canViewConversation(currentUser(req), conversation)) return res.status(404).json({ error: 'Conversa não encontrada.' });
    if (conversation.unread !== 0) { conversation.unread = 0; conversations.set(conversation.id, conversation); }
    return res.json({ ok: true });
  });

  router.post('/api/contacts/start', async (req, res) => {
    if (!whatsapp.socket() || !whatsapp.connected()) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
    const requestedLine = typeof req.body?.lineId === 'string' && req.body.lineId ? req.body.lineId : undefined;
    const startLine = whatsapp.startLine ? whatsapp.startLine(requestedLine) : null;
    if (whatsapp.startLine && !startLine) return res.status(409).json({ error: 'O número escolhido está desligado. Ligue-o em Configurações > WhatsApp ou escolha outro.' });
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.replace(/\D/g, '') : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
    if (phone.length < 10 || phone.length > 15) {
      return res.status(400).json({ error: 'Informe o telefone com código do país e DDD.' });
    }
    try {
      const jid = await resolveRecipientJidFromPhone(phone);
      if (!jid) return res.status(422).json({ error: 'Este número não foi encontrado no WhatsApp. Confira o número e tente novamente.' });
      // F1.8 (PR 4): conversa que já existe segue as regras de acesso; nada é alterado nela
      // (nem o contato) por quem não a vê por completo.
      const already = conversations.get(jid) ?? conversations.get(conversationAliases.get(jid) ?? '') ?? conversationByPhone(conversations, phone);
      if (already && !canViewConversation(currentUser(req), already)) {
        auditDenied(audit, currentUser(req), 'contacts.start', { type: 'conversation', id: already.id }, already.id);
        return res.status(409).json({ error: 'Este número já tem um atendimento que não está com você. Peça a quem distribui os atendimentos.' });
      }
      const contact = upsertContact({ jid, phone, whatsappName: '' });
      if (name) {
        const updated = { ...contact, crmName: name, updatedAt: new Date().toISOString() };
        contacts.set(updated.id, updated);
        persistContacts();
      }
      const saved = contacts.get(contact.id) || contact;
      const displayName = saved.whatsappName || saved.crmName || phone;
      // F1.7: se o contato já tem conversa (pelo número ou pelo LID), usa a mesma.
      const existing = conversations.get(jid) ?? conversations.get(conversationAliases.get(jid) ?? '') ?? conversationByPhone(conversations, phone);
      let chatId = jid;
      if (!existing) {
        const conversation: StoredConversation = { id: jid, name: displayName, phone, lastMessage: 'Conversa iniciada pelo CRM', time: formatTime(), unread: 0, messages: [], ...(startLine ? { lineId: startLine.lineId } : {}) };
        conversations.set(jid, conversation);
      } else {
        chatId = existing.id;
        conversationAliases.link(jid, chatId);
        existing.phone = phone;
        existing.name = displayName;
        // Quem escolheu o número ao iniciar passa a conversar por ele.
        if (startLine && requestedLine) existing.lineId = startLine.lineId;
        conversations.set(chatId, existing);
      }
      assignToStarter?.(chatId, currentUser(req));
      emitConversationHistory();
      res.json({ ok: true, jid: chatId, phone, name: displayName, whatsappName: saved.whatsappName });
    } catch (error) {
      console.error('[CRM][contacts/start] Falha ao iniciar conversa:', error);
      res.status(502).json({ error: publicErrorMessage(error, 'Não foi possível validar o número no WhatsApp.') });
    }
  });

  // F1.8 (PR 4): contacts.view_all vê todos; sem ela, só os contatos das conversas que o
  // usuário vê por completo (pelo telefone ou pelo endereço do WhatsApp).
  function visibleContact(actor: CrmUser, contact: StoredContact): boolean {
    if (canViewAllContacts(actorOf(actor))) return true;
    const phone = (contact.phone || '').replace(/\D/g, '');
    return [...conversations.values()].some(conversation => canViewConversation(actor, conversation) &&
      ((phone && (conversation.phone || '').replace(/\D/g, '') === phone) || conversation.id === contact.jid));
  }

  router.get('/api/contacts', (req, res) => {
    const actor = currentUser(req);
    res.json([...contacts.values()].filter(contact => visibleContact(actor, contact)));
  });

  router.put('/api/contacts/:id', async (req, res) => {
    const id = req.params.id;
    const actor = currentUser(req);
    if (actorOf(actor).kind !== 'admin') {
      // Fora do alcance = 404 (não revela que existe); visível sem contacts.edit = 403.
      const stored = contacts.get(id) || [...contacts.values()].find(contact => contact.jid === id || (contact.phone && contact.phone === id));
      const linked = [...conversations.values()].find(conversation => conversation.id === id || conversation.phone === id || conversation.id === stored?.jid || conversation.id === conversationAliases.get(id));
      const visible = (linked && canViewConversation(actor, linked)) || (stored && visibleContact(actor, stored));
      if (!visible) {
        // Só registra quando o contato existe: id inventado não vira linha de auditoria.
        if (stored || linked) auditDenied(audit, actor, 'contacts.update', { type: 'contact', id: stored?.id ?? linked!.id }, linked?.id);
        return res.status(404).json({ error: 'Contato não encontrado.' });
      }
      if (!canEditContact(actorOf(actor))) {
        auditDenied(audit, actor, 'contacts.update', { type: 'contact', id: stored?.id ?? linked?.id ?? id }, linked?.id);
        return res.status(403).json({ error: 'Sua conta não pode editar contatos.' });
      }
    }
    const existing = contacts.get(id) || [...contacts.values()].find(contact =>
      contact.jid === id || (contact.phone && contact.phone === id)
    );

    const submittedPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const fallbackPhone = existing?.phone || (id.endsWith('@s.whatsapp.net') ? phoneFromJid(id) : '');
    const phone = (submittedPhone || fallbackPhone).replace(/\D/g, '');
    const crmName = typeof req.body?.crmName === 'string'
      ? req.body.crmName.trim().slice(0, 100)
      : (existing?.crmName || '');

    if (phone && (phone.length < 10 || phone.length > 15)) {
      return res.status(400).json({ error: 'Informe o telefone com código do país e DDD. Exemplo: 5511999999999.' });
    }

    // F1.8 (D2): um id que não é contato, conversa nem endereço do WhatsApp não cria cadastro.
    // Continua permitido editar conversa sem cadastro interno e endereço PN/LID (chat antigo).
    const knownConversation = conversations.has(id) || Boolean(conversationAliases.get(id)) ||
      [...conversations.values()].some(conversation => conversation.phone && conversation.phone === id);
    if (!existing && !knownConversation && !validRecipientJid(id)) return res.status(404).json({ error: 'Contato não encontrado.' });

    try {
      let resolvedJid = existing?.jid || (id.includes('@') ? id : '');
      const knownCurrentPhone = existing?.phone || phoneFromJid(id) || '';
      const phoneUnchanged = req.body?.phoneUnchanged === true && Boolean(phone);
      if (phone && phone !== knownCurrentPhone && !phoneUnchanged) {
        if (!whatsapp.socket() || !whatsapp.connected()) {
          return res.status(409).json({ error: 'Conecte o WhatsApp para validar um telefone novo.' });
        }
        const targetJid = await resolveRecipientJidFromPhone(phone);
        if (!targetJid) {
          return res.status(422).json({ error: 'O WhatsApp não confirmou esse número. Confira o código do país, DDD e número.' });
        }
        resolvedJid = targetJid;
      }

      // Chats antigos/LID sem registro interno também podem ser editados.
      const contactId = existing?.id || contactKey(phone, resolvedJid || id);
      const updated: StoredContact = {
        id: contactId,
        jid: resolvedJid || id,
        phone: phone || existing?.phone || '',
        whatsappName: existing?.whatsappName || '',
        crmName,
        updatedAt: new Date().toISOString()
      };
      contacts.set(updated.id, updated);
      persistContacts();

      const displayName = updated.whatsappName || updated.crmName || updated.phone || 'Contato do WhatsApp';
      for (const [conversationId, conversation] of conversations) {
        const matchesContact =
          conversation.id === id ||
          conversation.id === updated.jid ||
          conversation.id === existing?.jid ||
          Boolean(existing?.phone && conversation.phone === existing.phone) ||
          Boolean(updated.phone && conversation.phone === updated.phone);
        if (!matchesContact) continue;

        conversation.name = displayName;
        conversation.phone = updated.phone;
        conversations.set(conversationId, conversation);
        emitConversationEvent('whatsapp:contact-updated', {
          chatId: conversationId,
          contact: updated,
          name: displayName,
          phone: updated.phone
        }, conversationId);
      }

      res.json({ ok: true, contact: updated, name: displayName, phone: updated.phone });
    } catch (error) {
      console.error('[CRM][contacts] Falha ao validar/salvar cadastro:', error);
      res.status(500).json({ error: publicErrorMessage(error, 'Não foi possível salvar o contato.') });
    }
  });

  return router;
}
