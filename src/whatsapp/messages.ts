// Funções puras sobre mensagens e anexos do WhatsApp (sem estado e sem rede).
// Extraídas do server.ts na F1.4, sem mudança de comportamento.
import path from 'node:path';
import type { MediaKind, PublicMediaAttachment, StoredMediaAttachment } from '../crm/types.js';

export function phoneFromJid(jid: string) {
  return (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@hosted'))
    ? jid.split('@')[0].split(':')[0]
    : '';
}

export function validRecipientJid(jid: string) {
  // Inclui PN, LID e domínios hosted da linha atual do WhatsApp.
  return /^\d{5,20}(?::\d{1,3})?@(s\.whatsapp\.net|hosted|lid|hosted\.lid)$/.test(jid);
}

/**
 * F1.6: converte o messageTimestamp do Baileys (segundos Unix, como número ou Long do
 * protobuf; aceita também texto só com dígitos e bigint) em milissegundos. Zero é um valor
 * válido (1970-01-01). Devolve null só quando o valor falta ou é inválido (negativo,
 * fracionário, fora do intervalo de Date).
 */
export function messageTimestampMs(value: unknown): number | null {
  let seconds: number;
  if (typeof value === 'number') seconds = value;
  else if (typeof value === 'bigint') seconds = Number(value);
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) seconds = Number(value.trim());
  else if (value && typeof value === 'object' && typeof (value as any).toNumber === 'function') {
    if ((value as any).high < 0 && !(value as any).unsigned) return null;
    seconds = (value as any).toNumber();
  } else return null;
  if (!Number.isSafeInteger(seconds) || seconds < 0) return null;
  const ms = seconds * 1000;
  return ms <= 8.64e15 ? ms : null;
}

export function formatTime(timestamp?: number) {
  return new Date(timestamp ?? Date.now()).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function unwrapMessage(message: any): any {
  let content = message?.message;
  for (let i = 0; i < 5 && content; i++) {
    const wrapped = content.ephemeralMessage?.message || content.viewOnceMessage?.message || content.viewOnceMessageV2?.message || content.viewOnceMessageV2Extension?.message || content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }
  return content || {};
}

export function extractText(message: any): string {
  const content = unwrapMessage(message);
  const text = content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || content.videoMessage?.caption || content.documentMessage?.caption || content.buttonsResponseMessage?.selectedDisplayText || content.listResponseMessage?.title || content.listResponseMessage?.singleSelectReply?.selectedRowId || content.templateButtonReplyMessage?.selectedDisplayText || content.interactiveResponseMessage?.body?.text;
  if (typeof text === 'string' && text.trim()) return text.trim();
  if (content.imageMessage) return '[Imagem recebida]';
  if (content.videoMessage || content.ptvMessage) return '[Vídeo recebido]';
  if (content.audioMessage) return '[Áudio recebido]';
  if (content.stickerMessage) return '[Figurinha recebida]';
  if (content.documentMessage) return '[Documento recebido]';
  if (content.locationMessage || content.liveLocationMessage) return '[Localização recebida]';
  if (content.contactMessage || content.contactsArrayMessage) return '[Contato recebido]';
  if (content.pollCreationMessage || content.pollCreationMessageV2 || content.pollCreationMessageV3) return '[Enquete recebida]';
  return '[Mensagem não textual]';
}

export function sanitizeIncomingFilename(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' && value.trim() ? value : fallback;
  const leaf = raw.replace(/\\/g, '/').split('/').pop() || fallback;
  const cleaned = leaf
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  const truncated = Array.from(cleaned).slice(0, 120).join('');
  return truncated || fallback;
}

export function normalizeIncomingMimeType(value: unknown, kind: MediaKind): string {
  const mime = typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : '';
  const allowed: Record<Exclude<MediaKind, 'document'>, string[]> = {
    image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif', 'image/avif'],
    video: ['video/mp4', 'video/3gpp', 'video/quicktime', 'video/webm'],
    audio: ['audio/ogg', 'audio/opus', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr', 'audio/wav', 'audio/3gpp', 'audio/webm'],
    sticker: ['image/webp']
  };

  if (kind === 'document') return mime === 'application/pdf' ? 'application/pdf' : 'application/octet-stream';
  return allowed[kind].includes(mime) ? mime : 'application/octet-stream';
}

export function extensionForIncomingMedia(kind: MediaKind, mimetype: string, originalName: string): string {
  const mimeExtensions: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/heic': '.heic',
    'image/heif': '.heif',
    'image/avif': '.avif',
    'video/mp4': '.mp4',
    'video/3gpp': '.3gp',
    'video/quicktime': '.mov',
    'video/webm': '.webm',
    'audio/ogg': '.ogg',
    'audio/opus': '.opus',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'audio/aac': '.aac',
    'audio/amr': '.amr',
    'audio/wav': '.wav',
    'audio/3gpp': '.3gp',
    'audio/webm': '.webm',
    'application/pdf': '.pdf'
  };

  if (kind === 'document') {
    if (mimetype === 'application/pdf') return '.pdf';
    const extension = path.extname(originalName).toLowerCase();
    return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : mimeExtensions[mimetype] || '.bin';
  }
  return mimeExtensions[mimetype] || '.bin';
}

export function getIncomingMediaDescriptor(message: any): { kind: MediaKind; originalName: string; mimetype: string; extension: string; fileLength?: number } | null {
  const content = unwrapMessage(message);
  const candidates: Array<{ key: string; kind: MediaKind }> = [
    { key: 'imageMessage', kind: 'image' },
    { key: 'videoMessage', kind: 'video' },
    { key: 'ptvMessage', kind: 'video' },
    { key: 'audioMessage', kind: 'audio' },
    { key: 'documentMessage', kind: 'document' },
    { key: 'stickerMessage', kind: 'sticker' }
  ];

  const candidate = candidates.find(item => content?.[item.key] && typeof content[item.key] === 'object');
  if (!candidate) return null;

  const media = content[candidate.key];
  const fallbackNames: Record<MediaKind, string> = {
    image: 'imagem.jpg',
    video: 'video.mp4',
    audio: 'audio.ogg',
    document: 'documento.bin',
    sticker: 'figurinha.webp'
  };
  const mimetype = normalizeIncomingMimeType(media.mimetype, candidate.kind);
  const fallbackName = mimetype === 'application/octet-stream'
    ? fallbackNames[candidate.kind].replace(/\.[a-z0-9]+$/i, '.bin')
    : fallbackNames[candidate.kind];
  const originalName = sanitizeIncomingFilename(media.fileName, fallbackName);
  const declaredFileLength = media.fileLength == null
    ? Number.NaN
    : typeof media.fileLength?.toNumber === 'function' ? media.fileLength.toNumber() : Number(media.fileLength);

  return {
    kind: candidate.kind,
    originalName,
    mimetype,
    extension: extensionForIncomingMedia(candidate.kind, mimetype, originalName),
    ...(Number.isFinite(declaredFileLength) && declaredFileLength >= 0 ? { fileLength: declaredFileLength } : {})
  };
}

export function toPublicMediaAttachment(media: StoredMediaAttachment): PublicMediaAttachment {
  const { storageName: _storageName, sha256: _sha256, ...publicMedia } = media;
  return publicMedia;
}

export function isViewOnceMessage(message: any): boolean {
  let content = message?.message;

  for (let depth = 0; depth < 5 && content; depth++) {
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) {
      return true;
    }

    const wrapped = content.ephemeralMessage?.message || content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }

  return false;
}

export function isEphemeralMessage(message: any): boolean {
  let content = message?.message;

  for (let depth = 0; depth < 5 && content; depth++) {
    if (content.ephemeralMessage) return true;

    const wrapped =
      content.viewOnceMessage?.message ||
      content.viewOnceMessageV2?.message ||
      content.viewOnceMessageV2Extension?.message ||
      content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }

  return false;
}

/** Parte do usuário de um JID ("5585...:12@s.whatsapp.net" → "5585..."), com o domínio. */
function jidUser(jid: string | undefined): { user: string; lid: boolean } | null {
  if (typeof jid !== 'string' || !jid.includes('@')) return null;
  const [left, domain] = jid.split('@');
  const user = left.split(':')[0];
  if (!user) return null;
  return { user, lid: domain === 'lid' || domain === 'hosted.lid' };
}

/**
 * Conversa do número conectado com ele mesmo ("Mensagem para mim"). Não vira atendimento.
 * Compara número com número e LID com LID (são espaços de identificadores diferentes).
 */
export function isOwnChat(jids: Array<string | undefined>, me: { id?: string; lid?: string } | undefined | null): boolean {
  if (!me) return false;
  const ownPhone = jidUser(me.id); const ownLid = jidUser(me.lid);
  return jids.some(jid => {
    const target = jidUser(jid);
    if (!target) return false;
    if (target.lid) return Boolean(ownLid && ownLid.user === target.user);
    return Boolean(ownPhone && !ownPhone.lid && ownPhone.user === target.user);
  });
}

export type MessageReaction = { fromMe: boolean; emoji: string };

/** Reação do WhatsApp (reactionMessage), já desembrulhada. null quando a mensagem não é reação. */
export function getReaction(message: any): { targetId: string; emoji: string } | null {
  const reaction = unwrapMessage(message).reactionMessage;
  if (!reaction) return null;
  const targetId = typeof reaction.key?.id === 'string' ? reaction.key.id : '';
  return { targetId, emoji: typeof reaction.text === 'string' ? reaction.text : '' };
}

/** Uma reação por lado (cliente ou equipe), como no WhatsApp; emoji vazio remove a reação. */
export function applyReaction(current: MessageReaction[] | undefined, fromMe: boolean, emoji: string): MessageReaction[] {
  const others = (current || []).filter(reaction => reaction.fromMe !== fromMe);
  return emoji ? [...others, { fromMe, emoji: Array.from(emoji).slice(0, 8).join('') }] : others;
}
