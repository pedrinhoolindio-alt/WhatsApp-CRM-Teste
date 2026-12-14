declare const __CRM_VERCEL_PREVIEW__: boolean;

import { useEffect, useMemo, useRef, useState } from 'react';
import { createSendKeys, fileSendSignature, textSendSignature } from './crm/send-keys';
import { io, Socket } from 'socket.io-client';
import { loginCodeField, loginRequestBody, type CodeMode } from './ui/login-form';
import { KANBAN_STAGES, canMoveCard, moveRequestBody, stageChoices, stageOf, type KanbanStage } from './ui/kanban';
import { KanbanMigration } from './ui/KanbanMigration';
import { CopilotPanel } from './ui/CopilotPanel';
import { DealsPipeline } from './ui/DealsPipeline';
import { HeatmapReport } from './ui/HeatmapReport';
import { SettingsPage } from './ui/SettingsPage';
import { ContactAvatar } from './ui/ContactAvatar';
import { splitAgentSignature } from './crm/agent-signature';
import { ChatClocks, CustomerWaitHint, ListClock, SlaBoard, useSlaClocks } from './ui/SlaClocks';
import { CommercialDashboard } from './ui/CommercialDashboard';
import { Gestao360 } from './ui/Gestao360';
import { ClientDetail } from './ui/ClientDetail';
import { ConversationSale } from './ui/ConversationSale';
import { boardStages } from './ui/kanban';
import { ActivitiesPanel } from './ui/ActivitiesPanel';
import { LoginShowcase, PulseLogo } from './ui/LoginShowcase';
import { can as canDo, canEditContacts, isGeneralAdmin, moduleAllowed, statusChoices, type UiModule } from './ui/permissions';
import {
  MessageCircle, Search, Send, Paperclip, MoreVertical, Phone, Video,
  Check, CheckCheck, Wifi, WifiOff, Smartphone, RefreshCw, LogOut, Plus,
  PanelLeftClose, PanelLeftOpen, UserRound, QrCode, AlertCircle, FileText, Download, Columns3, LayoutDashboard, ListTodo, ChartNoAxesCombined, BriefcaseBusiness, Settings, Users, ChevronRight, Bell, CalendarDays, Zap, Mail, Lock, Eye, EyeOff, ArrowRight, ShieldCheck, History
} from 'lucide-react';

type MessageDeliveryStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'played' | 'failed' | 'unknown';
const DELIVERY_RANK: Record<MessageDeliveryStatus, number> = { unknown: 0, pending: 1, sent: 2, delivered: 3, read: 4, played: 5, failed: 0 };
type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';
type MessageAttachment = {
  id: string;
  kind: MediaKind;
  originalName: string;
  mimetype: string;
  size: number;
  url: string;
  createdAt: string;
};
type Message = {
  id: string;
  fromMe: boolean;
  text: string;
  time: string;
  at?: string;
  deliveryStatus?: MessageDeliveryStatus;
  deliveryErrorCode?: string;
  attachment?: MessageAttachment;
  attachmentError?: string;
  reactions?: { fromMe: boolean; emoji: string }[];
};

function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Tamanho desconhecido';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function canPreviewAttachment(attachment: MessageAttachment): boolean {
  const previewableMimeTypes: Record<MediaKind, string[]> = {
    image: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'],
    video: ['video/mp4', 'video/3gpp', 'video/webm'],
    audio: ['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav', 'audio/webm'],
    document: [],
    sticker: ['image/webp']
  };

  return previewableMimeTypes[attachment.kind].includes(attachment.mimetype);
}
type Contact = {
  id: string;
  jid: string;
  phone: string;
  whatsappName?: string;
  crmName?: string;
  name?: string;
  updatedAt?: string;
};

type Conversation = {
  id: string; name: string; phone: string; whatsappName?: string; lastMessage: string;
  time: string; unread: number; online?: boolean; messages: Message[];
  assignedTo?: string | null; assignedName?: string | null; assignedAt?: string | null;
  status?: 'queue' | 'in_progress' | 'waiting' | 'closed';
  heat?: 'quente' | 'morna' | 'fria' | null; heatReason?: string; stagePoint?: string;
  /** F1.8 (ADR-002, seção 8): versão do status no servidor (o Kanban manda a que viu). */
  statusVersion?: number;
  observations?: string;
  /** F1.8 (PR 4): prévia da fila (sem mensagens nem telefone); o id é opaco (q_...). */
  preview?: boolean;
  channel?: string;
  campaign?: string;
};

type SlaAlert = { conversationId: string; indicator: 'tme' | 'tpr' | 'tma' | 'noReply'; level: 'attention' | 'breach'; elapsedSeconds: number; thresholdSeconds: number };
const SLA_NAMES: Record<SlaAlert['indicator'], string> = { tme: 'TME', tpr: 'TPR', tma: 'TMA', noReply: 'Cliente sem resposta' };
function slaAlertTitle(items: SlaAlert[]) {
  return items.map(item => `${SLA_NAMES[item.indicator]}: ${item.level === 'breach' ? 'estourado' : 'atenção'}`).join(' · ');
}
// Mesma lista do servidor (src/crm/routes/conversations.ts, CLOSE_REASONS).
const CLOSE_REASONS = [
  { id: 'matriculado', label: 'Matriculado / venda realizada' },
  { id: 'vai_retornar', label: 'Vai pensar / retorna depois' },
  { id: 'sem_interesse', label: 'Sem interesse' },
  { id: 'sem_resposta', label: 'Sem resposta do cliente' },
  { id: 'preco', label: 'Preço / condição de pagamento' },
  { id: 'horario', label: 'Horário ou local não atende' },
  { id: 'concorrente', label: 'Escolheu outra instituição' },
  { id: 'informacao', label: 'Só queria informação' },
  { id: 'outro', label: 'Outro' }
];
const statusLabels = { queue: 'Na fila', in_progress: 'Em atendimento', waiting: 'Aguardando cliente', closed: 'Finalizado' } as const;
const previewTypeLabel: Record<string, string> = { text: 'Mensagem de texto', image: 'Imagem', video: 'Vídeo', audio: 'Áudio', document: 'Documento', sticker: 'Figurinha', none: 'Sem mensagens' };

/** O servidor manda a fila como prévia ({id, displayName, time, lastMessageType}); a tela usa o formato de conversa. */
function normalizeConversation(item: any): Conversation {
  if (item && typeof item.displayName === 'string' && !Array.isArray(item.messages)) {
    return { id: item.id, name: item.displayName, phone: item.phone || '', lastMessage: previewTypeLabel[item.lastMessageType] || 'Nova conversa na fila', time: item.time || item.arrivedAt || item.createdAt || '', unread: 0, messages: [], assignedTo: null, status: 'queue', preview: true, channel: item.channel || 'WhatsApp', campaign: item.campaign || item.campaignName || 'Não informado' };
  }
  return item as Conversation;
}

// F1.8 (ADR-002, seção 8): o Kanban é uma visão do status do servidor (src/ui/kanban.ts).
// O quadro antigo guardado no navegador ('conversacrm-kanban-v1') não é mais lido nem gravado
// aqui; a chave fica intacta para a migração assistida (próximo PR).
const kanbanStages = KANBAN_STAGES;

const initialConversations: Conversation[] = [
  { id: 'demo-1', name: 'Contato de demonstração', phone: '5585999990000', lastMessage: 'As mensagens recebidas aparecerão aqui.', time: 'Agora', unread: 0, messages: [
    { id: 'm1', fromMe: false, text: 'Olá! Esta é uma conversa de demonstração.', time: '10:30' },
    { id: 'm2', fromMe: true, text: 'Perfeito. Quando conectar o WhatsApp, suas conversas reais aparecerão aqui.', time: '10:31' }
  ] }
];

const socket: Socket = io({ autoConnect: false });

async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(input, { ...init, credentials: 'same-origin' });
  if (response.status === 401) {
    window.dispatchEvent(new Event('crm:session-expired'));
  }
  return response;
}

const PAGE_TITLES: Record<UiModule, string> = {
  dashboard: 'Visão geral', inbox: 'Caixa de entrada', conversations: 'Atendimento', businesses: 'Negócios', kanban: 'Quadro de atendimentos', contacts: 'Clientes',
  tasks: 'Atividades', reports: 'Visão 360', automation: 'Automação', settings: 'Configurações'
};
const PAGE_SUBTITLES: Record<UiModule, string> = {
  dashboard: 'Acompanhe a operação e os atendimentos em um só lugar.',
  inbox: 'Mensagens e conversas do WhatsApp em um espaço dedicado.',
  conversations: 'Gestão da fila, responsáveis e andamento dos atendimentos.',
  businesses: 'Funil de matrícula: as 7 etapas do Guia de Vendas Senac 2027.1.',
  kanban: 'Acompanhe cada atendimento pelas etapas do quadro.',
  contacts: 'Clientes e contatos salvos no CRM.',
  tasks: 'Tarefas e follow-ups da equipe.',
  reports: 'Indicadores, relatórios personalizados e análise por IA, no contexto do cliente e da operação.',
  automation: 'Gatilhos, condições e ações automáticas.',
  settings: 'WhatsApp, equipe, atendimento, tempos, Copiloto e auditoria.'
};

function CRMApp({ user, onLogout }: { user: { id: string; name: string; email: string; role: string; kind?: 'user'; permissions?: string[] }; onLogout: () => void }) {
  const hostedDemoPreview = __CRM_VERCEL_PREVIEW__ || __CRM_DEV_AUTH_BYPASS__;
  // F1.8 (PR 4): o administrador geral pode tudo; uma conta de usuário, o que está marcado.
  // A tela só esconde botões; quem decide de fato é o servidor.
  const isAdmin = isGeneralAdmin(user);
  const slaClocks = useSlaClocks(apiFetch, !hostedDemoPreview);
  const slaReloadRef = useRef(slaClocks.reload);
  slaReloadRef.current = slaClocks.reload;
  const can = (permission: string) => canDo(user, permission);
  const editContacts = canEditContacts(user);
  const showReports = moduleAllowed(user, 'reports');
  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const [activeId, setActiveId] = useState('demo-1');
  const [closeDialog, setCloseDialog] = useState<{ reason: string; note: string } | null>(null);
  const [message, setMessage] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [sendingAttachment, setSendingAttachment] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // F1.7: chave de idempotência por envio (src/crm/send-keys.ts): sobrevive a recarregar a
  // página e cada envio pendente tem a sua; o servidor não manda duas vezes o mesmo envio.
  const sendKeysRef = useRef(createSendKeys({ storage: typeof sessionStorage === 'undefined' ? null : sessionStorage }));
  const [search, setSearch] = useState('');
  const [qr, setQr] = useState('');
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState('Desconectado');
  const [error, setError] = useState('');
  const [editingContact, setEditingContact] = useState(false);
  const [editingContactId, setEditingContactId] = useState('');
  const [showContacts, setShowContacts] = useState(false);
  const [showKanban, setShowKanban] = useState(false);
  const [activeModule, setActiveModule] = useState<UiModule>('inbox');
  const [inboxView, setInboxView] = useState<'queue' | 'mine' | 'chat'>('queue');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  // Barra lateral retrátil; a preferência fica só neste navegador (não é dado do CRM).
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('pulse-crm-theme') === 'light' ? 'light' : 'dark'; }
    catch { return 'dark'; }
  });
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('pulse-crm-theme', theme); } catch { /* preferência apenas nesta sessão */ }
  }, [theme]);
  // Acessibilidade (baixa visão): tamanho do texto e alto contraste, escolha de cada atendente.
  const [fontScale, setFontScale] = useState<'md' | 'lg' | 'xl'>(() => {
    try { const v = localStorage.getItem('pulse-crm-font'); return v === 'lg' || v === 'xl' ? v : 'md'; } catch { return 'md'; }
  });
  const [highContrast, setHighContrast] = useState(() => { try { return localStorage.getItem('pulse-crm-contrast') === 'high'; } catch { return false; } });
  useEffect(() => {
    document.documentElement.setAttribute('data-font', fontScale);
    document.documentElement.setAttribute('data-contrast', highContrast ? 'high' : 'normal');
    try { localStorage.setItem('pulse-crm-font', fontScale); localStorage.setItem('pulse-crm-contrast', highContrast ? 'high' : 'normal'); } catch { /* só nesta sessão */ }
  }, [fontScale, highContrast]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => typeof localStorage !== 'undefined' && localStorage.getItem('crm-sidebar-collapsed') === '1');
  useEffect(() => { try { localStorage.setItem('crm-sidebar-collapsed', sidebarCollapsed ? '1' : '0'); } catch { /* sem armazenamento: só não lembra */ } }, [sidebarCollapsed]);
  const [draggedKanbanId, setDraggedKanbanId] = useState('');
  const [kanbanDropTarget, setKanbanDropTarget] = useState<KanbanStage | null>(null);
  const [kanbanBusy, setKanbanBusy] = useState(false);
  const [kanbanView, setKanbanView] = useState<'ativos' | 'finalizados'>('ativos');
  const [contactsList, setContactsList] = useState<Contact[]>([]);
  const [selectedClient, setSelectedClient] = useState<Contact | null>(null);
  const [teamMembers, setTeamMembers] = useState<Array<{id:string;name:string}>>([]);
  const [assignmentBusy, setAssignmentBusy] = useState(false);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [originalContactPhone, setOriginalContactPhone] = useState('');
  const [savingContact, setSavingContact] = useState(false);
  const [newContactOpen, setNewContactOpen] = useState(false);
  const [newContactName, setNewContactName] = useState('');
  const [newContactPhone, setNewContactPhone] = useState('');
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [messageStatusById, setMessageStatusById] = useState<Record<string, { status: MessageDeliveryStatus; errorCode?: string }>>({});
  const [slaAlertsByConversation, setSlaAlertsByConversation] = useState<Record<string, SlaAlert[]>>({});
  const [observationDraft, setObservationDraft] = useState('');
  const [savingObservation, setSavingObservation] = useState(false);

  /** Relê a lista do servidor. true quando releu (a migração do Kanban antigo depende disso). */
  async function reloadConversations(): Promise<boolean> {
    const response = await apiFetch('/api/conversations');
    if (!response.ok) return false;
    const rows = await response.json();
    if (!Array.isArray(rows)) return false;
    setConversations(prev => {
      const fresh = rows.map(normalizeConversation);
      // Mantém as mensagens já carregadas; status, responsável e versão vêm do servidor.
      return fresh.map(item => { const old = prev.find(p => p.id === item.id); return old && !item.preview ? { ...old, ...item, messages: item.messages?.length ? item.messages : old.messages } : item; });
    });
    return true;
  }
  // Mover um cartão = mudar o status no servidor, com a versão vista. Nada é guardado no navegador.
  async function moveKanbanCard(conversationId: string, stage: KanbanStage) {
    const card = conversations.find(item => item.id === conversationId);
    if (!card || !canMoveCard(user, card, stage) || kanbanBusy) return;
    setKanbanBusy(true); setError('');
    try {
      const response = await apiFetch('/api/conversations/' + encodeURIComponent(card.id) + '/status', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(moveRequestBody(card, stage))
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) await reloadConversations();
        throw new Error(data.error || 'Não foi possível mover o atendimento.');
      }
      setConversations(prev => prev.map(item => item.id === card.id ? { ...item, ...data.conversation } : item));
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível mover o atendimento.'); }
    finally { setKanbanBusy(false); }
  }
  function handleKanbanDrop(stage: KanbanStage) {
    if (draggedKanbanId) moveKanbanCard(draggedKanbanId, stage);
    setDraggedKanbanId('');
    setKanbanDropTarget(null);
  }
  // Fila (Aquário): prévias de quem não vê a conversa inteira e, para quem vê (ex.: administrador),
  // conversas abertas ainda sem responsável. Antes estas últimas não apareciam em lugar nenhum,
  // embora entrassem no contador da Caixa de entrada.
  // Só receptivo: conversa sem mensagem do cliente (ativo iniciado pelo celular) não entra.
  const queueConversations = conversations.filter(c => c.preview || (!c.assignedTo && (c.status ?? 'queue') === 'queue' && c.messages.some(m => !m.fromMe)));
  function navigateModule(module: typeof activeModule) {
    if (!moduleAllowed(user, module)) return;
    setActiveModule(module);
    setSelectedClient(null);
    if (module === 'inbox') setInboxView('queue');
    setShowContacts(module === 'contacts');
    setShowKanban(module === 'kanban');
  }
  // Ficha do cliente (histórico): abre a página do cliente a partir de uma conversa ou de um
  // negócio, sem precisar procurar o cliente na lista de Clientes.
  function openClientRecord(ref: { conversationId?: string | null; phone?: string | null; name?: string | null }) {
    const digits = (ref.phone || '').replace(/\D/g, '');
    const conversation = conversations.find(c => (ref.conversationId && c.id === ref.conversationId) || (digits && c.phone.replace(/\D/g, '') === digits));
    const phone = digits || (conversation?.phone || '').replace(/\D/g, '');
    const saved = contactsList.find(c => (conversation && (c.jid === conversation.id || c.id === conversation.id)) || (phone && (c.phone || '').replace(/\D/g, '') === phone));
    const key = conversation?.id || saved?.jid || ref.conversationId || phone;
    if (!key) return;
    const client: Contact = saved ?? { id: key, jid: key, phone, name: ref.name || conversation?.name || phone, whatsappName: conversation?.whatsappName || '' };
    setSelectedClient(client);
    setShowKanban(false);
    setShowContacts(true);
    setActiveModule('contacts');
  }
  // Negócios pede a ficha por evento (sem mudar a linha do módulo, que outros PRs também alteram).
  const openClientRecordRef = useRef(openClientRecord);
  openClientRecordRef.current = openClientRecord;
  useEffect(() => {
    const listener = (event: Event) => openClientRecordRef.current((event as CustomEvent).detail ?? {});
    window.addEventListener('crm:open-client', listener);
    return () => window.removeEventListener('crm:open-client', listener);
  }, []);
  function conversationOfClient(client: Contact) {
    const digits = (client.phone || '').replace(/\D/g, '');
    return conversations.find(c => !c.preview && (c.id === client.jid || c.id === client.id || (digits && c.phone.replace(/\D/g, '') === digits)));
  }
  function openFromKanban(id: string) {
    setShowKanban(false);
    setShowContacts(false);
    setActiveModule('inbox');
    openConversation(id);
  }

  const navItems: Array<{ id: typeof activeModule; label: string; Icon: typeof LayoutDashboard; count?: number }> = [
    { id: 'dashboard', label: isAdmin ? 'Visão geral' : 'Meus resultados', Icon: LayoutDashboard },
    { id: 'inbox', label: 'Caixa de entrada', Icon: MessageCircle, count: conversations.filter(c => c.status !== 'closed').length },
    { id: 'conversations', label: 'Atendimento', Icon: ListTodo },
    { id: 'businesses', label: 'Negócios', Icon: BriefcaseBusiness },
    { id: 'contacts', label: 'Clientes', Icon: Users },
    { id: 'tasks', label: 'Atividades', Icon: CalendarDays },
    { id: 'reports', label: 'Visão 360', Icon: ChartNoAxesCombined },
    { id: 'automation', label: 'Automação', Icon: Zap },
    { id: 'settings', label: 'Configurações', Icon: Settings }
  ];
  const slaAlertCount = Object.values(slaAlertsByConversation).reduce((sum, list) => sum + list.length, 0);
  const active = conversations.find(c => c.id === activeId);
  const activeAgentName = active?.assignedTo ? (active.assignedTo === user.id ? user.name : teamMembers.find(member => member.id === active.assignedTo)?.name) : undefined;

  useEffect(() => { setObservationDraft(active?.observations || ''); }, [activeId, active?.observations]);

  useEffect(() => {
    if (can('conversations.assign')) {
      apiFetch('/api/users').then(async response => response.ok ? (await response.json()).users : [])
        .then(rows => setTeamMembers(Array.isArray(rows) ? rows : [])).catch(() => setTeamMembers([]));
    }
  }, [user.id, user.role, user.permissions?.join(',')]);


  /** Lead receptivo esperando na fila: pode ser pego direto da lista do chat. */
  function isQueuedLead(c?: Conversation | null) {
    return Boolean(c && (c.preview || (!c.assignedTo && (c.status ?? 'queue') === 'queue' && c.messages.some(m => !m.fromMe))));
  }

  async function claimActiveConversation(conversationId = active?.id) {
    const lead = conversations.find(item => item.id === conversationId);
    if (!lead) return;
    setAssignmentBusy(true); setError('');
    try {
      const response = await apiFetch('/api/conversations/' + encodeURIComponent(lead.id) + '/claim', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível assumir o atendimento.');
      // Assumir pela prévia: a conversa completa chega com o id real e substitui a prévia.
      const full = data.conversation as Conversation;
      setConversations(prev => [full, ...prev.filter(item => item.id !== lead.id && item.id !== full.id)]);
      setActiveId(full.id);
      setInboxView('chat');
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao assumir atendimento.'); void reloadConversations(); }
    finally { setAssignmentBusy(false); }
  }

  async function assignActiveConversation(userId: string) {
    if (!active) return;
    const target = teamMembers.find(member => member.id === userId);
    setAssignmentBusy(true); setError('');
    try {
      const response = await apiFetch('/api/conversations/' + encodeURIComponent(active.id) + '/assign', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, userName: target?.name || '' })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível transferir o atendimento.');
      setConversations(prev => prev.map(item => item.id === active.id ? { ...item, ...data.conversation } : item));
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao transferir atendimento.'); }
    finally { setAssignmentBusy(false); }
  }

  async function saveActiveObservation() {
    if (!active || active.preview || savingObservation) return;
    const observations = observationDraft.trim();
    if (observations.length > 2000) { setError('As observações devem ter no máximo 2.000 caracteres.'); return; }
    setSavingObservation(true); setError('');
    try {
      const response = await apiFetch('/api/conversations/' + encodeURIComponent(active.id) + '/observations', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ observations })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Não foi possível salvar as observações.');
      const saved = typeof data.conversation?.observations === 'string' ? data.conversation.observations : observations;
      setConversations(prev => prev.map(item => item.id === active.id ? { ...item, observations: saved } : item));
      setObservationDraft(saved);
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao salvar observações.'); }
    finally { setSavingObservation(false); }
  }

  async function changeConversationStatus(status: string, extra: Record<string, string> = {}): Promise<boolean> {
    if (!active) return false;
    setAssignmentBusy(true); setError('');
    try {
      const response = await apiFetch('/api/conversations/' + encodeURIComponent(active.id) + '/status', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, expectedVersion: active.statusVersion ?? 0, ...extra })
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) await reloadConversations();
        throw new Error(data.error || 'Não foi possível atualizar o atendimento.');
      }
      setConversations(prev => prev.map(item => item.id === active.id ? { ...item, ...data.conversation } : item));
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao atualizar status.'); return false; }
    finally { setAssignmentBusy(false); }
  }

  // Conversa aberta (por qualquer caminho: Pegar, Meus atendimentos, Negócios) fica lida,
  // inclusive quando chega mensagem nova com ela aberta.
  useEffect(() => {
    if (!active || !active.unread || active.preview || activeModule !== 'inbox' || inboxView !== 'chat') return;
    const id = active.id;
    setConversations(prev => prev.map(c => c.id === id ? { ...c, unread: 0 } : c));
    void apiFetch('/api/conversations/' + encodeURIComponent(id) + '/read', { method: 'POST' }).catch(() => undefined);
  }, [active?.id, active?.unread, activeModule, inboxView]);

  useEffect(() => { setContactName(active?.name || ''); setContactPhone(active?.phone || ''); setEditingContact(false); }, [activeId]);

  // Encerrado sai da tela de atendimento (fica no histórico do servidor para os relatórios).
  const filtered = useMemo(() => conversations.filter(c => c.status !== 'closed' && (
    c.name.toLowerCase().includes(search.toLowerCase()) || c.phone.includes(search)
  )), [conversations, search]);

  useEffect(() => {
    // Falha no handshake do Socket.IO não deve encerrar uma sessão HTTP válida.
    // A sessão só é encerrada quando uma chamada autenticada da API retorna HTTP 401.
    const handleSocketConnectError = (error: Error) => {
      console.warn('[ConversaCRM] Falha na conexão em tempo real:', error.message);
      setError('A conexão em tempo real falhou. Atualize a página ou tente novamente.');
    };
    socket.on('connect_error', handleSocketConnectError);
    socket.on('whatsapp:status', (state: { connected: boolean; connecting: boolean }) => {
      setConnected(Boolean(state.connected));
      setConnecting(Boolean(state.connecting));
      if (state.connected) {
        setQr('');
        setStatus('Conectado');
      } else if (state.connecting) {
        setStatus('Conectando...');
      }
    });
    socket.on('whatsapp:qr', (value: string) => { setQr(value); setConnecting(false); setStatus('Leia o QR Code'); });
    socket.on('whatsapp:connected', () => { setConnected(true); setConnecting(false); setQr(''); setStatus('Conectado'); setError(''); });
    socket.on('whatsapp:disconnected', (reason: string) => { setConnected(false); setConnecting(false); setQr(''); setStatus('Desconectado'); if (reason) setError(reason); });
    socket.on('whatsapp:connecting', () => { setConnecting(true); setStatus('Conectando...'); });
    socket.on('whatsapp:error', (value: string) => { setError(value); setConnecting(false); });
    // A mensagem do socket não traz responsável nem status: sem recarregar a lista do servidor,
    // uma conversa já assumida (ou outro endereço do mesmo cliente) aparecia no Aquário e o
    // "Pegar" respondia "não está mais na fila".
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshSoon = () => { if (refreshTimer) clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { refreshTimer = null; void reloadConversations(); void slaReloadRef.current(); }, 800); };
    socket.on('whatsapp:message', (incoming: any) => {
      refreshSoon();
      setConversations(prev => {
        const idx = prev.findIndex(c => c.id === incoming.chatId || (Boolean(incoming.phone) && Boolean(c.phone) && c.phone === incoming.phone));
        const msg: Message = {
          id: incoming.id,
          fromMe: incoming.fromMe,
          text: incoming.text || '[Mensagem não textual]',
          time: incoming.time,
          at: incoming.at,
          attachment: incoming.attachment,
          attachmentError: incoming.attachmentError
        };
        if (idx >= 0) {
          const copy = [...prev];
          const old = copy[idx];
          const existingMessage = old.messages.find(m => m.id === msg.id);
          if (existingMessage) {
            if (!msg.attachment && !msg.attachmentError) return prev;
            copy[idx] = {
              ...old,
              messages: old.messages.map(m => m.id === msg.id
                ? { ...m, attachment: msg.attachment || m.attachment, attachmentError: msg.attachmentError || m.attachmentError }
                : m)
            };
            return copy;
          }
          copy[idx] = {
            ...old,
            id: incoming.chatId || old.id,
            name: incoming.name && (!old.name || old.name === old.phone || old.name === 'Contato do WhatsApp') ? incoming.name : old.name,
            whatsappName: incoming.contact?.whatsappName || old.whatsappName || '',
            lastMessage: incoming.attachment
              ? `[${incoming.attachment.kind === 'image' ? 'Imagem' : incoming.attachment.kind === 'video' ? 'Vídeo' : incoming.attachment.kind === 'audio' ? 'Áudio' : incoming.attachment.kind === 'sticker' ? 'Figurinha' : 'Documento'}]`
              : msg.text,
            time: msg.time,
            unread: incoming.fromMe ? old.unread : old.unread + 1,
            messages: [...old.messages, msg]
          };
          return copy;
        }
        return [{
          id: incoming.chatId,
          name: incoming.name || incoming.phone,
          phone: incoming.phone,
          whatsappName: incoming.contact?.whatsappName || '',
          lastMessage: incoming.attachment ? `[${incoming.attachment.kind}]` : msg.text,
          time: msg.time,
          unread: incoming.fromMe ? 0 : 1,
          messages: [msg]
        }, ...prev];
      });
    });
    socket.on('whatsapp:message-updated', (update: any) => {
      if (!update?.id || !update?.chatId) return;
      setConversations(prev => prev.map(conversation => conversation.id !== update.chatId
        ? conversation
        : {
            ...conversation,
            messages: conversation.messages.map(msg => msg.id === update.id
              ? { ...msg, attachment: update.attachment || msg.attachment, attachmentError: update.attachmentError || msg.attachmentError, reactions: Array.isArray(update.reactions) ? update.reactions : msg.reactions }
              : msg)
          }));
    });
    socket.on('whatsapp:conversation-removed', (update: any) => {
      if (!update?.chatId) return;
      setConversations(prev => prev.filter(conversation => conversation.id !== update.chatId));
    });
    socket.on('whatsapp:contact-updated', (update: any) => {
      setConversations(prev => prev.map(c => c.id === update.chatId ? {
        ...c, name: update.name || c.name,
        whatsappName: update.clearWhatsappName ? '' : (update.whatsappName || c.whatsappName),
        phone: update.phone ?? c.phone
      } : c));
      setContactsList(prev => prev.map(contact => contact.jid === update.chatId || contact.id === update.chatId || (update.phone && contact.phone === update.phone)
        ? {
            ...contact,
            name: update.name || contact.name,
            whatsappName: update.clearWhatsappName ? '' : (update.whatsappName || contact.whatsappName),
            phone: update.phone || contact.phone
          }
        : contact));
    });
    socket.on('whatsapp:message-status', (update: any) => {
      if (!update?.id) return;
      const status = (update.statusName || 'unknown') as MessageDeliveryStatus;
      const errorCode = update.errorCode ? String(update.errorCode) : undefined;
      // O WhatsApp pode avisar "enviada" depois de "entregue" (os avisos chegam fora de ordem):
      // o status nunca volta para trás, senão a tela ficava com 1 check numa mensagem entregue.
      const keep = (current?: MessageDeliveryStatus) => status !== 'failed' && current && DELIVERY_RANK[current] > DELIVERY_RANK[status];
      setMessageStatusById(prev => keep(prev[update.id]?.status) ? prev : ({ ...prev, [update.id]: { status, errorCode } }));
      setConversations(prev => prev.map(conversation => ({
        ...conversation,
        messages: conversation.messages.map(msg => msg.id === update.id && !keep(msg.deliveryStatus)
          ? { ...msg, deliveryStatus: status, deliveryErrorCode: errorCode }
          : msg)
      })));
    });
    socket.on('whatsapp:history', (items: any[]) => {
      if (Array.isArray(items)) setConversations(items.map(normalizeConversation));
    });
    socket.on('crm:sla-alerts', (items: SlaAlert[]) => {
      const next: Record<string, SlaAlert[]> = {};
      if (Array.isArray(items)) for (const item of items) {
        if (item?.conversationId) (next[item.conversationId] ||= []).push(item);
      }
      setSlaAlertsByConversation(next);
    });
    if (!hostedDemoPreview) socket.connect();
    return () => {
      socket.off('connect_error', handleSocketConnectError);
      socket.disconnect();
      socket.off('whatsapp:status');
      socket.off('whatsapp:qr'); socket.off('whatsapp:connected'); socket.off('whatsapp:disconnected');
      socket.off('whatsapp:connecting'); socket.off('whatsapp:error'); socket.off('whatsapp:message'); socket.off('whatsapp:message-updated'); socket.off('whatsapp:conversation-removed'); socket.off('whatsapp:contact-updated'); socket.off('whatsapp:message-status'); socket.off('whatsapp:history'); socket.off('crm:sla-alerts');
    };
  }, [hostedDemoPreview]);

  async function connect() {
    setError(''); setQr(''); setConnecting(true); setStatus('Solicitando conexão...');
    try {
      const response = await apiFetch('/api/whatsapp/connect', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível iniciar a conexão.');
      setStatus(data.status || 'Conectando...');
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha na conexão.'); setConnecting(false); }
  }

  async function disconnect() {
    try { await apiFetch('/api/whatsapp/disconnect', { method: 'POST' }); }
    catch { setError('Não foi possível encerrar a sessão.'); }
    setConnected(false); setQr(''); setStatus('Desconectado');
  }

  async function sendMessage() {
    if (!message.trim() || !active || active.status === 'closed') return;
    const text = message.trim();
    setMessage('');
    // A mensagem aparece na hora (com relógio). O WhatsApp pode levar vários segundos para
    // confirmar o envio; antes, nada aparecia na tela até essa confirmação.
    const chatId = active.id;
    const tempId = 'local-' + Date.now();
    const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const optimistic: Message = { id: tempId, fromMe: true, text, time, deliveryStatus: 'pending' };
    setConversations(prev => prev.map(c => c.id === chatId ? { ...c, lastMessage: text, time, messages: [...c.messages, optimistic] } : c));
    try {
      const signature = textSendSignature(chatId, text);
      const idempotencyKey = sendKeysRef.current.keyFor(signature);
      const response = await apiFetch('/api/messages/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ jid: chatId, to: active.phone, text })
      });
      const data = await response.json();
      // Finalizado em outra tela enquanto esta estava aberta: atualiza e mostra o Reabrir.
      if (response.status === 409 && data.code === 'conversation_closed') await reloadConversations();
      if (!response.ok) throw new Error(data.error || 'Falha ao enviar mensagem.');
      sendKeysRef.current.confirm(signature);
      const realId = data.id || tempId;
      // O eco do WhatsApp pode ter chegado antes da resposta: nesse caso fica só o eco.
      setConversations(prev => prev.map(c => c.id !== chatId ? c : {
        ...c,
        messages: c.messages.some(m => m.id === realId && m.id !== tempId)
          ? c.messages.filter(m => m.id !== tempId)
          : c.messages.map(m => m.id === tempId ? { ...m, id: realId, deliveryStatus: 'sent' } : m)
      }));
    } catch (e) {
      setConversations(prev => prev.map(c => c.id === chatId ? { ...c, messages: c.messages.filter(m => m.id !== tempId) } : c));
      setError(e instanceof Error ? e.message : 'Falha ao enviar.'); setMessage(text);
    }
  }

  async function sendAttachment() {
    if (!selectedFile || !active || !connected || sendingAttachment || active.status === 'closed') return;
    if (selectedFile.size > 50 * 1024 * 1024) { setError('O arquivo excede o limite de 50 MB.'); return; }
    const file = selectedFile;
    const caption = message.trim();
    setSendingAttachment(true); setError('');
    try {
      const signature = await fileSendSignature(active.id, caption, await file.arrayBuffer());
      const params = new URLSearchParams({ jid: active.id, to: active.phone || '' });
      const response = await apiFetch('/api/messages/send-media?' + params.toString(), {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Caption': encodeURIComponent(caption), 'Idempotency-Key': sendKeysRef.current.keyFor(signature) },
        body: file
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível enviar o arquivo.');
      sendKeysRef.current.confirm(signature);
      const kindLabel = data.attachment?.kind === 'image' ? 'Imagem' : data.attachment?.kind === 'video' ? 'Vídeo' : data.attachment?.kind === 'audio' ? 'Áudio' : 'Documento';
      const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const sentMessage: Message = { id: data.id || String(Date.now()), fromMe: true, text: caption, time, deliveryStatus: 'pending', attachment: data.attachment };
      setConversations(prev => prev.map(conversation => conversation.id === active.id ? { ...conversation, lastMessage: caption || '[' + kindLabel + ' enviado]', time, messages: [...conversation.messages, sentMessage] } : conversation));
      setSelectedFile(null); setMessage('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha ao enviar o arquivo.'); }
    finally { setSendingAttachment(false); }
  }

  async function startNewConversation() {
    const phone = newContactPhone.replace(/\D/g, '');
    if (phone.length < 10 || phone.length > 15) {
      setError('Informe o telefone com código do país e DDD. Exemplo: 5585999999999.');
      return;
    }
    if (!connected) {
      setError('Conecte o WhatsApp antes de iniciar uma conversa.');
      return;
    }
    setCreatingConversation(true);
    try {
      const response = await apiFetch('/api/contacts/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, name: newContactName.trim() })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível iniciar a conversa.');
      const conversation: Conversation = {
        id: data.jid,
        name: data.name || phone,
        phone,
        whatsappName: data.whatsappName || '',
        lastMessage: 'Conversa iniciada pelo CRM',
        time: 'Agora',
        unread: 0,
        messages: []
      };
      setConversations(prev => [conversation, ...prev.filter(c => c.id !== conversation.id && c.phone !== phone)]);
      setActiveId(conversation.id);
      setNewContactOpen(false);
      setNewContactName('');
      setNewContactPhone('');
      setMessage('');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao iniciar conversa.');
    } finally {
      setCreatingConversation(false);
    }
  }

  // Abre a conversa na tela de atendimento: sem trocar de módulo, a página de Clientes
  // continuava na frente e parecia que o botão "Conversar" não fazia nada.
  function showChatFromContacts(id: string) {
    setSelectedClient(null);
    setShowContacts(false);
    setShowKanban(false);
    setActiveModule('inbox');
    setInboxView('chat');
    openConversation(id);
  }

  async function startConversationWithContact(contact: Contact) {
    const phone = (contact.phone || '').replace(/\D/g, '');
    const contactNameToUse = contact.crmName || contact.name || contact.whatsappName || phone;

    if (phone.length < 10 || phone.length > 15) {
      setError('Este contato não possui um telefone válido com código do país e DDD. Edite o cadastro antes de iniciar a conversa.');
      return;
    }
    if (!connected) {
      setError('Conecte o WhatsApp antes de iniciar uma conversa.');
      return;
    }

    const existing = conversations.find(item => item.phone.replace(/\D/g, '') === phone);
    if (existing) {
      showChatFromContacts(existing.id);
      setError('');
      return;
    }

    setCreatingConversation(true);
    setError('');
    try {
      const response = await apiFetch('/api/contacts/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, name: contactNameToUse })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível iniciar a conversa.');
      const conversation: Conversation = {
        id: data.jid,
        name: data.name || contactNameToUse || phone,
        phone,
        whatsappName: data.whatsappName || contact.whatsappName || '',
        lastMessage: 'Conversa iniciada pelo CRM',
        time: 'Agora',
        unread: 0,
        messages: []
      };
      setConversations(prev => [conversation, ...prev.filter(item => item.id !== conversation.id && item.phone.replace(/\D/g, '') !== phone)]);
      showChatFromContacts(conversation.id);
      setMessage('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao iniciar conversa.');
    } finally {
      setCreatingConversation(false);
    }
  }

  async function openContacts() {
    setShowContacts(true);
    setLoadingContacts(true);
    setError('');
    try {
      const [contactsResponse, conversationsResponse] = await Promise.all([
        apiFetch('/api/contacts'),
        apiFetch('/api/conversations')
      ]);
      const savedContacts = contactsResponse.ok ? await contactsResponse.json() : [];
      const rawChats = conversationsResponse.ok ? await conversationsResponse.json() : [];
      // Prévias da fila não têm contato: ficam fora da lista de contatos.
      const chats = Array.isArray(rawChats) ? rawChats.map(normalizeConversation).filter(chat => !chat.preview) : [];
      const merged = new Map<string, Contact>();
      if (Array.isArray(savedContacts)) {
        savedContacts.forEach((contact: Contact) => {
          const key = contact.jid || contact.id;
          if (key) merged.set(key, { ...contact, id: contact.id || key, jid: contact.jid || key });
        });
      }
      if (Array.isArray(chats)) {
        chats.forEach((chat: Conversation) => {
          const key = chat.id;
          const saved = merged.get(key) || [...merged.values()].find(item =>
            Boolean(item.phone && chat.phone && item.phone === chat.phone)
          );
          if (saved) {
            merged.set(saved.jid || saved.id, {
              ...saved, phone: saved.phone || chat.phone,
              name: saved.whatsappName || chat.phone || saved.phone || 'Contato sem nome'
            });
          } else if (key) {
            merged.set(key, {
              id: key, jid: key, phone: chat.phone || '',
              name: chat.phone || 'Contato sem nome', whatsappName: ''
            });
          }
        });
      }
      setContactsList([...merged.values()]);
    } catch {
      setError('Não foi possível carregar os contatos. Tente novamente.');
    } finally {
      setLoadingContacts(false);
    }
  }

  function beginEditContact(contact: Contact | Conversation) {
    if (!editContacts) return;
    const targetId = ('jid' in contact && contact.jid) ? contact.jid : contact.id;
    if (!targetId) {
      setError('Não foi possível identificar este contato para edição.');
      return;
    }
    setEditingContactId(targetId);
    setContactName(('crmName' in contact && contact.crmName) || contact.name || contact.whatsappName || contact.phone || '');
    setContactPhone(contact.phone || '');
    setOriginalContactPhone(contact.phone || '');
    setEditingContact(true);
    setError('');
  }

  async function saveContact() {
    if (!editingContactId) return;
    const idBeingEdited = editingContactId;
    const requestedPhone = contactPhone.trim();
    setSavingContact(true);
    try {
      const response = await apiFetch('/api/contacts/' + encodeURIComponent(idBeingEdited), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crmName: contactName.trim(), phone: requestedPhone, phoneUnchanged: requestedPhone === originalContactPhone.trim() })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Não foi possível salvar o contato.');
      setConversations(prev => prev.map(item => {
        const matches = item.id === idBeingEdited || item.id === data.contact?.jid ||
          Boolean(data.contact?.phone && item.phone === data.contact.phone);
        return matches ? { ...item, name: data.name, phone: data.phone || item.phone } : item;
      }));
      setContactsList(prev => {
        const remaining = prev.filter(item =>
          item.jid !== idBeingEdited && item.id !== idBeingEdited &&
          !(data.contact?.phone && item.phone === data.contact.phone)
        );
        const next: Contact = data.contact || {
          id: idBeingEdited, jid: idBeingEdited, phone: data.phone || requestedPhone,
          crmName: contactName.trim(), name: data.name
        };
        return [{ ...next, name: data.name }, ...remaining];
      });
      setContactName(data.name);
      setContactPhone(data.phone || requestedPhone);
      setEditingContact(false);
      setEditingContactId('');
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao salvar contato.');
    } finally {
      setSavingContact(false);
    }
  }

  function openConversation(id: string) {
    setActiveId(id);
    setConversations(prev => prev.map(c => c.id === id ? { ...c, unread: 0 } : c));
    void apiFetch('/api/conversations/' + encodeURIComponent(id) + '/read', { method: 'POST' }).catch(() => undefined);
  }

  return (
    <div className={"app-shell" + (sidebarCollapsed ? " sidebar-collapsed" : "")} data-theme={theme}>
      <aside className="sidebar">
        <div className="brand"><div className="pulse-brand-lockup"><PulseLogo className="pl-logo-sidebar"/></div><button type="button" className="sidebar-toggle" onClick={() => setSidebarCollapsed(value => !value)} aria-label={sidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'} aria-expanded={!sidebarCollapsed} title={sidebarCollapsed ? 'Expandir menu' : 'Recolher menu'}>{sidebarCollapsed ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}</button></div>
        <nav className="side-nav" aria-label="Menu principal">
          {navItems.filter(item => moduleAllowed(user, item.id)).map(({ id, label, Icon, count }) => (
            <button key={id} title={label} className={"nav-item " + (activeModule === id || (id === 'conversations' && activeModule === 'kanban') ? "selected" : "")} aria-current={activeModule === id ? 'page' : undefined} onClick={() => { navigateModule(id); if (id === 'contacts') openContacts(); }}>
              <Icon size={19}/> {label}{count !== undefined && <span className="nav-count">{count}</span>}
            </button>
          ))}
        </nav>
        <div className="side-bottom">
          <div className="connection-card" title={connected ? "WhatsApp conectado" : "WhatsApp desconectado"}>
            <div className="connection-title"><span className={connected ? 'dot green' : 'dot'}></span><b>WhatsApp</b><span className="connection-state">{connected ? 'Online' : 'Offline'}</span></div>
            <p>{connected ? 'Seu aparelho está conectado.' : 'Conecte seu aparelho para iniciar.'}</p>
            {isAdmin && <button className={connected ? 'disconnect-btn' : 'connect-btn'} onClick={connected ? disconnect : connect} disabled={connecting || hostedDemoPreview} title={hostedDemoPreview ? 'Conexão real desativada na demonstração' : connecting ? 'Conectando...' : connected ? 'Desconectar' : 'Conectar WhatsApp'}>
              {connecting ? <RefreshCw size={15} className="spin"/> : connected ? <LogOut size={15}/> : <Smartphone size={15}/>}
              {connecting ? 'Conectando...' : connected ? 'Desconectar' : 'Conectar WhatsApp'}
            </button>}
          </div>
        </div>
      </aside>

      <main className={"main-panel" + (activeModule === 'inbox' && inboxView === 'chat' ? " chat-mode" : "")}>
        <header className="topbar">
          <label className="top-search"><Search size={17}/><input aria-label="Buscar conversas e contatos" placeholder="Buscar conversas e contatos..." value={search} onChange={e => { setSearch(e.target.value); if (activeModule !== 'inbox') navigateModule('inbox'); }}/></label>
          <div className="top-actions">
            <button className="theme-toggle a11y-toggle" type="button" onClick={() => setFontScale(v => v === 'md' ? 'lg' : v === 'lg' ? 'xl' : 'md')} aria-label={'Tamanho do texto: ' + (fontScale === 'md' ? 'normal' : fontScale === 'lg' ? 'grande' : 'muito grande') + '. Clique para mudar.'} title="Aumentar o tamanho do texto"><span aria-hidden="true">A+</span><span>{fontScale === 'md' ? 'Texto normal' : fontScale === 'lg' ? 'Texto grande' : 'Texto maior'}</span></button>
            <button className={'theme-toggle a11y-toggle' + (highContrast ? ' on' : '')} type="button" aria-pressed={highContrast} onClick={() => setHighContrast(v => !v)} title="Alto contraste para baixa visão"><span aria-hidden="true">◐</span><span>Alto contraste</span></button>
            <button className="theme-toggle" type="button" onClick={() => setTheme(value => value === 'dark' ? 'light' : 'dark')} aria-label={theme === 'dark' ? 'Ativar modo claro' : 'Ativar modo escuro'} title={theme === 'dark' ? 'Mudar para modo claro' : 'Mudar para modo escuro'}>
              <span aria-hidden="true">{theme === 'dark' ? '☀' : '◐'}</span><span>{theme === 'dark' ? 'Modo claro' : 'Modo escuro'}</span>
            </button>
            <span className="top-status"><span className={connected ? 'dot green' : 'dot'}></span>{status}</span>
            <button className="top-icon" type="button" title={(slaAlertCount ? slaAlertCount + ' alerta(s) de tempo de atendimento' : 'Nenhum alerta de tempo') + '. Abre o Atendimento, onde os alertas aparecem nas conversas.'} aria-label={(slaAlertCount ? slaAlertCount + ' alerta(s) de tempo' : 'Nenhum alerta de tempo') + ': ir para o Atendimento'} onClick={() => navigateModule('inbox')}><Bell size={18}/>{slaAlertCount > 0 && <i>{slaAlertCount}</i>}</button>
            <div className="top-user"><div className="avatar top-avatar">{(user.name || '?').slice(0,1).toUpperCase()}</div><div><b>{user.name}</b><small>{isAdmin ? 'Administrador' : 'Atendente'}</small></div><button type="button" title="Sair" aria-label="Sair" onClick={onLogout}><LogOut size={18}/></button></div>
          </div>
        </header>
        <div className="page-head"><div><h1>{!isAdmin && activeModule === 'dashboard' ? 'Meus resultados' : PAGE_TITLES[activeModule]}</h1><p>{!isAdmin && activeModule === 'dashboard' ? 'Seus atendimentos e suas vendas. Relatórios da equipe ficam com o administrador.' : PAGE_SUBTITLES[activeModule]}</p></div>{hostedDemoPreview && <span className="module-live">DEMONSTRAÇÃO · DADOS FICTÍCIOS</span>}</div>
        {error && <div className="error-banner"><AlertCircle size={17}/>{error}<button onClick={() => setError('')}>Fechar</button></div>}
        {activeModule === 'dashboard' ? <section className="module-page">
          <div className="module-welcome"><div><h2>Olá, {user.name.split(' ')[0]}</h2><p>Este é o resumo do seu atendimento agora.</p></div><span className="module-live"><i className={connected ? 'dot green' : 'dot'}></i>{connected ? 'WhatsApp conectado' : 'WhatsApp desconectado'}</span></div>
          <div className="module-kpi-grid">
            <button className="module-kpi" onClick={() => navigateModule('inbox')}><small>Conversas</small><strong>{conversations.length}</strong><span>Ver atendimentos <ChevronRight size={14}/></span></button>
            <button className="module-kpi" onClick={() => navigateModule('kanban')}><small>Em andamento</small><strong>{conversations.filter(c => stageOf(c) === 'andamento').length}</strong><span>Abrir Kanban <ChevronRight size={14}/></span></button>
            <button className="module-kpi" onClick={() => navigateModule('tasks')}><small>Aguardando cliente</small><strong>{conversations.filter(c => stageOf(c) === 'aguardando').length}</strong><span>Ver pendências <ChevronRight size={14}/></span></button>
            <button className="module-kpi" onClick={() => navigateModule('contacts')}><small>Contatos cadastrados</small><strong>{contactsList.length}</strong><span>Ver clientes <ChevronRight size={14}/></span></button>
          </div>
          <div className="module-section"><div><h3>Acesso rápido</h3><p>Escolha um módulo para continuar seu trabalho.</p></div><div className="module-shortcuts">
            <button onClick={() => navigateModule('inbox')}><MessageCircle/>Caixa de entrada</button><button onClick={() => navigateModule('businesses')}><BriefcaseBusiness/>Funil de negócios</button><button onClick={() => navigateModule('contacts')}><Users/>Base de clientes</button>{showReports && <button onClick={() => navigateModule('reports')}><ChartNoAxesCombined/>Visão 360 e BI</button>}
          </div></div>
          <div className="module-section"><div><h3>Atendimentos recentes</h3><p>Clique em um contato para abrir diretamente a conversa.</p></div><div className="module-recent">{conversations.filter(c => c.id !== 'demo-1').slice(0,6).map(c => <button key={c.id} onClick={() => openFromKanban(c.id)}><span><b>{c.name}</b><small>{c.phone}</small></span><span>{c.lastMessage}</span><ChevronRight size={16}/></button>)}</div></div>
          <CommercialDashboard members={teamMembers} personal={!isAdmin} currentUserId={user.id}/>
        </section> : activeModule === 'conversations' ? <section className="module-page"><div className="module-section"><div className="module-welcome"><div><h2>Central de atendimento</h2><p>Gestão da fila, responsáveis e andamento dos atendimentos.</p></div><span className="module-welcome-actions"><button type="button" onClick={() => navigateModule('kanban')}>Quadro de atendimentos</button><button type="button" onClick={() => navigateModule('inbox')}>Abrir caixa de entrada</button></span></div><div className="module-kpi-grid"><button className="module-kpi" onClick={() => navigateModule('inbox')}><small>Total de conversas</small><strong>{conversations.length}</strong><span>Ver mensagens <ChevronRight size={14}/></span></button><div className="module-kpi"><small>Na fila</small><strong>{conversations.filter(c => (c.status || 'queue') === 'queue').length}</strong><span>Esperando atendimento</span></div><div className="module-kpi"><small>Em atendimento</small><strong>{conversations.filter(c => c.status === 'in_progress').length}</strong><span>Com atendentes</span></div><div className="module-kpi"><small>Aguardando cliente</small><strong>{conversations.filter(c => c.status === 'waiting').length}</strong><span>Retorno pendente</span></div></div>{slaClocks.scope === 'all' && <SlaBoard clocks={slaClocks.list} firstReplyToday={slaClocks.firstReplyToday} tmaClosedToday={slaClocks.tmaClosedToday} customerWaitNow={slaClocks.customerWaitNow} limits={slaClocks.customerWait} fetchedAt={slaClocks.fetchedAt} onOpen={id => { if (conversations.some(c => c.id === id)) showChatFromContacts(id); }}/>}</div></section> : activeModule === 'automation' && isAdmin ? <section className="module-page"><div className="module-section"><h2>Central de automações</h2><p>Fluxos com gatilhos, condições, esperas e ações, como lembrete de follow-up e alerta de lead sem resposta.</p><div className="module-empty"><Zap size={28}/><b>Nenhuma automação ativa</b><span>Esta área está reservada para a fase de automações do plano. Nada é enviado automaticamente pelo CRM.</span></div></div></section> : activeModule === 'tasks' ? <ActivitiesPanel currentUserId={user.id} isAdmin={isAdmin} members={teamMembers} clients={contactsList} onOpenClient={client => { setSelectedClient(client as Contact); setActiveModule('contacts'); setShowContacts(true); setShowKanban(false); }}/> : activeModule === 'reports' && showReports ? <section className="module-page"><Gestao360 conversations={conversations} members={teamMembers} userName={user.name} onOpenConversation={id => { if (conversations.some(c => c.id === id)) showChatFromContacts(id); }} onOpenDeals={() => navigateModule('businesses')} operation={<div className="module-section"><h2>Operação</h2><p>Relatórios operacionais que já existiam: mapa de calor dos encerramentos e desempenho comercial.</p><HeatmapReport apiFetch={apiFetch}/><div className="module-kpi-grid"><div className="module-kpi"><small>Total de conversas carregadas</small><strong>{conversations.length}</strong></div><div className="module-kpi"><small>Não lidas</small><strong>{conversations.reduce((sum,c)=>sum+c.unread,0)}</strong></div><div className="module-kpi"><small>Contatos cadastrados</small><strong>{contactsList.length}</strong></div><div className="module-kpi"><small>WhatsApp</small><strong>{connected ? 'Online' : 'Offline'}</strong></div></div><CommercialDashboard members={teamMembers}/></div>}/></section> : activeModule === 'settings' && isAdmin ? <SettingsPage isAdmin={isAdmin} demo={hostedDemoPreview} connected={connected} onConnect={connect} onDisconnect={disconnect} apiFetch={apiFetch}/> : activeModule === 'businesses' ? <DealsPipeline user={user} onOpenConversation={deal => { const digits = (deal.phone || '').replace(/\D/g, ''); const found = conversations.find(c => c.id === deal.conversationId || (digits && c.phone.replace(/\D/g, '') === digits)); if (found) { showChatFromContacts(found.id); return true; } if (digits) { void startConversationWithContact({ phone: digits, name: deal.name } as Contact); return true; } return false; }}/> : activeModule === 'kanban' ? <section className="kanban-page">
          <div className="kanban-heading"><div><h2>Kanban de atendimentos</h2><p>Arraste os cartões entre as etapas. Clique no cartão para abrir a conversa.</p></div><span>{conversations.filter(c => c.id !== 'demo-1').length} atendimentos</span></div>
          <KanbanMigration user={user} onReload={reloadConversations}/>
          {/* 14/12 (Pedro): finalizados saem do quadro ativo; ficam numa consulta à parte. */}
          <div className="kanban-view-bar"><p><b>{kanbanView === 'ativos' ? 'Quadro ativo' : 'Atendimentos finalizados'}</b> · {conversations.filter(c => c.id !== 'demo-1' && (kanbanView === 'finalizados') === (stageOf(c) === 'finalizado')).length} {kanbanView === 'ativos' ? 'em aberto' : 'encerrados (fora do quadro ativo)'}</p><button type="button" className="kanban-view-toggle" aria-pressed={kanbanView === 'finalizados'} onClick={() => setKanbanView(view => view === 'ativos' ? 'finalizados' : 'ativos')}>{kanbanView === 'ativos' ? `Ver finalizados (${conversations.filter(c => c.id !== 'demo-1' && stageOf(c) === 'finalizado').length})` : '← Voltar ao quadro ativo'}</button></div>
          <div className={'kanban-board' + (kanbanView === 'finalizados' ? ' kanban-board-closed' : '')}>
            {boardStages(kanbanView).map(stage => {
              const cards = conversations.filter(c => c.id !== 'demo-1' && stageOf(c) === stage.id);
              const dragged = conversations.find(item => item.id === draggedKanbanId);
              const dropAllowed = Boolean(dragged && canMoveCard(user, dragged, stage.id));
              return <div className={"kanban-column " + (kanbanDropTarget === stage.id && dropAllowed ? "kanban-column-drop-active" : "")} key={stage.id} onDragOver={e => { if (!dropAllowed) return; e.preventDefault(); setKanbanDropTarget(stage.id); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setKanbanDropTarget(null); }} onDrop={e => { e.preventDefault(); handleKanbanDrop(stage.id); }}>
                <div className="kanban-column-title"><strong>{stage.label}</strong><span>{cards.length}</span></div>
                <div className="kanban-column-cards">
                  {cards.map(c => <div className={"kanban-card " + (draggedKanbanId === c.id ? "kanban-card-dragging" : "")} key={c.id} title={c.observations?.trim() ? 'Observações: ' + c.observations.trim() : undefined} draggable={!kanbanBusy && stageChoices(user, c).length > 1} onDragStart={e => { setDraggedKanbanId(c.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", c.id); }} onDragEnd={() => { setDraggedKanbanId(""); setKanbanDropTarget(null); }}>
                    <button type="button" className="kanban-card-open" onClick={() => openFromKanban(c.id)} aria-label={c.observations?.trim() ? 'Abrir conversa com ' + c.name + '. Observações: ' + c.observations.trim() : 'Abrir conversa com ' + c.name}>
                      <span className="kanban-card-person"><ContactAvatar id={c.id} name={c.name || '?'} size={30}/><span><b>{c.name || c.phone}</b><small>{c.phone}</small></span></span>
                      <span className="kanban-card-preview">{c.lastMessage || 'Sem mensagens'}</span>
                      <span className="kanban-card-meta">{c.unread > 0 ? c.unread + ' não lida(s)' : 'Abrir conversa'} · {c.time}</span>{Boolean(slaAlertsByConversation[c.id]?.length) && <span className={'sla-alert-pill kanban-sla-pill ' + (slaAlertsByConversation[c.id].some(a => a.level === 'breach') ? 'breach' : '')} title={slaAlertTitle(slaAlertsByConversation[c.id])}>SLA · {slaAlertsByConversation[c.id].length}</span>}
                    </button>
                    <button type="button" className="kanban-card-client" onClick={() => openClientRecord({ conversationId: c.id, phone: c.phone, name: c.name })} aria-label={'Ver ficha e histórico de ' + (c.name || c.phone)}><History size={14}/> Ficha do cliente</button>
                    <label className="kanban-move-label">Etapa
                      <select aria-label={'Etapa de ' + c.name} value={stage.id} disabled={kanbanBusy || stageChoices(user, c).length < 2} onChange={e => moveKanbanCard(c.id, e.target.value as KanbanStage)}>
                        {kanbanStages.filter(option => stageChoices(user, c).includes(option.id)).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </select>
                    </label>
                  </div>)}
                  {cards.length === 0 && <p className="kanban-empty">{stage.id === 'finalizado' ? 'Nenhum atendimento finalizado.' : 'Nenhum atendimento nesta etapa.'}</p>}
                </div>
              </div>;
            })}
          </div>
        </section> : (activeModule === 'contacts' || showContacts) && selectedClient ? <ClientDetail client={selectedClient} user={user} members={teamMembers} conversationId={conversationOfClient(selectedClient)?.id} onOpenConversation={id => showChatFromContacts(id)} onBack={() => setSelectedClient(null)} onChat={() => startConversationWithContact(selectedClient)} chatDisabled={creatingConversation || !connected} onOpenPipeline={() => navigateModule('businesses')}/> : activeModule === 'contacts' || showContacts ? <section className="contacts-page">
          <div className="contacts-page-head">
            <div><h2>Contatos cadastrados</h2><p>Edite o nome e o telefone dos clientes salvos no CRM.</p></div>
            <button type="button" onClick={() => setShowContacts(false)}>Voltar às conversas</button>
          </div>
          {loadingContacts ? <div className="contacts-empty">Carregando contatos...</div> :
            contactsList.length === 0 ? <div className="contacts-empty">Nenhum contato encontrado. As conversas recebidas aparecerão nesta lista.</div> :
            <div className="contacts-table">
              {contactsList.map(contact => <div className="contact-row" key={contact.jid || contact.id}>
                <div className="contact-row-avatar">{(contact.whatsappName || contact.phone || '?').slice(0,1).toUpperCase()}</div>
                <div className="contact-row-main">
                  <button type="button" className="contact-row-open" onClick={() => setSelectedClient(contact)} title="Ver página do cliente">
                    <b>{contact.whatsappName || contact.phone || 'Contato sem nome'}</b>
                    <small>{contact.phone || 'Telefone não identificado'}{contact.whatsappName ? ' · WhatsApp: ' + contact.whatsappName : ''}</small>
                  </button>
                </div>
                <div className="contact-row-actions">
                  <button type="button" className="contact-chat-button" onClick={() => startConversationWithContact(contact)} disabled={creatingConversation || !connected} title={!connected ? 'Conecte o WhatsApp para conversar' : 'Abrir conversa com este contato'}><MessageCircle size={14}/> Conversar</button>
                  <button type="button" onClick={() => setSelectedClient(contact)}>Ver cliente</button>
                  {editContacts && <button type="button" onClick={() => beginEditContact(contact)}>Editar contato</button>}
                </div>
              </div>)}
            </div>}
        </section> : activeModule === 'inbox' && inboxView !== 'chat' ? <section className="lead-queue-page">
          <div className="lead-queue-tabs">
            <button type="button" className={inboxView === 'queue' ? 'active' : ''} onClick={() => setInboxView('queue')}>Aquário <b>{queueConversations.length}</b></button>
            <button type="button" className={inboxView === 'mine' ? 'active' : ''} onClick={() => setInboxView('mine')}>Meus atendimentos <b>{conversations.filter(c => !c.preview && c.assignedTo === user.id && c.status !== 'closed').length}</b></button>
          </div>
          {inboxView === 'queue' ? <>
            <div className="lead-queue-heading"><h2>Leads disponíveis</h2><p>{queueConversations.length} leads aguardando atendimento</p></div>
            <div className="lead-queue-toolbar"><label className="search-box"><Search size={17}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar cliente, campanha ou telefone..."/></label><button type="button" onClick={() => reloadConversations()}>Atualizar fila</button></div>
            <div className="lead-queue-table-wrap"><table className="lead-queue-table"><thead><tr><th>Ação</th><th>Data de chegada</th><th>Canal</th><th>Campanha</th><th>Nome do contato</th><th>Telefone</th></tr></thead><tbody>
              {queueConversations.filter(c => (c.name.toLowerCase().includes(search.toLowerCase()) || c.phone.includes(search) || (c.campaign || '').toLowerCase().includes(search.toLowerCase()))).map(c => <tr key={c.id}>
                <td><button type="button" className="lead-claim-button" onClick={() => claimActiveConversation(c.id)} disabled={assignmentBusy || !can('queue.claim')}>{assignmentBusy ? 'Aguarde...' : 'Pegar'}</button></td>
                <td>{c.time || '—'}</td><td>{c.channel || 'WhatsApp'}</td><td>{c.campaign || 'Não informado'}</td><td>{c.name}</td><td>{c.phone || 'Não preenchido'}</td>
              </tr>)}
              {queueConversations.length === 0 && <tr><td colSpan={6} className="lead-queue-empty">Nenhum lead disponível no momento.</td></tr>}
            </tbody></table></div>
          </> : <>
            <div className="lead-queue-heading"><h2>Meus atendimentos</h2><p>Leads assumidos por você.</p></div>
            <div className="lead-queue-table-wrap"><table className="lead-queue-table"><thead><tr><th>Contato</th><th>Telefone</th><th>Última mensagem</th><th>Status</th><th>Ação</th></tr></thead><tbody>
              {conversations.filter(c => !c.preview && c.assignedTo === user.id && c.status !== 'closed').map(c => <tr key={c.id}><td>{c.name}</td><td>{c.phone || '—'}</td><td>{c.lastMessage || '—'}</td><td>{statusLabels[c.status || 'queue']}</td><td><button type="button" className="lead-claim-button" onClick={() => { setActiveId(c.id); setInboxView('chat'); }}>Abrir conversa</button></td></tr>)}
              {conversations.filter(c => !c.preview && c.assignedTo === user.id && c.status !== 'closed').length === 0 && <tr><td colSpan={5} className="lead-queue-empty">Você ainda não tem atendimentos atribuídos.</td></tr>}
            </tbody></table></div>
          </>}
        </section> : activeModule === 'inbox' ? <section className={'inbox' + (detailsOpen ? ' details-open' : '')}>
          <div className="conversation-list">
            <div className="list-head"><div><h2>Caixa de entrada</h2><span>{conversations.length} conversas</span></div><button className="icon-button" title="Nova conversa" onClick={() => { setNewContactOpen(true); setError(''); }}><Plus size={19}/></button></div>
            <div className="search-box"><Search size={17}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar conversa..."/></div>
            <div className="filter-tabs"><button className="active">Todas</button><button onClick={() => setError('Filtro de não lidas será incluído na próxima etapa.')}>Não lidas</button></div>
            <div className="conversation-items">
              {filtered.map(c => <button key={c.id} className={'conversation-item ' + (activeId === c.id ? 'active' : '')} onClick={() => openConversation(c.id)}>
                <ContactAvatar id={c.id} name={c.name} size={44}/><div className="conversation-copy"><div className="conversation-title"><b>{c.name}{c.heat && <span className={"heat-chip heat-" + c.heat} title={c.stagePoint ? "Etapa: " + c.stagePoint : undefined}>{c.heat === "quente" ? "🔥" : c.heat === "morna" ? "🌤️" : "❄️"}</span>}</b><time>{c.time}</time></div><div className="conversation-preview"><span>{splitAgentSignature(c.lastMessage || '').body}</span>{c.unread > 0 && <i>{c.unread}</i>}<ListClock clock={slaClocks.clocks[c.id]} fetchedAt={slaClocks.fetchedAt} limits={slaClocks.customerWait}/></div>{isQueuedLead(c) && <div className="list-claim-row"><span className="new-lead-tag">Novo lead na fila</span>{can('queue.claim') && <span role="button" tabIndex={0} className={'list-claim-button' + (assignmentBusy ? ' busy' : '')} onClick={event => { event.stopPropagation(); if (!assignmentBusy) void claimActiveConversation(c.id); }} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); if (!assignmentBusy) void claimActiveConversation(c.id); } }}>{assignmentBusy ? 'Aguarde...' : 'Pegar'}</span>}</div>}</div>
              </button>)}
              {filtered.length === 0 && <div className="empty-list">Nenhuma conversa encontrada.</div>}
            </div>
          </div>

          <div className="chat-panel">
            {active?.preview ? <div className="no-chat"><MessageCircle size={44}/><h3>{active.name}</h3><p>Conversa na fila de espera. As mensagens aparecem depois que alguém assumir o atendimento.</p>{can('queue.claim') && <button className="tag-add" type="button" onClick={() => claimActiveConversation()} disabled={assignmentBusy}>Assumir atendimento</button>}</div> : active ? <>
              {closeDialog && <div className="close-dialog-backdrop" role="dialog" aria-modal="true" aria-label="Encerrar atendimento"><form className="close-dialog" onSubmit={e => { e.preventDefault(); if (!closeDialog.reason) return; void changeConversationStatus('closed', { closeReason: closeDialog.reason, closeNote: closeDialog.note }).then(ok => { if (ok) { setCloseDialog(null); setActiveId(''); } }); }}>
                <h3>Encerrar atendimento</h3>
                <label>Motivo do encerramento
                  <select required value={closeDialog.reason} onChange={e => setCloseDialog({ ...closeDialog, reason: e.target.value })}>
                    <option value="">Selecione o motivo...</option>
                    {CLOSE_REASONS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </label>
                {closeDialog.reason === 'matriculado' && <p className="close-dialog-sale-hint" role="note">Venda realizada: registre abaixo o produto e o valor para contar no faturamento.</p>}
                <ConversationSale conversationId={active.id} phone={active.phone}/>
                <label>Observação (opcional)
                  <textarea rows={4} maxLength={1000} value={closeDialog.note} onChange={e => setCloseDialog({ ...closeDialog, note: e.target.value })} placeholder="Ex.: retornar em janeiro, interessado no curso noturno..."/>
                </label>
                <div className="close-dialog-actions"><button type="button" onClick={() => setCloseDialog(null)}>Cancelar</button><button type="submit" className="danger" disabled={!closeDialog.reason || assignmentBusy}>{assignmentBusy ? 'Encerrando...' : 'Encerrar'}</button></div>
              </form></div>}
              <div className="chat-header"><ContactAvatar id={active.id} name={active.name} size={42}/><div className="chat-person"><b>{active.name}{active.heat && <span className={"heat-chip heat-" + active.heat} title={(active.stagePoint ? "Etapa: " + active.stagePoint + ". " : "") + (active.heatReason || "")}>{active.heat === "quente" ? "🔥 Quente" : active.heat === "morna" ? "🌤️ Morna" : "❄️ Fria"}</span>}</b><small>{active.phone}{active.stagePoint ? " · " + active.stagePoint : ""}{activeAgentName && <span className="chat-person-agent"> · Atendente: <b>{activeAgentName}</b></span>}</small></div><div className="chat-actions">{active.status !== 'closed' && statusChoices(user, active).includes('closed') && <button type="button" className="chat-close-button" title="Encerrar este atendimento" disabled={assignmentBusy} onClick={() => setCloseDialog({ reason: '', note: '' })}>Encerrar</button>}<button type="button" className={"chat-copilot-button" + (copilotOpen ? " active" : "")} title={copilotOpen ? 'Fechar Copiloto' : 'Abrir Copiloto do atendente'} aria-label="Copiloto do atendente" aria-expanded={copilotOpen} onClick={() => setCopilotOpen(value => !value)}><Zap size={17}/> Copiloto</button><button type="button" title={detailsOpen ? 'Ocultar detalhes' : 'Mostrar detalhes'} aria-pressed={detailsOpen} onClick={() => setDetailsOpen(value => !value)}><UserRound size={18}/></button><button title="Chamada"><Phone size={18}/></button><button title="Vídeo"><Video size={18}/></button><button title="Mais opções"><MoreVertical size={19}/></button></div></div>
              <ChatClocks clock={slaClocks.clocks[active.id]} fetchedAt={slaClocks.fetchedAt} limits={slaClocks.customerWait}/>
              {copilotOpen && <div className="copilot-popover"><div className="copilot-popover-head"><b>Copiloto do atendente</b><button type="button" onClick={() => setCopilotOpen(false)} aria-label="Fechar copiloto">×</button></div><CopilotPanel conversationId={active?.id} disabled={!active || Boolean(active.preview)} hasTextMessages={Boolean(active?.messages.some(item => item.text.trim()))} socket={socket} embedded onUseSuggestion={value => { setMessage(value); setCopilotOpen(false); }}/></div>}
              <div className="messages-area">
                <div className="date-chip">HOJE</div>
                {active.messages.map(m => <div key={m.id} className={'message-row ' + (m.fromMe ? 'mine' : 'theirs')}>
                  <div className="message-bubble">
                    {m.attachment && <div className={`message-attachment ${m.attachment.kind}`}>
                      {(m.attachment.kind === 'image' || m.attachment.kind === 'sticker') && canPreviewAttachment(m.attachment) && <a href={m.attachment.url} target="_blank" rel="noreferrer">
                        <img className={m.attachment.kind === 'sticker' ? 'message-sticker' : 'message-image'} src={m.attachment.url} alt={m.attachment.originalName} loading="lazy" />
                      </a>}
                      {m.attachment.kind === 'video' && canPreviewAttachment(m.attachment) && <video className="message-video" controls preload="metadata">
                        <source src={m.attachment.url} type={m.attachment.mimetype} />
                        Seu navegador não consegue reproduzir este vídeo.
                      </video>}
                      {m.attachment.kind === 'audio' && canPreviewAttachment(m.attachment) && <div className="message-audio">
                        <audio controls preload="metadata">
                          <source src={m.attachment.url} type={m.attachment.mimetype} />
                          Seu navegador não consegue reproduzir este áudio.
                        </audio>
                        <small>{m.attachment.originalName}</small>
                      </div>}
                      {(m.attachment.kind === 'document' || !canPreviewAttachment(m.attachment)) && <a className="message-document" href={m.attachment.url} target="_blank" rel="noreferrer" download={m.attachment.originalName}>
                        <span className="document-icon"><FileText size={21}/></span>
                        <span className="document-copy"><b>{m.attachment.originalName}</b><small>{formatAttachmentSize(m.attachment.size)}</small></span>
                        <Download size={17}/>
                      </a>}
                    </div>}
                    {m.attachmentError && <div className="message-attachment-error"><AlertCircle size={14}/>{m.attachmentError}</div>}
                    {m.text && !(m.attachment && /^\[(Imagem|Vídeo|Áudio|Figurinha|Documento) recebida\]$/.test(m.text)) && (() => { const signed = m.fromMe ? splitAgentSignature(m.text) : { agent: null, body: m.text }; return <>{signed.agent && <b className="message-agent" title="Nome que o cliente vê no WhatsApp">{signed.agent}</b>}<p>{signed.body}</p></>; })()}
                    <span>{m.time} {m.fromMe && (() => {
                      const deliveryStatus = messageStatusById[m.id]?.status || m.deliveryStatus || 'sent';
                      const errorCode = messageStatusById[m.id]?.errorCode || m.deliveryErrorCode;
                      if (deliveryStatus === 'failed') return <span title={errorCode ? 'Falha no WhatsApp (código ' + errorCode + ')' : 'O WhatsApp informou falha no envio'}><AlertCircle size={14} /></span>;
                      if (deliveryStatus === 'delivered' || deliveryStatus === 'read' || deliveryStatus === 'played') return <span title={deliveryStatus === 'read' || deliveryStatus === 'played' ? 'Lida' : 'Entregue'}><CheckCheck size={14} /></span>;
                      return <span title={deliveryStatus === 'pending' ? 'Aguardando confirmação do WhatsApp' : 'Enviada ao WhatsApp'}><Check size={14} /></span>;
                    })()}</span>
                    {m.reactions && m.reactions.length > 0 && <span className="message-reactions" role="img" aria-label={'Reações: ' + m.reactions.map(r => r.emoji + (r.fromMe ? ' (equipe)' : ' (cliente)')).join(', ')}>{m.reactions.map(r => <span key={r.fromMe ? 'me' : 'them'} title={r.fromMe ? 'Reação da equipe' : 'Reação do cliente'}>{r.emoji}</span>)}</span>}
                  </div>
                </div>)}
              </div>
              {selectedFile && <div className="attachment-pending"><FileText size={17}/><div><b>{selectedFile.name}</b><small>{formatAttachmentSize(selectedFile.size)} · Pré-visualização do envio</small></div><button type="button" onClick={() => { setSelectedFile(null); if (fileInputRef.current) fileInputRef.current.value = ''; }} aria-label="Remover arquivo selecionado">×</button></div>}
              {!isQueuedLead(active) && active.status !== 'closed' && <CustomerWaitHint clock={slaClocks.clocks[active.id]} fetchedAt={slaClocks.fetchedAt} limits={slaClocks.customerWait} onClose={() => setCloseDialog({ reason: 'sem_resposta', note: '' })}/>}
              {active.status === 'closed' ? <div className="chat-closed-bar" role="status"><Lock size={18} aria-hidden="true"/><span><b>Atendimento finalizado.</b> Para enviar mensagem, reabra a conversa.</span>{statusChoices(user, active).includes('in_progress') ? <button type="button" onClick={() => { void changeConversationStatus('in_progress'); }} disabled={assignmentBusy}>{assignmentBusy ? 'Reabrindo...' : 'Reabrir conversa'}</button> : <small>Sua conta não reabre este atendimento. Peça a quem distribui os atendimentos.</small>}</div> :
              isQueuedLead(active) ? <div className="chat-claim-bar"><span><b>Este atendimento está na fila.</b> Pegue para responder.</span>{can('queue.claim') ? <button type="button" onClick={() => claimActiveConversation(active.id)} disabled={assignmentBusy}>{assignmentBusy ? 'Aguarde...' : 'Pegar atendimento'}</button> : <small>Sua conta não pode pegar atendimentos da fila.</small>}</div> :
              <div className="composer">
                <input ref={fileInputRef} type="file" className="attachment-input" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip" onChange={event => setSelectedFile(event.target.files?.[0] || null)} />
                <button className="attach" type="button" title="Anexar arquivo" onClick={() => fileInputRef.current?.click()} disabled={!connected || sendingAttachment}><Paperclip size={20}/></button>
                <input value={message} onChange={e => setMessage(e.target.value)} onKeyDown={e => e.key === 'Enter' && (selectedFile ? sendAttachment() : sendMessage())} placeholder={connected ? (selectedFile ? 'Legenda opcional do arquivo...' : 'Digite sua mensagem...') : 'Conecte o WhatsApp para enviar mensagens'} disabled={!connected || sendingAttachment}/>
                <button className="send-button" onClick={selectedFile ? sendAttachment : sendMessage} disabled={!connected || sendingAttachment || (selectedFile ? false : !message.trim())} title={selectedFile ? 'Enviar arquivo' : 'Enviar mensagem'}>{sendingAttachment ? <RefreshCw size={17} className="spin"/> : <Send size={18}/>}</button>
              </div>}
              {!connected && <div className="connect-hint"><WifiOff size={13}/> Conecte o WhatsApp para enviar e receber mensagens reais.</div>}
            </> : <div className="no-chat"><MessageCircle size={44}/><h3>Selecione uma conversa</h3><p>Escolha uma conversa na lista para visualizar as mensagens.</p></div>}
          </div>

          {detailsOpen && <aside className="details-panel"><div className="details-title"><b>Detalhes</b></div><div className="details-empty"><div className="details-symbol"><UserRound size={23}/></div><b>{active?.name || active?.phone || 'Nenhum contato'}</b><small>{active?.phone || 'Selecione uma conversa'}</small></div><div className="detail-section"><span>CADASTRO DO CLIENTE</span>{editContacts && <button className="tag-add" type="button" onClick={() => active && beginEditContact(active)} disabled={!active || Boolean(active.preview)}><UserRound size={14}/> Editar contato</button>}<button className="tag-add" type="button" onClick={() => active && openClientRecord({ conversationId: active.id, phone: active.phone, name: active.name })} disabled={!active || Boolean(active.preview)}><History size={14}/> Ficha e histórico do cliente</button><p><small>Nome do contato</small><b>{active?.name || 'Nome não identificado'}</b></p><p><small>Telefone</small><b>{active?.phone || 'Não identificado pelo WhatsApp'}</b></p><p><small>Origem</small><b>WhatsApp</b></p></div>{active && !active.preview && active.id !== 'demo-1' && <ConversationSale conversationId={active.id} phone={active.phone}/>}<div className="detail-section"><span>GESTÃO DO ATENDIMENTO</span><p><small>Responsável</small><b>{active?.assignedName || 'Na fila — sem responsável'}</b></p>{active && !active.assignedTo && (active.status ?? 'queue') === 'queue' && can('queue.claim') && <button className="tag-add" type="button" onClick={() => claimActiveConversation()} disabled={assignmentBusy}>Assumir atendimento</button>}{can('conversations.assign') && !active?.preview && <><small style={{display:'block',margin:'10px 0 6px'}}>Transferir para atendente</small><select value={active?.assignedTo || ''} disabled={assignmentBusy} onChange={e => assignActiveConversation(e.target.value)} style={{width:'100%',padding:9,borderRadius:8,background:'var(--panel, #fff)',color:'inherit',border:'1px solid #64748b'}}><option value="">Deixar na fila</option>{teamMembers.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></>}<small style={{display:'block',margin:'12px 0 6px'}}>Status</small><select value={active?.status || 'queue'} disabled={assignmentBusy || !active || statusChoices(user, active).length < 2} onChange={e => changeConversationStatus(e.target.value)} style={{width:'100%',padding:9,borderRadius:8,background:'var(--panel, #fff)',color:'inherit',border:'1px solid #64748b'}}>{(active ? statusChoices(user, active) : ['queue' as const]).map(status => <option key={status} value={status}>{statusLabels[status]}</option>)}</select></div><div className="detail-section"><span>OBSERVAÇÕES INTERNAS</span><small className="observation-hint">Anotações da equipe sobre este atendimento. Não são enviadas ao WhatsApp.</small><textarea className="observation-input" value={observationDraft} onChange={e => setObservationDraft(e.target.value)} maxLength={2000} rows={5} disabled={!active || Boolean(active.preview)} placeholder="Registre aqui informações importantes sobre o atendimento..."/><div className="observation-actions"><small>{observationDraft.length}/2000</small><button type="button" onClick={saveActiveObservation} disabled={!active || Boolean(active.preview) || savingObservation || observationDraft.trim() === (active?.observations || '').trim()}>{savingObservation ? 'Salvando...' : 'Salvar observações'}</button></div></div><div className="detail-section"><span>ETIQUETAS</span><button className="tag-add" onClick={() => setError('Etiquetas serão adicionadas em uma próxima etapa.')}><Plus size={14}/> Adicionar etiqueta</button></div></aside>}
        </section> : null}
        {activeModule === 'inbox' && inboxView === 'chat' && <button type="button" className="inbox-back-button" onClick={() => { setInboxView('mine'); setCopilotOpen(false); setDetailsOpen(false); }}>← Voltar à fila</button>}
        <footer className="app-footer"><span><span className="dot green"></span> MVP 0.1 · Ambiente de testes</span><span>{hostedDemoPreview ? 'Modo demonstração: sem WhatsApp, API ou dados reais' : <><Wifi size={13}/> Conexão protegida por sessão local</>}</span></footer>
      </main>

      {editingContact && <div className="modal-backdrop" role="presentation"><div className="qr-modal contact-editor-modal" role="dialog" aria-modal="true" aria-label="Editar contato">
        <div className="qr-top"><div className="qr-icon"><UserRound size={22}/></div><button type="button" onClick={() => { setEditingContact(false); setEditingContactId(''); }}>×</button></div>
        <h2>Editar contato</h2>
        <p>Atualize os dados deste cliente no cadastro do CRM.</p>
        <label className="new-contact-label">Nome do cliente</label>
        <input className="contact-edit-input" autoFocus value={contactName} onChange={e => setContactName(e.target.value)} placeholder="Nome do cliente"/>
        <label className="new-contact-label">WhatsApp com país e DDD</label>
        <input className="contact-edit-input" value={contactPhone} onChange={e => setContactPhone(e.target.value)} placeholder="5585999999999" inputMode="tel"/>
        <small className="contact-edit-hint">Mantenha o telefone atual ou informe o novo número com código do país e DDD.</small>
        <div className="contact-editor-actions"><button type="button" onClick={() => { setEditingContact(false); setEditingContactId(''); }}>Cancelar</button><button type="button" onClick={saveContact} disabled={savingContact}>{savingContact ? 'Salvando...' : 'Salvar contato'}</button></div>
      </div></div>}
      {newContactOpen && <div className="modal-backdrop"><div className="qr-modal new-contact-modal"><div className="qr-top"><div className="qr-icon"><UserRound size={22}/></div><button onClick={() => setNewContactOpen(false)}>×</button></div><h2>Nova conversa</h2><p>Informe os dados do cliente para iniciar um atendimento ativo pelo WhatsApp.</p><label className="new-contact-label">Nome do cliente (opcional)</label><input className="contact-edit-input" value={newContactName} onChange={e => setNewContactName(e.target.value)} placeholder="Ex.: Maria Silva"/><label className="new-contact-label">WhatsApp com país e DDD</label><input className="contact-edit-input" value={newContactPhone} onChange={e => setNewContactPhone(e.target.value)} placeholder="5585999999999" inputMode="tel"/><small className="contact-edit-hint">Use apenas números, incluindo 55 + DDD. O WhatsApp validará o destinatário.</small><button className="new-contact-submit" onClick={startNewConversation} disabled={creatingConversation}>{creatingConversation ? 'Validando número...' : 'Iniciar conversa'}</button></div></div>}
      {qr && <div className="modal-backdrop"><div className="qr-modal"><div className="qr-top"><div className="qr-icon"><QrCode size={22}/></div><button onClick={() => setQr('')}>×</button></div><h2>Conecte seu WhatsApp</h2><p>Abra o WhatsApp no celular, acesse <b>Aparelhos conectados</b> e escaneie este código.</p><div className="qr-image"><img src={qr} alt="QR Code para conectar WhatsApp"/></div><div className="qr-wait"><span className="dot green"></span> Aguardando leitura do QR Code</div><button className="cancel-qr" onClick={disconnect}>Cancelar conexão</button></div></div>}
    </div>
  );
}

type AuthUser = { id: string; name: string; email: string; role: 'admin' | 'supervisor' | 'agent'; active: boolean; kind?: 'user'; permissions?: string[]; mustChangePassword?: boolean };

export default function App() {
  const previewAuthDisabled = __CRM_DEV_AUTH_BYPASS__ || __CRM_VERCEL_PREVIEW__;
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  // O servidor diz se o login pede o código do app autenticador (CRM_OWNER_TOTP_SECRET).
  // 'unknown': a consulta falhou; o campo aparece como opcional em vez de sumir.
  const [codeMode, setCodeMode] = useState<CodeMode>('off');
  const codeField = loginCodeField(codeMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    const handleSessionExpired = () => setUser(null);
    window.addEventListener('crm:session-expired', handleSessionExpired);
    if (previewAuthDisabled) {
      setUser({ id: 'ai-studio-preview', name: 'Administrador (preview)', email: 'preview@local.test', role: 'admin', active: true });
      setChecking(false);
      return () => window.removeEventListener('crm:session-expired', handleSessionExpired);
    }
    fetch('/api/auth/options', { credentials: 'same-origin' })
      .then(async response => {
        if (!response.ok) throw new Error('options');
        setCodeMode((await response.json()).totp ? 'on' : 'off');
      })
      .catch(() => setCodeMode('unknown'));
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then(async response => response.ok ? (await response.json()).user as AuthUser : null)
      .then(setUser).catch(() => setUser(null)).finally(() => setChecking(false));
    return () => window.removeEventListener('crm:session-expired', handleSessionExpired);
  }, [previewAuthDisabled]);

  async function submitLogin(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(loginRequestBody({ email, password, code }))
      });
      const data = await response.json();
      if (!response.ok) { setCode(''); throw new Error(data.error || 'Não foi possível entrar.'); }
      const meResponse = await fetch('/api/auth/me', { credentials: 'same-origin' });
      const meData = await meResponse.json().catch(() => null);
      if (!meResponse.ok || !meData?.user) {
        throw new Error(meData?.error || 'Não foi possível validar a sessão após o login.');
      }
      setUser(meData.user as AuthUser);
    } catch (e) { setError(e instanceof Error ? e.message : 'Falha no login.'); }
    finally { setBusy(false); }
  }

  async function signOut() {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
    window.location.reload();
  }

  if (checking) return <div className="login-loading"><PulseLogo className="pl-logo-loading"/><span>Carregando PULSE CRM...</span></div>;
  if (!user) return (
    <div className="pl-page">
      <main className="pl-stagebox">
        <div className="pl-bg" aria-hidden="true">
          <svg className="pl-swoosh" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="pl-sw-a" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#FF8A3D" stopOpacity="0"/><stop offset=".35" stopColor="#FF8A3D" stopOpacity=".9"/><stop offset="1" stopColor="#FF8A3D" stopOpacity="0"/></linearGradient>
              <filter id="pl-sw-blur"><feGaussianBlur stdDeviation="2.5"/></filter>
            </defs>
            <path className="pl-sw-1" d="M-80 300 C 160 40, 420 -40, 760 -60" fill="none" stroke="url(#pl-sw-a)" strokeWidth="3" filter="url(#pl-sw-blur)"/>
            <path className="pl-sw-2" d="M620 900 C 900 640, 1260 560, 1700 520" fill="none" stroke="url(#pl-sw-a)" strokeWidth="3" filter="url(#pl-sw-blur)"/>
            <path className="pl-sw-3" d="M300 960 C 700 760, 1100 820, 1700 700" fill="none" stroke="url(#pl-sw-a)" strokeWidth="2" opacity=".6"/>
          </svg>
          <span className="pl-dots"/>
        </div>
        <LoginShowcase/>
        <section className="pl-panel">
          <form onSubmit={submitLogin} className="pl-card">
            <PulseLogo className="pl-card-logo"/>
            <h1>Entrar na plataforma</h1>
            <p className="pl-sub">Use seu usuário individual para acessar os atendimentos.</p>
            <label htmlFor="crm-email">E-mail</label>
            <div className="pl-field"><Mail size={20} aria-hidden="true"/><input id="crm-email" type="email" required autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} placeholder="voce@empresa.com"/></div>
            <label htmlFor="crm-password">Senha</label>
            <div className="pl-field"><Lock size={20} aria-hidden="true"/><input id="crm-password" type={showPassword ? 'text' : 'password'} required autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="••••••••"/><button type="button" className="pl-eye" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? 'Esconder senha' : 'Mostrar senha'} aria-pressed={showPassword}>{showPassword ? <EyeOff size={20}/> : <Eye size={20}/>}</button></div>
            {codeField.show && <>
              <label htmlFor="crm-totp">{codeField.label}</label>
              <div className="pl-field"><ShieldCheck size={20} aria-hidden="true"/><input id="crm-totp" className="login-code" type="text" required={codeField.required} inputMode="numeric" autoComplete="one-time-code" pattern={codeField.pattern} maxLength={6} placeholder="000000" value={code} onChange={e=>setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}/></div>
            </>}
            {error && <p role="alert" className="pl-error">{error}</p>}
            <button type="submit" disabled={busy} className="pl-submit">{busy?'Entrando...':<>Entrar <ArrowRight size={22} aria-hidden="true"/></>}</button>
            <small className="pl-foot"><ShieldCheck size={16} aria-hidden="true"/> Conexão protegida · cada acesso fica registrado na auditoria</small>
          </form>
        </section>
      </main>
      <div className="pl-scroll-track" aria-hidden="true"/>
    </div>
  );
  // F1.8 (ADR-002, PR 3): conta de usuário. Primeiro troca a senha temporária; depois aguarda
  // o PR 4 liberar os atendimentos (o servidor recusa os dados até lá).
  if (user.kind === 'user' && user.mustChangePassword) return <UserAccountGate user={user} onUserChange={setUser} onLogout={signOut}/>;
  return <CRMApp user={user} onLogout={signOut}/>;
}

const gateInput: React.CSSProperties = {width:'100%',boxSizing:'border-box',padding:13,borderRadius:9,border:'1px solid #40516b',background:'#0b1423',color:'#fff',marginBottom:16};

function UserAccountGate({ user, onUserChange, onLogout }: { user: AuthUser; onUserChange: (user: AuthUser) => void; onLogout: () => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setError('');
    if (newPassword !== confirmation) { setError('A confirmação não confere com a nova senha.'); return; }
    setBusy(true);
    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Não foi possível trocar a senha.');
      setCurrentPassword(''); setNewPassword(''); setConfirmation('');
      onUserChange(data.user as AuthUser);
    } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível trocar a senha.'); }
    finally { setBusy(false); }
  }

  return (
    <main style={{minHeight:'100vh',display:'grid',placeItems:'center',background:'radial-gradient(circle at top,#1d3b67,#0b1220 65%)',padding:24,color:'#fff'}}>
      <section style={{width:'100%',maxWidth:440,boxSizing:'border-box',background:'#111c2e',border:'1px solid #2b3b55',borderRadius:18,padding:32,boxShadow:'0 24px 80px #0006'}}>
        <div style={{display:'flex',alignItems:'center',gap:12,marginBottom:22}}><div style={{background:'#2458e6',borderRadius:12,padding:12}}><MessageCircle size={26}/></div><div><h1 style={{fontSize:23,margin:0}}>ConversaCRM</h1><small style={{color:'#9fb0c8'}}>{user.name}</small></div></div>
        {user.mustChangePassword ? (
          <form onSubmit={submit}>
            <h2 style={{fontSize:19,marginBottom:8}}>Crie a sua senha</h2>
            <p style={{color:'#9fb0c8',fontSize:14,marginBottom:20}}>Você entrou com uma senha temporária. Escolha uma senha pessoal com pelo menos 12 caracteres, que não seja comum nem contenha seu nome ou e-mail.</p>
            <label style={{display:'block',fontSize:13,marginBottom:7}}>Senha temporária</label>
            <input type="password" required autoComplete="current-password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)} style={gateInput}/>
            <label style={{display:'block',fontSize:13,marginBottom:7}}>Nova senha</label>
            <input type="password" required minLength={12} autoComplete="new-password" value={newPassword} onChange={e=>setNewPassword(e.target.value)} style={gateInput}/>
            <label style={{display:'block',fontSize:13,marginBottom:7}}>Repita a nova senha</label>
            <input type="password" required minLength={12} autoComplete="new-password" value={confirmation} onChange={e=>setConfirmation(e.target.value)} style={gateInput}/>
            {error && <p role="alert" style={{color:'#ff8c8c',fontSize:13}}>{error}</p>}
            <button type="submit" disabled={busy} style={{width:'100%',padding:14,border:0,borderRadius:9,background:'#2458e6',color:'#fff',fontWeight:700,cursor:'pointer'}}>{busy ? 'Salvando...' : 'Salvar nova senha'}</button>
          </form>
        ) : (
          <div>
            <h2 style={{fontSize:19,marginBottom:8}}>Conta pronta</h2>
            <p style={{color:'#9fb0c8',fontSize:14,marginBottom:20}}>Sua senha está definida. O acesso aos atendimentos será liberado pelo administrador na próxima etapa do sistema.</p>
          </div>
        )}
        <button type="button" onClick={onLogout} style={{width:'100%',marginTop:14,padding:12,border:'1px solid #40516b',borderRadius:9,background:'transparent',color:'#fff',cursor:'pointer'}}>Sair</button>
      </section>
    </main>
  );
}
