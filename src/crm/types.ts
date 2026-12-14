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
  /** Reações do WhatsApp sobre esta mensagem: uma do cliente e uma da equipe, no máximo. */
  reactions?: Array<{ fromMe: boolean; emoji: string }>;
  /** Número do CRM (src/whatsapp/lines.ts) por onde a mensagem entrou ou saiu. */
  lineId?: string;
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
  /** Número do CRM em que o cliente falou por último; as respostas saem por ele. */
  lineId?: string;
  assignedTo?: string | null;
  assignedName?: string | null;
  assignedAt?: string | null;
  status?: 'queue' | 'in_progress' | 'waiting' | 'closed';
  /** F1.8 (ADR-002, seção 8): sobe a cada mudança de status ou responsável. */
  statusVersion?: number;
  statusChangedAt?: string | null;
  /** Observações internas: incluídas somente em conversas com acesso completo. */
  observations?: string;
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
  /** F1.8 (ADR-002, seção 8): versão do status (sobe a cada mudança) e quando mudou. Registros antigos não têm (= 0). */
  statusVersion?: number;
  statusChangedAt?: string | null;
  /** Observações internas do atendimento, sem conteúdo de mensagens do WhatsApp. */
  observations?: string;
  /** Marcos SLA: somente instantes UTC; nunca conteúdo de mensagens. */
  firstReplyAt?: string;
  lastCustomerMessageAt?: string;
  lastReplyAt?: string;
  /** Encerramento: motivo (lista fixa) e observação, para os relatórios. */
  closeReason?: string;
  closeNote?: string;
  /** Calor do negócio pela última análise do Copiloto e a etapa em que a conversa estava. */
  heat?: 'quente' | 'morna' | 'fria';
  heatReason?: string;
  stagePoint?: string;
  heatAt?: string;
};

export type StoredContact = {
  id: string;
  jid: string;
  phone: string;
  whatsappName: string;
  crmName: string;
  updatedAt: string;
};
