// Tipos das conversas, mensagens e anexos que o servidor mantém em memória.
// Extraídos do server.ts na F1.4, sem mudança.

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export type PublicMediaAttachment = {
  id: string;
  kind: MediaKind;
  originalName: string;
  mimetype: string;
  size: number;
  url: string;
  createdAt: string;
};

export type StoredMediaAttachment = PublicMediaAttachment & {
  storageName: string;
  /** F1.6: SHA-256 (hex) do arquivo. Ausente só em anexos gravados antes da F1.6. */
  sha256?: string;
};

export type StoredMessage = {
  id: string;
  fromMe: boolean;
  text: string;
  time: string;
  /** F1.6: momento real da mensagem (ISO 8601), usado para ordenar e para o espelho. */
  at?: string;
  attachment?: PublicMediaAttachment;
  attachmentError?: string;
  /** F1.7: último status de entrega conhecido (só avança; ver src/whatsapp/contact-sync.ts). */
  deliveryStatus?: DeliveryStatusName;
  deliveryErrorCode?: string;
};

export type DeliveryStatusName = 'failed' | 'pending' | 'sent' | 'delivered' | 'read' | 'played';

export type StoredConversation = {
  id: string;
  name: string;
  phone: string;
  lastMessage: string;
  time: string;
  unread: number;
  messages: StoredMessage[];
  assignedTo?: string | null;
  assignedName?: string | null;
  assignedAt?: string | null;
  status?: 'queue' | 'in_progress' | 'waiting' | 'closed';
};

export type ConversationStatus = 'queue' | 'in_progress' | 'waiting' | 'closed';

export type AssignmentRecord = { assignedTo: string | null; assignedName: string | null; assignedAt: string | null; status: ConversationStatus };

export type StoredContact = {
  id: string;
  jid: string;
  phone: string;
  whatsappName: string;
  crmName: string;
  updatedAt: string;
};
