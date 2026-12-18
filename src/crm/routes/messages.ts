// Rotas de envio de mensagens e arquivos. Extraídas do server.ts na F1.4 sem mudar
// comportamento; o estado e o socket do WhatsApp chegam por injeção.
import express from 'express';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { companyScopeOf, currentUser, type CrmUser } from '../../auth.js';
import { companyOfId, jidOf, scopedId } from '../company-scope.js';
import { validRecipientJid, phoneFromJid, sanitizeIncomingFilename, extensionForIncomingMedia, toPublicMediaAttachment } from '../../whatsapp/messages.js';
import { cacheMessageForRetry } from '../../whatsapp/retry-cache.js';
import { publicErrorMessage } from '../durable.js';
import { sha256Of } from '../media-integrity.js';
import type { MediaKind, StoredConversation, StoredMediaAttachment } from '../types.js';
import type { WhatsAppAccess } from './contacts.js';
import { createIdempotencyCache, fingerprintOf, idempotent, type IdempotencyCache } from '../idempotency.js';
import { createConversationAliases, type ConversationAliases } from '../../whatsapp/conversation-identity.js';
import { createOutgoingMediaRegistry, newOutgoingMessageId, type OutgoingMediaRegistry } from '../outgoing-media.js';
import { MEDIA_DIR_MODE, MEDIA_FILE_MODE } from '../media-integrity.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied, beginAudit, type AuditedStep } from '../audited.js';
import { signWithAgentName } from '../agent-signature.js';

export type MessageRoutesDeps = {
  /** Registra o instante de uma resposta confirmada pelo WhatsApp, sem guardar o conteúdo. */
  recordReply?: (conversationId: string, at: string, actorId: string) => void;
  whatsapp: WhatsAppAccess;
  mediaDir: string;
  mediaFiles: Map<string, StoredMediaAttachment>;
  conversations: Map<string, StoredConversation>;
  persistMediaIndex: () => void;
  resolveRecipientJidFromPhone: (phone: string) => Promise<string | null>;
  /** F1.8 (PR 4): ok = pode enviar; forbidden = vê mas não pode responder (403); none = 404;
   * closed = atendimento finalizado, só envia depois de reabrir (409 conversation_closed). */
  replyAccess: (user: CrmUser, conversation: StoredConversation) => 'ok' | 'forbidden' | 'none' | 'closed';
  /** F1.7: envios repetidos com o mesmo Idempotency-Key não reenviam (src/crm/idempotency.ts). */
  idempotency?: IdempotencyCache;
  /** F1.7: liga o anexo enviado ao eco da mensagem, sem baixar de novo (src/crm/outgoing-media.ts). */
  outgoingMedia?: OutgoingMediaRegistry;
  /** F1.7: o endereço usado no envio passa a apontar para a conversa (PN/LID). */
  conversationAliases?: ConversationAliases;
  /** F1.8 (PR 5): intenção antes do envio (falha fechada) e resultado depois; recusas de escopo. */
  audit?: AuditLog;
  /** Guarda a mensagem enviada na conversa logo após a confirmação, sem esperar o eco. */
  onSent?: (conversationId: string, messageId: string, text: string) => void;
  /** Liga o nome do atendente ("*Ana:*" + quebra de linha) no texto e na legenda enviados ao cliente. */
  signAgentName?: boolean;
};

export function messageRoutes({ recordReply, whatsapp, mediaDir: MEDIA_DIR, mediaFiles, conversations, persistMediaIndex, resolveRecipientJidFromPhone, replyAccess, idempotency = createIdempotencyCache(), outgoingMedia = createOutgoingMediaRegistry(), conversationAliases = createConversationAliases(), audit, onSent, signAgentName = false }: MessageRoutesDeps) {
  const router = express.Router();
  // O envio já foi confirmado pelo WhatsApp: falha ao persistir o marco não desfaz a mensagem.
  const noteReply = (conversationId: string, actorId: string) => {
    try { recordReply?.(conversationId, new Date().toISOString(), actorId); }
    catch { console.error('[CRM][sla] Falha ao registrar o horário da resposta.'); }
  };
  const sendOnce = idempotent(idempotency, 'send', req => fingerprintOf(req.body?.jid, req.body?.to, req.body?.text));
  /**
   * F1.8 (D3): `jid` e `to` precisam apontar para a mesma conversa. Antes, `jid` de uma
   * conversa e `to` de outro número registravam o envio numa conversa e entregavam em outra.
   * Devolve a conversa indicada por `jid` (ou por um endereço já aprendido dela), ou
   * `mismatch` quando o telefone informado não é o dessa conversa.
   */
  /** requested já vem com a empresa de quem envia (scopedId): nunca acha conversa de outra. */
  function conversationForRequest(requested: string, digits: string): { conversation?: StoredConversation; mismatch: boolean } {
    const found = requested ? (conversations.get(requested) ?? conversations.get(conversationAliases.get(requested) ?? '')) : undefined;
    const conversation = found && companyOfId(found.id) === companyOfId(requested) ? found : undefined;
    if (!conversation || !digits) return { conversation, mismatch: false };
    const expected = conversation.phone.replace(/\D/g, '') || phoneFromJid(jidOf(conversation.id)).replace(/\D/g, '');
    return { conversation, mismatch: expected !== digits };
  }
  const CLOSED_ERROR = 'Este atendimento foi finalizado. Reabra a conversa para enviar mensagem.';
  const MISMATCH_ERROR = 'O telefone informado não pertence a esta conversa. Atualize a conversa e tente de novo.';
  const sendMediaOnce = idempotent(idempotency, 'send-media', req => fingerprintOf(req.query, req.get('content-type'), req.get('x-file-name'), req.get('x-caption'), Buffer.isBuffer(req.body) ? req.body : null));

  router.post('/api/messages/send-media', express.raw({ type: '*/*', limit: '50mb' }), sendMediaOnce, async (req, res) => {
    if (!whatsapp.socket() || !whatsapp.connected()) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Selecione um arquivo antes de enviar.' });
    const actorScope = companyScopeOf(currentUser(req));
    const requestedKey = scopedId(typeof req.query.jid === 'string' ? req.query.jid.trim() : '', actorScope);
    // O WhatsApp recebe o endereço sem a marca da empresa.
    const requestedJid = jidOf(requestedKey);
    const digits = typeof req.query.to === 'string' ? req.query.to.replace(/\D/g, '') : '';
    const rawName = typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : 'arquivo';
    let originalName = 'arquivo';
    try { originalName = sanitizeIncomingFilename(decodeURIComponent(rawName), 'arquivo'); } catch { originalName = sanitizeIncomingFilename(rawName, 'arquivo'); }
    const mimetype = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].split(';')[0].trim().toLowerCase().slice(0, 120) : 'application/octet-stream';
    const rawCaption = typeof req.headers['x-caption'] === 'string' ? req.headers['x-caption'] : '';
    const actor = currentUser(req);
    let caption = '';
    try { caption = decodeURIComponent(rawCaption).slice(0, 1000); } catch { caption = rawCaption.slice(0, 1000); }
    if (signAgentName && caption.trim()) caption = signWithAgentName(caption, actor?.name);
    const kind: Exclude<MediaKind, 'sticker'> = mimetype.startsWith('image/') ? 'image' : mimetype.startsWith('video/') ? 'video' : mimetype.startsWith('audio/') ? 'audio' : 'document';
    const target = conversationForRequest(requestedKey, digits);
    if (target.mismatch) return res.status(409).json({ error: MISMATCH_ERROR });
    let step: AuditedStep | null = null;
    try {
      let recipientJid = '';
      if (digits.length >= 10 && digits.length <= 15) {
        const resolved = await resolveRecipientJidFromPhone(digits);
        if (resolved) recipientJid = resolved;
        else if (validRecipientJid(requestedJid)) recipientJid = requestedJid;
        else return res.status(422).json({ error: 'O WhatsApp não confirmou este número como destinatário.' });
      } else if (validRecipientJid(requestedJid)) recipientJid = requestedJid;
      else return res.status(422).json({ error: 'Esta conversa não possui um destinatário válido para envio.' });
      const linkedConversation = target.conversation ?? [...conversations.values()].find(conversation => companyOfId(conversation.id) === actorScope && (conversation.id === requestedKey || (digits && conversation.phone.replace(/\D/g, '') === digits)));
      const reply = linkedConversation ? replyAccess(actor, linkedConversation) : 'none';
      if (!linkedConversation || reply === 'none') {
        if (linkedConversation) auditDenied(audit, actor, 'messages.send_media', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(404).json({ error: 'Conversa não encontrada.' });
      }
      if (reply === 'closed') {
        auditDenied(audit, actor, 'messages.send_media', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(409).json({ error: CLOSED_ERROR, code: 'conversation_closed' });
      }
      if (reply === 'forbidden') {
        auditDenied(audit, actor, 'messages.send_media', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(403).json({ error: 'Sua conta não pode responder nesta conversa.' });
      }
      // Vários números: a resposta sai pelo número da conversa. Desligado = nada sai por outro.
      const lineSocket = whatsapp.socket(linkedConversation.id);
      if (!lineSocket) return res.status(409).json({ error: whatsapp.unavailableMessage?.(linkedConversation.id) ?? 'WhatsApp não está conectado.' });
      // F1.8 (PR 5): intenção gravada antes de tocar no disco ou no WhatsApp. Sem ela, 503.
      step = beginAudit(audit, res, actor, { action: 'messages.send_media', target: { type: 'conversation', id: linkedConversation.id }, conversationId: linkedConversation.id, details: { kind } });
      if (!step) return;
      // F1.7: o eco do envio (e as respostas) por este endereço entram nesta conversa.
      conversationAliases.link(recipientJid, linkedConversation.id);
      const buffer = req.body as Buffer;
      const payload: Record<string, any> = kind === 'image' ? { image: buffer, mimetype, ...(caption ? { caption } : {}) } : kind === 'video' ? { video: buffer, mimetype, ...(caption ? { caption } : {}) } : kind === 'audio' ? { audio: buffer, mimetype, ptt: false } : { document: buffer, mimetype, fileName: originalName, ...(caption ? { caption } : {}) };
      const id = randomUUID();
      const storageName = id + extensionForIncomingMedia(kind, mimetype, originalName);
      const finalPath = path.join(MEDIA_DIR, storageName);
      fs.mkdirSync(MEDIA_DIR, { recursive: true, mode: MEDIA_DIR_MODE });
      await fs.promises.writeFile(finalPath, buffer, { flag: 'wx', mode: MEDIA_FILE_MODE });
      const stored: StoredMediaAttachment = { id, kind, originalName, mimetype, size: buffer.length, url: '/api/media/' + id, createdAt: new Date().toISOString(), storageName, sha256: sha256Of(buffer) };
      // F1.7: o id da mensagem é escolhido aqui, e o anexo fica registrado para o eco que o
      // Baileys emite do próprio envio: o recebimento usa este arquivo em vez de baixar outro.
      const messageId = newOutgoingMessageId();
      const unregister = outgoingMedia.register(messageId, stored);
      try {
        mediaFiles.set(id, stored);
        persistMediaIndex();
        const sent = await lineSocket.sendMessage(recipientJid, payload as any, { messageId });
        if (sent) cacheMessageForRetry(sent);
        if (!sent?.key?.id) throw new Error('O WhatsApp não confirmou o envio do arquivo.');
        step.ok({ messageId: sent.key.id, kind });
        noteReply(linkedConversation.id, actor.id);
        return res.json({ ok: true, id: sent.key.id, jid: recipientJid, status: 'sent_to_whatsapp', attachment: toPublicMediaAttachment(stored) });
      } catch (error) {
        unregister();
        mediaFiles.delete(id);
        await fs.promises.rm(finalPath, { force: true }).catch(() => undefined);
        try { persistMediaIndex(); } catch (persistError) { console.error('[CRM][media] Falha ao reverter índice:', persistError); }
        throw error;
      }
    } catch (error) {
      step?.error('send_failed', { kind });
      const message = publicErrorMessage(error, 'Não foi possível enviar o arquivo.');
      console.error('[WhatsApp][send-media] Falha no envio:', error);
      return res.status(502).json({ error: message });
    }
  });
  router.post('/api/messages/send', sendOnce, async (req, res) => {
    if (!whatsapp.socket() || !whatsapp.connected()) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
    const { jid: requestedJid, to, text } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Informe o texto da mensagem.' });

    const actor = currentUser(req);
    const actorScope = companyScopeOf(actor);
    const requestedKey = scopedId(typeof requestedJid === 'string' ? requestedJid.trim() : '', actorScope);
    // O WhatsApp recebe o endereço sem a marca da empresa.
    const requested = jidOf(requestedKey);
    const digits = typeof to === 'string' ? to.replace(/\D/g, '') : '';
    let recipientJid = '';
    const target = conversationForRequest(requestedKey, digits);
    if (target.mismatch) return res.status(409).json({ error: MISMATCH_ERROR });
    let step: AuditedStep | null = null;

    try {
      // Sempre que houver telefone real, resolvemos o endereço PN no WhatsApp.
      // Isso evita enviar diretamente para um LID, que pode não ser roteável como destinatário.
      if (digits.length >= 10 && digits.length <= 15) {
        const resolved = await resolveRecipientJidFromPhone(digits);
        if (resolved) {
          recipientJid = resolved;
        } else if (validRecipientJid(requested)) {
          // Se a verificação por telefone falhar, aproveita somente um JID salvo e válido.
          recipientJid = requested;
        } else {
          return res.status(422).json({ error: 'O WhatsApp não confirmou esse número como destinatário. Atualize o telefone do contato antes de enviar.' });
        }
      } else if (validRecipientJid(requested)) {
        recipientJid = requested;
      } else {
        return res.status(422).json({ error: 'Esta conversa não possui um número de telefone confirmado para envio. Atualize o cadastro do cliente.' });
      }

      const linkedConversation = target.conversation ?? [...conversations.values()].find(conversation => companyOfId(conversation.id) === actorScope && (conversation.id === requestedKey || (digits && conversation.phone.replace(/\D/g, '') === digits)));
      const reply = linkedConversation ? replyAccess(actor, linkedConversation) : 'none';
      if (!linkedConversation || reply === 'none') {
        if (linkedConversation) auditDenied(audit, actor, 'messages.send', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(404).json({ error: 'Conversa não encontrada.' });
      }
      if (reply === 'closed') {
        auditDenied(audit, actor, 'messages.send', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(409).json({ error: CLOSED_ERROR, code: 'conversation_closed' });
      }
      if (reply === 'forbidden') {
        auditDenied(audit, actor, 'messages.send', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(403).json({ error: 'Sua conta não pode responder nesta conversa.' });
      }
      // Vários números: a resposta sai pelo número da conversa. Desligado = nada sai por outro.
      const lineSocket = whatsapp.socket(linkedConversation.id);
      if (!lineSocket) return res.status(409).json({ error: whatsapp.unavailableMessage?.(linkedConversation.id) ?? 'WhatsApp não está conectado.' });
      // F1.8 (PR 5): intenção gravada antes do envio (nunca o texto). Sem ela, 503 e nada sai.
      step = beginAudit(audit, res, actor, { action: 'messages.send', target: { type: 'conversation', id: linkedConversation.id }, conversationId: linkedConversation.id });
      if (!step) return;
      // F1.7: o eco do envio (e as respostas) por este endereço entram nesta conversa.
      conversationAliases.link(recipientJid, linkedConversation.id);

      console.log('[WhatsApp][send] Resolved recipient', {
        source: requested.endsWith('@lid') ? 'saved-lid' : digits.length > 0 ? 'phone-mapping' : 'saved-jid',
        destinationType: recipientJid.split('@')[1] || 'unknown',
        hasPhone: digits.length > 0
      });
      const outgoing = signAgentName ? signWithAgentName(text.trim(), actor?.name) : text.trim();
      const sent = await lineSocket.sendMessage(recipientJid, { text: outgoing });
      if (sent) cacheMessageForRetry(sent); // Disponibiliza a mensagem enviada para retries de outros dispositivos.
      if (!sent?.key?.id) {
        step.error('not_confirmed');
        return res.status(502).json({ error: 'O WhatsApp não confirmou o envio da mensagem.' });
      }
      step.ok({ messageId: sent.key.id });
      noteReply(linkedConversation.id, actor.id);
      onSent?.(linkedConversation.id, sent.key.id, outgoing);
      res.json({ ok: true, id: sent.key.id, jid: recipientJid, status: 'sent_to_whatsapp' });
    } catch (error) {
      step?.error('send_failed');
      const message = publicErrorMessage(error, 'Não foi possível enviar a mensagem.');
      console.error('[WhatsApp][send] Falha ao resolver ou enviar destinatário:', error);
      res.status(502).json({ error: message });
    }
  });

  return router;
}
