// Recebimento de mensagens e anexos do WhatsApp. Extraído do server.ts na F1.4 sem mudar
// comportamento; o estado do CRM e o download do Baileys chegam por injeção.
import { companyOfId, jidOf, scopedId } from '../crm/company-scope.js';
import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PublicMediaAttachment, StoredConversation, StoredContact, StoredMediaAttachment } from '../crm/types.js';
import { trackPartialFile, MEDIA_DIR_MODE, MEDIA_FILE_MODE } from '../crm/media-integrity.js';
import type { OutgoingMediaRegistry } from '../crm/outgoing-media.js';
import { takeEarlyStatus } from './early-status.js';
import { createConversationAliases, resolveConversationId, type ConversationAliases } from './conversation-identity.js';
import { phoneFromJid, formatTime, messageTimestampMs, extractText, getIncomingMediaDescriptor, toPublicMediaAttachment, isViewOnceMessage, isEphemeralMessage, isOwnChat, getReaction, applyReaction } from './messages.js';

export type IncomingDeps = {
  mediaDir: string;
  maxIncomingMediaBytes: number;
  mediaFiles: Map<string, StoredMediaAttachment>;
  persistMediaIndex: () => void;
  conversations: Map<string, StoredConversation>;
  processingIncomingMessageIds: Set<string>;
  upsertContact: (input: { jid: string; phone?: string; whatsappName?: string; companyId?: string }) => StoredContact;
  emitConversationEvent: (event: string, payload: any, chatId: string) => void;
  /** downloadMediaMessage do Baileys. */
  downloadMediaMessage: (message: any, type: 'stream', options: object, ctx: any) => Promise<any>;
  baileysLogger: any;
  /** F1.7: anexos enviados pelo CRM, para o eco da própria mensagem não baixar de novo. */
  outgoingMedia?: OutgoingMediaRegistry;
  /** F1.7: outros endereços (PN/LID) de cada conversa (src/whatsapp/conversation-identity.ts). */
  conversationAliases?: ConversationAliases;
  /** Persiste a primeira entrada de uma conversa nova na fila. */
  recordQueueEntry?: (conversationId: string, at: string, contactName?: string, existingConversation?: boolean) => void;
  /** Registra o instante da mensagem recebida do cliente, sem armazenar seu conteúdo no marco. */
  recordCustomerMessage?: (conversationId: string, at: string) => void;
  /** Encaminha somente texto novo recebido do cliente para o Copiloto, se habilitado. */
  onCustomerText?: (conversationId: string, text: string) => void;
};

export function createIncomingHandlers({ mediaDir: MEDIA_DIR, maxIncomingMediaBytes: MAX_INCOMING_MEDIA_BYTES, mediaFiles, persistMediaIndex, conversations, processingIncomingMessageIds, upsertContact, emitConversationEvent, downloadMediaMessage, baileysLogger, outgoingMedia, conversationAliases = createConversationAliases(), recordQueueEntry, recordCustomerMessage, onCustomerText }: IncomingDeps) {
  async function downloadIncomingAttachment(message: any, currentSocket: any): Promise<PublicMediaAttachment | undefined> {
    const descriptor = getIncomingMediaDescriptor(message);
    if (!descriptor) return undefined;
    if (typeof descriptor.fileLength === 'number' && descriptor.fileLength > MAX_INCOMING_MEDIA_BYTES) {
      throw new Error(`Anexo excede o limite de ${Math.round(MAX_INCOMING_MEDIA_BYTES / 1024 / 1024)} MB.`);
    }

    const id = randomUUID();
    const storageName = id + descriptor.extension;
    const tempPath = path.join(MEDIA_DIR, id + '.part');
    const finalPath = path.join(MEDIA_DIR, storageName);

    fs.mkdirSync(MEDIA_DIR, { recursive: true, mode: MEDIA_DIR_MODE });
    // F1.6: a auditoria de anexos não apaga este .part enquanto o download estiver ativo.
    const releasePartial = trackPartialFile(path.basename(tempPath));
    try {
      return await saveIncomingAttachment(descriptor);
    } finally {
      releasePartial();
    }

    async function saveIncomingAttachment(descriptor: NonNullable<ReturnType<typeof getIncomingMediaDescriptor>>): Promise<PublicMediaAttachment> {
      const mediaStream = await downloadMediaMessage(
        message,
        'stream',
        {},
        {
          logger: baileysLogger,
          reuploadRequest: async (mediaMessage: any) => currentSocket.updateMediaMessage(mediaMessage)
        }
      );

      const output = fs.createWriteStream(tempPath, { flags: 'wx', mode: MEDIA_FILE_MODE });
      let totalBytes = 0;
      const hash = createHash('sha256');

      try {
        const limiter = new Transform({
          transform(rawChunk, _encoding, callback) {
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            totalBytes += chunk.length;
            if (totalBytes > MAX_INCOMING_MEDIA_BYTES) {
              callback(new Error(`Anexo excede o limite de ${Math.round(MAX_INCOMING_MEDIA_BYTES / 1024 / 1024)} MB.`));
              return;
            }
            hash.update(chunk);
            callback(null, chunk);
          }
        });
        // pipeline propaga falhas de leitura e escrita, aplica backpressure e encerra
        // todos os streams envolvidos sem deixar o download preso em "drain".
        await pipeline(mediaStream, limiter, output);
        await fs.promises.rename(tempPath, finalPath);

        const stored: StoredMediaAttachment = {
          id,
          kind: descriptor.kind,
          originalName: descriptor.originalName,
          mimetype: descriptor.mimetype,
          size: totalBytes,
          url: `/api/media/${id}`,
          createdAt: new Date().toISOString(),
          storageName,
          sha256: hash.digest('hex')
        };

        mediaFiles.set(id, stored);
        try {
          persistMediaIndex();
        } catch (error) {
          mediaFiles.delete(id);
          await fs.promises.rm(finalPath, { force: true });
          throw error;
        }

        console.log('[CRM][media] Anexo recebido e salvo:', {
          id,
          kind: stored.kind,
          mimetype: stored.mimetype,
          size: stored.size
        });

        return toPublicMediaAttachment(stored);
      } catch (error) {
        mediaStream.destroy();
        output.destroy();
        await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
        await fs.promises.rm(finalPath, { force: true }).catch(() => undefined);
        throw error;
      }
    }
  }

  /** lineId: número do CRM que recebeu o evento (vários números); a conversa passa a responder por ele. */
  async function processIncomingMessage(item: any, type: string, currentSocket: any, lineId?: string, companyId?: string): Promise<void> {
    // F1.6: null só quando o horário falta ou é inválido; 0 é um horário válido.
    const timestampMs = messageTimestampMs(item?.messageTimestamp);
    const arrivedAt = Date.now();
    const messageTimestamp = timestampMs ?? arrivedAt;

    const jid = item?.key?.remoteJid;
    if (typeof jid === 'string' && !item?.message && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))) {
      // Mensagem que o WhatsApp entregou sem conteúdo (ex.: não descriptografada num número
      // recém-conectado). Não entra no CRM; o registro ajuda a explicar "o cliente escreveu e
      // não apareceu". Sem telefone nem texto no log.
      console.warn('[WhatsApp][incoming] Mensagem sem conteúdo ignorada', { jidDomain: String(jid).split('@')[1] || 'unknown', stubType: item?.messageStubType ?? null, fromMe: Boolean(item?.key?.fromMe) });
    }
    if (!item?.message || !jid) return;
    if (jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast') || jid.endsWith('@g.us')) return;

    const messageId = typeof item.key.id === 'string' && item.key.id ? item.key.id : randomUUID();
    const processingKey = `${scopedId(jid, companyId)}:${messageId}`;
    if (processingIncomingMessageIds.has(processingKey)) return;
    processingIncomingMessageIds.add(processingKey);

    try {
      const viewOnce = isViewOnceMessage(item);
      const ephemeral = isEphemeralMessage(item);
      const detectedMedia = viewOnce ? null : getIncomingMediaDescriptor(item);
      const mediaDescriptor = ephemeral ? null : detectedMedia;
      // F1.7: o mesmo contato pode chegar pelo número ou pelo LID; a mensagem vai para a
      // conversa já existente desse contato (src/whatsapp/conversation-identity.ts).
      const alternateJid = typeof item.key?.remoteJidAlt === 'string' ? item.key.remoteJidAlt : undefined;
      const phone = phoneFromJid(jid) || (alternateJid ? phoneFromJid(alternateJid) : '');
      // Multiempresa (src/crm/company-scope.ts): a conversa é da empresa do número que recebeu.
      // O mesmo cliente falando com duas empresas vira duas conversas separadas.
      const scopedJid = scopedId(jid, companyId);
      const scopedAlt = alternateJid ? scopedId(alternateJid, companyId) : undefined;
      const chatId = resolveConversationId({ jid: scopedJid, alternateJid: scopedAlt, phone, companyId: companyOfId(scopedJid) }, conversations, conversationAliases);
      if (chatId !== scopedJid) conversationAliases.link(scopedJid, chatId);
      if (scopedAlt && scopedAlt !== chatId) conversationAliases.link(scopedAlt, chatId);
      // Conversa do próprio número ("Mensagem para mim"): nunca vira atendimento.
      if (isOwnChat([jid, alternateJid, jidOf(chatId)], currentSocket?.user)) return;
      const existingConversation = conversations.get(chatId);
      // Reação (👍 etc.): vai para cima da mensagem reagida, como no WhatsApp. Não é mensagem
      // nova: não conta como não lida, não abre fila e não mexe nos relógios de SLA.
      const reaction = getReaction(item);
      if (reaction) {
        const target = reaction.targetId ? existingConversation?.messages.find(saved => saved.id === reaction.targetId) : undefined;
        if (!target) return;
        const reactions = applyReaction(target.reactions, Boolean(item.key.fromMe), reaction.emoji);
        if (reactions.length) target.reactions = reactions; else delete target.reactions;
        emitConversationEvent('whatsapp:message-updated', { chatId, id: target.id, reactions }, chatId);
        return;
      }
      // 'append' traz mensagens sincronizadas (inclusive as enviadas pelo celular ou durante uma
      // reconexão). Histórico antigo de contatos novos continua fora; numa conversa que já está
      // no CRM, aceita o que for das últimas 24 horas, para não perder mensagens enviadas.
      if (type === 'append') {
        const age = timestampMs === null ? Infinity : arrivedAt - timestampMs;
        if (age > (existingConversation ? 24 * 60 * 60 * 1000 : 2 * 60 * 1000)) {
          if (existingConversation) console.log('[WhatsApp][append] Mensagem antiga ignorada', { fromMe: Boolean(item.key?.fromMe) });
          return;
        }
      }
      const existingMessage = existingConversation?.messages.find(saved => saved.id === messageId);

      // Eventos notify/append podem repetir uma mensagem já processada. Não baixe novamente
      // um arquivo que já foi salvo; permita nova tentativa apenas quando a mídia não foi salva.
      if (existingMessage && (existingMessage.attachment || viewOnce || !mediaDescriptor)) return;

      console.log('[WhatsApp][incoming-chat]', {
        jidDomain: jid.split('@')[1] || 'unknown',
        hasPhoneJid: Boolean(phoneFromJid(jid)),
        hasAlternatePhone: Boolean(phone),
        hasPushName: Boolean(item.pushName?.trim()),
        fromMe: Boolean(item.key.fromMe)
      });

      const contact = upsertContact({ jid, phone, whatsappName: '', companyId });
      const displayName = contact.whatsappName || contact.crmName || phone || 'Contato do WhatsApp';
      const text = viewOnce
        ? '[Mídia de visualização única — não armazenada]'
        : ephemeral && detectedMedia
          ? '[Mídia temporária — não armazenada]'
          : extractText(item);
      const time = formatTime(messageTimestamp);

      const conversation: StoredConversation = existingConversation || {
        id: chatId,
        name: displayName || phone || 'Contato do WhatsApp',
        phone,
        lastMessage: text,
        time,
        unread: 0,
        messages: []
      };

      let message = conversation.messages.find(saved => saved.id === messageId);

      if (!message) {
        message = {
          id: messageId,
          fromMe: Boolean(item.key.fromMe),
          text,
          time,
          // F1.6: horário do WhatsApp (ou da chegada, se ausente), para ordem e restauração.
          at: new Date(messageTimestamp).toISOString()
        };

        const mediaLabel = mediaDescriptor
          ? mediaDescriptor.kind === 'image' ? 'Imagem'
            : mediaDescriptor.kind === 'video' ? 'Vídeo'
              : mediaDescriptor.kind === 'audio' ? 'Áudio'
                : mediaDescriptor.kind === 'sticker' ? 'Figurinha' : 'Documento'
          : '';

        conversation.name = contact.whatsappName || displayName || conversation.name;
        conversation.phone = phone || conversation.phone;
        conversation.lastMessage = mediaDescriptor ? '[' + mediaLabel + ']' : text;
        conversation.time = time;
        if (!message.fromMe) conversation.unread += 1;
        if (lineId) {
          message.lineId = lineId;
          conversation.lineId = lineId;
        }
        conversation.messages.push(message);
        // Com vários números, a conversa já fica no mapa com o número antes das boas-vindas,
        // para a mensagem automática sair pelo mesmo número em que o cliente escreveu.
        if (lineId) conversations.set(chatId, conversation);
        // A primeira mensagem recebida inicia o relógio de espera. Mensagens seguintes não
        // reiniciam o TME; usamos o horário real do WhatsApp já normalizado.
        // Conversa nova entra na fila; conversa existente só volta para a fila se o atendimento
        // estiver encerrado (o servidor decide). Assim o cliente que retorna, quantas vezes for,
        // abre um novo atendimento receptivo.
        if (!message.fromMe) {
          recordQueueEntry?.(chatId, new Date(messageTimestamp).toISOString(), contact.crmName || contact.whatsappName || (typeof item.pushName === 'string' ? item.pushName.trim() : ''), Boolean(existingConversation));
        }
        if (!message.fromMe) recordCustomerMessage?.(chatId, new Date(messageTimestamp).toISOString());
        conversations.set(chatId, conversation);

        // Registra a mensagem imediatamente para preservar a ordem da conversa,
        // mesmo quando o download do anexo demorar.
        if (!message.fromMe && !mediaDescriptor && !viewOnce && !ephemeral && text.trim()) {
          onCustomerText?.(chatId, text.trim().slice(0, 4000));
        }

        emitConversationEvent('whatsapp:message', {
          chatId,
          phone: conversation.phone,
          name: conversation.name,
          contact,
          ...message
        }, chatId);
        const early = takeEarlyStatus(messageId);
        if (early) {
          message.deliveryStatus = early.statusName as any;
          if (early.errorCode) message.deliveryErrorCode = early.errorCode;
          emitConversationEvent('whatsapp:message-status', { id: messageId, statusName: early.statusName, errorCode: early.errorCode }, chatId);
        }
      } else {
        // Mensagem previamente recebida sem anexo: pode ser reprocessada para recuperar a mídia.
        conversations.set(chatId, conversation);
      }

      if (!mediaDescriptor) return;

      // F1.7: eco de um arquivo que o próprio CRM enviou. O arquivo já está salvo e no índice;
      // liga a mensagem a ele em vez de baixar uma segunda cópia.
      const sentMedia = item.key.fromMe ? outgoingMedia?.take(messageId) : undefined;
      if (sentMedia && mediaFiles.get(sentMedia.id) === sentMedia) {
        const savedMessage = conversation.messages.find(saved => saved.id === messageId);
        if (!savedMessage) return;
        const attachment = toPublicMediaAttachment(sentMedia);
        savedMessage.attachment = attachment;
        delete savedMessage.attachmentError;
        emitConversationEvent('whatsapp:message-updated', { chatId, id: messageId, attachment }, chatId);
        return;
      }

      try {
        const attachment = await downloadIncomingAttachment(item, currentSocket);
        if (!attachment) return;

        const savedMessage = conversation.messages.find(saved => saved.id === messageId);
        if (!savedMessage) return;

        savedMessage.attachment = attachment;
        delete savedMessage.attachmentError;

        emitConversationEvent('whatsapp:message-updated', {
          chatId,
          id: messageId,
          attachment
        }, chatId);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error('[CRM][media] Falha ao baixar anexo da mensagem:', { messageId, detail });

        const savedMessage = conversation.messages.find(saved => saved.id === messageId);
        if (!savedMessage) return;

        savedMessage.attachmentError = 'Não foi possível baixar este anexo. Peça ao contato para reenviar.';
        emitConversationEvent('whatsapp:message-updated', {
          chatId,
          id: messageId,
          attachmentError: savedMessage.attachmentError
        }, chatId);
      }
    } finally {
      processingIncomingMessageIds.delete(processingKey);
    }
  }

  return { downloadIncomingAttachment, processIncomingMessage };
}
