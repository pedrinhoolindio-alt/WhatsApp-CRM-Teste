// Rotas de envio de mensagens e arquivos. Extraídas do server.ts na F1.4 sem mudar
// comportamento; o estado e o socket do WhatsApp chegam por injeção.
import express from 'express';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { currentUser, type CrmUser } from '../../auth.js';
import { validRecipientJid, phoneFromJid, sanitizeIncomingFilename, extensionForIncomingMedia, toPublicMediaAttachment } from '../../whatsapp/messages.js';
import { cacheMessageForRetry } from '../../whatsapp/retry-cache.js';
import { publicErrorMessage } from '../durable.js';
import { sha256Of } from '../media-integrity.js';
import type { MediaKind, StoredConversation, StoredMediaAttachment } from '../types.js';
import type { WhatsAppAccess } from './contacts.js';
import { createIdempotencyCache, fingerprintOf, idempotent, SEND_UNCERTAIN, type IdempotencyCache } from '../idempotency.js';
import { decodeLedgerId, LedgerUnavailableError } from '../durable-send-ledger.js';
import { actorOf } from '../access.js';
import { canUseAdminCapability } from '../../domain/access-contract.js';
import type { DurableSendLedger } from '../durable-send-ledger.js';
import { createConversationAliases, type ConversationAliases } from '../../whatsapp/conversation-identity.js';
import { createOutgoingMediaRegistry, newOutgoingMessageId, type OutgoingMediaRegistry } from '../outgoing-media.js';
import { MEDIA_DIR_MODE, MEDIA_FILE_MODE } from '../media-integrity.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied, beginAudit, type AuditedStep } from '../audited.js';

export type MessageRoutesDeps = {
  /** Registra o instante de uma resposta confirmada pelo WhatsApp, sem guardar o conteúdo. */
  recordReply?: (conversationId: string, at: string) => void;
  whatsapp: WhatsAppAccess;
  mediaDir: string;
  mediaFiles: Map<string, StoredMediaAttachment>;
  conversations: Map<string, StoredConversation>;
  persistMediaIndex: () => void;
  resolveRecipientJidFromPhone: (phone: string) => Promise<string | null>;
  /** F1.8 (PR 4): ok = pode enviar; forbidden = vê mas não pode responder (403); none = 404. */
  replyAccess: (user: CrmUser, conversation: StoredConversation) => 'ok' | 'forbidden' | 'none';
  /** F1.7: envios repetidos com o mesmo Idempotency-Key não reenviam (src/crm/idempotency.ts). */
  idempotency?: IdempotencyCache;
  /** F1.7: liga o anexo enviado ao eco da mensagem, sem baixar de novo (src/crm/outgoing-media.ts). */
  outgoingMedia?: OutgoingMediaRegistry;
  /** F1.7: o endereço usado no envio passa a apontar para a conversa (PN/LID). */
  conversationAliases?: ConversationAliases;
  /** F1.7: livro durável para impedir reenvio após reinício com resultado ambíguo. */
  durableSendLedger?: DurableSendLedger;
  /** F1.8 (PR 5): intenção antes do envio (falha fechada) e resultado depois; recusas de escopo. */
  audit?: AuditLog;
};

export function messageRoutes({ recordReply, whatsapp, mediaDir: MEDIA_DIR, mediaFiles, conversations, persistMediaIndex, resolveRecipientJidFromPhone, replyAccess, idempotency = createIdempotencyCache(), outgoingMedia = createOutgoingMediaRegistry(), conversationAliases = createConversationAliases(), durableSendLedger, audit }: MessageRoutesDeps) {
  const router = express.Router();
  // O envio já foi confirmado pelo WhatsApp: falha ao persistir o marco não desfaz a mensagem.
  const noteReply = (conversationId: string) => {
    try { recordReply?.(conversationId, new Date().toISOString()); }
    catch { console.error('[CRM][sla] Falha ao registrar o horário da resposta.'); }
  };
  const sendOnce = idempotent(idempotency, 'send', req => fingerprintOf(req.body?.jid, req.body?.to, req.body?.text), durableSendLedger);
  /**
   * F1.8 (D3): `jid` e `to` precisam apontar para a mesma conversa. Antes, `jid` de uma
   * conversa e `to` de outro número registravam o envio numa conversa e entregavam em outra.
   * Devolve a conversa indicada por `jid` (ou por um endereço já aprendido dela), ou
   * `mismatch` quando o telefone informado não é o dessa conversa.
   */
  function conversationForRequest(requested: string, digits: string): { conversation?: StoredConversation; mismatch: boolean } {
    const conversation = requested ? (conversations.get(requested) ?? conversations.get(conversationAliases.get(requested) ?? '')) : undefined;
    if (!conversation || !digits) return { conversation, mismatch: false };
    const expected = conversation.phone.replace(/\D/g, '') || phoneFromJid(conversation.id).replace(/\D/g, '');
    return { conversation, mismatch: expected !== digits };
  }
  const MISMATCH_ERROR = 'O telefone informado não pertence a esta conversa. Atualize a conversa e tente de novo.';
  const sendMediaOnce = idempotent(idempotency, 'send-media', req => fingerprintOf(req.query, req.get('content-type'), req.get('x-file-name'), req.get('x-caption'), Buffer.isBuffer(req.body) ? req.body : null), durableSendLedger);

  router.post('/api/messages/send-media', express.raw({ type: '*/*', limit: '50mb' }), sendMediaOnce, async (req, res) => {
    if (!whatsapp.socket() || !whatsapp.connected()) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: 'Selecione um arquivo antes de enviar.' });
    const requestedJid = typeof req.query.jid === 'string' ? req.query.jid.trim() : '';
    const digits = typeof req.query.to === 'string' ? req.query.to.replace(/\D/g, '') : '';
    const rawName = typeof req.headers['x-file-name'] === 'string' ? req.headers['x-file-name'] : 'arquivo';
    let originalName = 'arquivo';
    try { originalName = sanitizeIncomingFilename(decodeURIComponent(rawName), 'arquivo'); } catch { originalName = sanitizeIncomingFilename(rawName, 'arquivo'); }
    const mimetype = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].split(';')[0].trim().toLowerCase().slice(0, 120) : 'application/octet-stream';
    const rawCaption = typeof req.headers['x-caption'] === 'string' ? req.headers['x-caption'] : '';
    const actor = currentUser(req);
    let caption = '';
    try { caption = decodeURIComponent(rawCaption).slice(0, 1000); } catch { caption = rawCaption.slice(0, 1000); }
    const kind: Exclude<MediaKind, 'sticker'> = mimetype.startsWith('image/') ? 'image' : mimetype.startsWith('video/') ? 'video' : mimetype.startsWith('audio/') ? 'audio' : 'document';
    const target = conversationForRequest(requestedJid, digits);
    if (target.mismatch) return res.status(409).json({ error: MISMATCH_ERROR });
    let step: AuditedStep | null = null;
    let sendAttempted = false;
    try {
      let recipientJid = '';
      if (digits.length >= 10 && digits.length <= 15) {
        const resolved = await resolveRecipientJidFromPhone(digits);
        if (resolved) recipientJid = resolved;
        else if (validRecipientJid(requestedJid)) recipientJid = requestedJid;
        else return res.status(422).json({ error: 'O WhatsApp não confirmou este número como destinatário.' });
      } else if (validRecipientJid(requestedJid)) recipientJid = requestedJid;
      else return res.status(422).json({ error: 'Esta conversa não possui um destinatário válido para envio.' });
      const linkedConversation = target.conversation ?? [...conversations.values()].find(conversation => conversation.id === requestedJid || (digits && conversation.phone.replace(/\D/g, '') === digits));
      const reply = linkedConversation ? replyAccess(actor, linkedConversation) : 'none';
      if (!linkedConversation || reply === 'none') {
        if (linkedConversation) auditDenied(audit, actor, 'messages.send_media', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(404).json({ error: 'Conversa não encontrada.' });
      }
      if (reply === 'forbidden') {
        auditDenied(audit, actor, 'messages.send_media', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(403).json({ error: 'Sua conta não pode responder nesta conversa.' });
      }
      // F1.8 (PR 5): intenção gravada antes de tocar no disco ou no WhatsApp. Sem ela, 503.
      // beginAudit responde 503 por conta própria (dentro dele) quando a auditoria está fora do ar,
      // e o middleware de idempotência decide liberar a chave nesse res.json. Por isso a marca de
      // "nada foi enviado" precisa existir ANTES da chamada, não depois.
      res.locals.idempotencySafeToRetry = true;
      step = beginAudit(audit, res, actor, { action: 'messages.send_media', target: { type: 'conversation', id: linkedConversation.id }, conversationId: linkedConversation.id, details: { kind } });
      // Auditoria gravada: daqui em diante um 5xx só libera a chave se o catch provar que o envio não foi tentado.
      res.locals.idempotencySafeToRetry = false;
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
      const messageId = typeof res.locals.outgoingMessageId === 'string' ? res.locals.outgoingMessageId : newOutgoingMessageId();
      const unregister = outgoingMedia.register(messageId, stored);
      try {
        mediaFiles.set(id, stored);
        persistMediaIndex();
        // A partir daqui uma exceção/timeout não prova que o WhatsApp rejeitou a mensagem.
        // Mantemos o anexo e o vínculo para que um eco tardio possa ser reconciliado.
        sendAttempted = true;
        const sent = await whatsapp.socket()!.sendMessage(recipientJid, payload as any, { messageId });
        if (sent) cacheMessageForRetry(sent);
        if (!sent?.key?.id) throw new Error('O WhatsApp não confirmou o envio do arquivo.');
        step.ok({ messageId: sent.key.id, kind });
        noteReply(linkedConversation.id);
        return res.json({ ok: true, id: sent.key.id, jid: recipientJid, status: 'sent_to_whatsapp', attachment: toPublicMediaAttachment(stored) });
      } catch (error) {
        if (!sendAttempted) {
          unregister();
          mediaFiles.delete(id);
          await fs.promises.rm(finalPath, { force: true }).catch(() => undefined);
          try { persistMediaIndex(); } catch (persistError) { console.error('[CRM][media] Falha ao reverter índice:', persistError); }
        } else {
          // Resultado ambíguo: não apagar um arquivo que pode já ter sido entregue. O anexo fica
          // ligado à intenção durável: o eco (mesmo depois de 10 min) reaproveita este arquivo, e
          // só a decisão 'not_sent' o remove (resolveSendIntent).
          console.error('[CRM][media] Envio de mídia com resultado incerto; anexo preservado para reconciliação:', id);
          const link = res.locals.idempotencyLedgerKey as { key: string; fingerprint: string } | undefined;
          if (link && durableSendLedger) await durableSendLedger.attachMedia(link.key, link.fingerprint, id).catch(linkError => console.error('[CRM][media] Não foi possível ligar o anexo preservado à intenção:', linkError));
        }
        throw error;
      }
    } catch (error) {
      if (!sendAttempted) res.locals.idempotencySafeToRetry = true;
      step?.error('send_failed', { kind });
      const message = publicErrorMessage(error, 'Não foi possível enviar o arquivo.');
      console.error('[WhatsApp][send-media] Falha no envio:', error);
      return res.status(502).json({ error: message, ...(sendAttempted ? { code: SEND_UNCERTAIN } : {}) });
    }
  });
  router.post('/api/messages/send', sendOnce, async (req, res) => {
    if (!whatsapp.socket() || !whatsapp.connected()) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
    const { jid: requestedJid, to, text } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Informe o texto da mensagem.' });

    const requested = typeof requestedJid === 'string' ? requestedJid.trim() : '';
    const digits = typeof to === 'string' ? to.replace(/\D/g, '') : '';
    const actor = currentUser(req);
    let recipientJid = '';
    const target = conversationForRequest(requested, digits);
    if (target.mismatch) return res.status(409).json({ error: MISMATCH_ERROR });
    let step: AuditedStep | null = null;
    let sendAttempted = false;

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

      const linkedConversation = target.conversation ?? [...conversations.values()].find(conversation => conversation.id === requested || (digits && conversation.phone.replace(/\D/g, '') === digits));
      const reply = linkedConversation ? replyAccess(actor, linkedConversation) : 'none';
      if (!linkedConversation || reply === 'none') {
        if (linkedConversation) auditDenied(audit, actor, 'messages.send', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(404).json({ error: 'Conversa não encontrada.' });
      }
      if (reply === 'forbidden') {
        auditDenied(audit, actor, 'messages.send', { type: 'conversation', id: linkedConversation.id }, linkedConversation.id);
        return res.status(403).json({ error: 'Sua conta não pode responder nesta conversa.' });
      }
      // F1.8 (PR 5): intenção gravada antes do envio (nunca o texto). Sem ela, 503 e nada sai.
      // beginAudit responde 503 por conta própria (dentro dele) quando a auditoria está fora do ar,
      // e o middleware de idempotência decide liberar a chave nesse res.json. Por isso a marca de
      // "nada foi enviado" precisa existir ANTES da chamada, não depois.
      res.locals.idempotencySafeToRetry = true;
      step = beginAudit(audit, res, actor, { action: 'messages.send', target: { type: 'conversation', id: linkedConversation.id }, conversationId: linkedConversation.id });
      // Auditoria gravada: daqui em diante um 5xx só libera a chave se o catch provar que o envio não foi tentado.
      res.locals.idempotencySafeToRetry = false;
      if (!step) return;
      // F1.7: o eco do envio (e as respostas) por este endereço entram nesta conversa.
      conversationAliases.link(recipientJid, linkedConversation.id);

      console.log('[WhatsApp][send] Resolved recipient', {
        source: requested.endsWith('@lid') ? 'saved-lid' : digits.length > 0 ? 'phone-mapping' : 'saved-jid',
        destinationType: recipientJid.split('@')[1] || 'unknown',
        hasPhone: digits.length > 0
      });
      sendAttempted = true;
      // Id escolhido antes do envio (com Idempotency-Key): o eco do WhatsApp conclui a intenção pendente.
      const preparedId = typeof res.locals.outgoingMessageId === 'string' ? res.locals.outgoingMessageId : undefined;
      const sent = preparedId
        ? await whatsapp.socket()!.sendMessage(recipientJid, { text: text.trim() }, { messageId: preparedId })
        : await whatsapp.socket()!.sendMessage(recipientJid, { text: text.trim() });
      if (sent) cacheMessageForRetry(sent); // Disponibiliza a mensagem enviada para retries de outros dispositivos.
      if (!sent?.key?.id) {
        step.error('not_confirmed');
        return res.status(502).json({ error: 'O WhatsApp não confirmou o envio da mensagem.', code: SEND_UNCERTAIN });
      }
      step.ok({ messageId: sent.key.id });
      noteReply(linkedConversation.id);
      res.json({ ok: true, id: sent.key.id, jid: recipientJid, status: 'sent_to_whatsapp' });
    } catch (error) {
      if (!sendAttempted) res.locals.idempotencySafeToRetry = true;
      step?.error('send_failed');
      const message = publicErrorMessage(error, 'Não foi possível enviar a mensagem.');
      console.error('[WhatsApp][send] Falha ao resolver ou enviar destinatário:', error);
      res.status(502).json({ error: message, ...(sendAttempted ? { code: SEND_UNCERTAIN } : {}) });
    }
  });

  // R-2 (parecer v3 do PR #141): saída explícita para um envio de resultado incerto.
  // O atendente resolve as próprias chaves (conferência no navegador); o administrador resolve
  // qualquer uma pela ferramenta de administração. Toda decisão passa pela auditoria (falha
  // fechada: sem auditoria, nada muda). 'not_sent' remove os anexos preservados por esse envio,
  // desde que nenhuma mensagem os use; 'sent' e o eco nunca removem anexos.
  const SCOPES = new Set(['send', 'send-media']);
  const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
  async function resolveSendIntent(req: express.Request, res: express.Response, ledgerKey: string, decision: unknown) {
    if (!durableSendLedger) return res.status(404).json({ error: 'Livro de envios desativado.' });
    if (decision !== 'sent' && decision !== 'not_sent') return res.status(400).json({ error: 'Decisão inválida: use "sent" ou "not_sent".' });
    const actor = currentUser(req);
    const scope = ledgerKey.split('\u0000')[0] ?? '';
    const step = beginAudit(audit, res, actor, { action: 'messages.resolve_send', target: { type: 'session', id: 'send-intent' }, details: { decision, scope } });
    if (!step) return;
    try {
      const resolved = await durableSendLedger.resolve(ledgerKey, decision, actor.id);
      if (!resolved) { step.error('not_pending'); return res.status(404).json({ error: 'Não há envio pendente com esta chave.' }); }
      idempotency.entries.delete(ledgerKey);
      let mediaRemoved = 0;
      if (decision === 'not_sent') {
        for (const mediaId of resolved.mediaIds ?? []) {
          const stored = mediaFiles.get(mediaId);
          if (!stored) continue;
          const inUse = [...conversations.values()].some(conversation => conversation.messages.some(message => message.attachment?.id === mediaId));
          if (inUse) continue;
          mediaFiles.delete(mediaId);
          await fs.promises.rm(path.join(MEDIA_DIR, stored.storageName), { force: true }).catch(() => undefined);
          mediaRemoved += 1;
        }
        if (mediaRemoved) { try { persistMediaIndex(); } catch (error) { console.error('[CRM][media] Falha ao gravar índice após remover anexo não enviado:', error); } }
      }
      step.ok({ decision, scope, mediaRemoved });
      return res.json({ ok: true, decision, mediaRemoved });
    } catch (error) {
      step.error('resolve_failed');
      if (error instanceof LedgerUnavailableError) return res.status(503).json({ error: 'Livro de envios indisponível; nada foi alterado.' });
      console.error('[CRM][send-ledger] Falha ao resolver envio incerto:', error);
      return res.status(503).json({ error: 'Não foi possível gravar a decisão; nada foi alterado.' });
    }
  }

  router.post('/api/messages/send-intents/resolve', express.json(), async (req, res) => {
    const { scope, key, decision } = req.body || {};
    if (typeof scope !== 'string' || !SCOPES.has(scope) || typeof key !== 'string' || !KEY_PATTERN.test(key)) return res.status(400).json({ error: 'Envio inválido.' });
    // Só as próprias chaves: a chave do livro inclui o usuário.
    return resolveSendIntent(req, res, `${scope}\u0000${currentUser(req).id}\u0000${key}`, decision);
  });

  const isAdmin = (req: express.Request) => canUseAdminCapability(actorOf(currentUser(req)), 'whatsapp.manage');
  router.get('/api/admin/send-intents', (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: 'Somente o administrador.' });
    if (!durableSendLedger) return res.status(404).json({ error: 'Livro de envios desativado.' });
    const stats = durableSendLedger.stats();
    if (!stats.available) return res.status(503).json({ stats, pending: [] });
    return res.json({ stats, pending: durableSendLedger.listPending() });
  });
  router.post('/api/admin/send-intents/:id/resolve', express.json(), async (req, res) => {
    if (!isAdmin(req)) return res.status(403).json({ error: 'Somente o administrador.' });
    let ledgerKey = '';
    try { ledgerKey = decodeLedgerId(String(req.params.id)); } catch { ledgerKey = ''; }
    if (!ledgerKey || !SCOPES.has(ledgerKey.split('\u0000')[0] ?? '')) return res.status(400).json({ error: 'Envio inválido.' });
    return resolveSendIntent(req, res, ledgerKey, req.body?.decision);
  });

  return router;
}
