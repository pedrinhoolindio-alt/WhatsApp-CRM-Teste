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
  /** F1.8 (ADR-002, seção 8): sobe a cada mudança de status ou responsável. */
  statusVersion?: number;
  statusChangedAt?: string | null;
  /** Observações internas: incluídas somente em conversas com acesso completo. */
  observations?: string;
  /** Seção 8A: alertas de tempo ativos (indicador → atenção/estourado), só na resposta da API. */
  sla?: Record<string, string>;
};

export type ConversationStatus = 'queue' | 'in_progress' | 'waiting' | 'closed';

export type ServiceTimelineEvent = {
  type: 'queue_entered' | 'claimed' | 'assigned' | 'waiting_started' | 'resumed' | 'closed';
  /** Instante UTC em que o servidor confirmou a transição. */
  at: string;
  /** Identificador interno do ator; null para entrada automática na fila. */
  actorId: string | null;
  /** Atendente responsável após a transição; null enquanto está na fila. */
  assignedTo: string | null;
};

export type AssignmentRecord = {
  assignedTo: string | null; assignedName: string | null; assignedAt: string | null; status: ConversationStatus;
  /** Histórico operacional mínimo, persistido localmente para calcular tempos após reinício. */
  serviceEvents?: ServiceTimelineEvent[];
  /**
   * ADR-002, seção 8A (alertas): marcos de mensagem, só instantes UTC (nunca texto).
   * firstReplyAt = primeira resposta de um usuário do CRM no ciclo atual (depois da última
   * entrada na fila); lastCustomerMessageAt/lastReplyAt = última mensagem do cliente e última
   * resposta do CRM.
   */
  firstReplyAt?: string;
  lastCustomerMessageAt?: string;
  lastReplyAt?: string;
  /** F1.8 (ADR-002, seção 8): versão do status (sobe a cada mudança) e quando mudou. Registros antigos não têm (= 0). */
  statusVersion?: number;
  statusChangedAt?: string | null;
  /** Observações internas do atendimento, sem conteúdo de mensagens do WhatsApp. */
  observations?: string;
};

export type StoredContact = {
  id: string;
  jid: string;
  phone: string;
  whatsappName: string;
  crmName: string;
  updatedAt: string;
};
