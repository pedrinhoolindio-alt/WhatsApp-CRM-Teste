import './src/ops/safe-console.js'; // F1.7: logs seguros (src/ops/safe-log.ts), antes de qualquer outro módulo.
import express from 'express';
import cors from 'cors';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import baileysDefault, {
  makeWASocket as baileysMakeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  downloadMediaMessage
} from '@whiskeysockets/baileys';
import P from 'pino';
import QRCode from 'qrcode';
import { createServer as createViteServer } from 'vite';
import { readStorageConfig, describeStorageConfig } from './src/storage/config.js';
import { createStorageRuntime } from './src/storage/bootstrap.js';
import { storageStatusHandler } from './src/storage/status-route.js';
import { initialRestoreStatus, mergeRestoredHistory, restoreMissingAssignments, readHistoryFromSpreadsheets, runStartupRestore, type RestoreResult } from './src/storage/spreadsheet-restore.js';
import { readAllowedOrigins, isAllowedOrigin, originGuard, securityHeaders } from './src/security/http-security.js';
import { restrictTree, whatsappStatusHandler, emitToAdmins, sanitizeExternalError } from './src/whatsapp/hardening.js';
import type { MirrorSnapshot } from './src/storage/spreadsheet-mirror.js';
import type { StoredMediaAttachment, StoredMessage, StoredConversation, AssignmentRecord, StoredContact } from './src/crm/types.js';
import { conversationRoutes } from './src/crm/routes/conversations.js';
import { mediaRoutes } from './src/crm/routes/media.js';
import { contactRoutes } from './src/crm/routes/contacts.js';
import { messageRoutes } from './src/crm/routes/messages.js';
import { loadAssignmentsFile, saveAssignmentsFile, loadContactsFile, persistContactsFile, upsertContactIn, loadMediaIndexFile, persistMediaIndexFile, writeJsonAtomically } from './src/crm/stores.js';
import { createRecipientResolver } from './src/whatsapp/recipient.js';
import { createIncomingHandlers } from './src/whatsapp/incoming.js';
import { persistOrRevert, publicErrorMessage, StoreUnavailableError } from './src/crm/durable.js';
import { readyHandler, healthDetailsHandler } from './src/ops/health.js';
import { auditMediaStore, describeMediaAudit, unreferencedMedia, ensureMediaDirPrivate, type MediaAuditReport } from './src/crm/media-integrity.js';
import { createOutgoingMediaRegistry } from './src/crm/outgoing-media.js';
import { createConversationAliases } from './src/whatsapp/conversation-identity.js';
import { SessionLockedError, SESSION_LOCK_HEARTBEAT_MS } from './src/whatsapp/session-lock.js';
import { readReconnectDelays } from './src/whatsapp/reconnect.js';
import { createLineSession, type LineSession } from './src/whatsapp/line-session.js';
import { LinesStore, lineAuthDir, cleanLineName, DEFAULT_LINE_ID, DEFAULT_COMPANY_ID, MAX_LINES, type WhatsAppLine } from './src/whatsapp/lines.js';
import { syncWhatsAppContacts as syncContacts, clearOwnWhatsAppName, handleMessageStatusUpdates } from './src/whatsapp/contact-sync.js';
import { msgRetryCounterCache, cacheMessageForRetry, getCachedMessageForRetry } from './src/whatsapp/retry-cache.js';
import { formatTime, isOwnChat, toPublicMediaAttachment } from './src/whatsapp/messages.js';
import { takeEarlyStatus } from './src/whatsapp/early-status.js';
import { fillGreetingGender } from './src/crm/name-gender.js';
import { EMPTY_KNOWLEDGE, knowledgeForPrompt, normalizeKnowledge, type KnowledgeBase } from './src/crm/knowledge.js';
import { EMPTY_MENU, decideMenuReply, menuText, normalizeMenu, type MenuSession, type ServiceMenu } from './src/crm/service-menu.js';
import { publicWhatsAppError, WHATSAPP_PUBLIC_ERRORS } from './src/whatsapp/public-error.js';
import { assertOwnerAuthForStartup, authOptions, authenticateRequest, authenticateSocket, socketSessionUser, login as loginUser, logout as logoutUser, whoAmI, createUser, ownerUser, currentUser, verifyOwnerReauth, verifyAdminReauth, isGeneralAdmin, changePassword, configureUserAccounts, companyScopeOf, setOwnerCompany, revokeUserSessions, unlockAccount, type CrmUser } from './src/auth.js';
import { UsersStore } from './src/accounts/users-store.js';
import { accountRoutes } from './src/accounts/routes.js';
import { companyRoutes } from './src/accounts/companies-routes.js';
import { CompaniesStore } from './src/accounts/companies-store.js';
import { companyOfId, jidOf, scopedId } from './src/crm/company-scope.js';
import { companySetting } from './src/crm/company-settings.js';
import { AuditLog } from './src/ops/audit-log.js';
import { auditDenied, beginAudit } from './src/crm/audited.js';
import { auditRoutes } from './src/ops/audit-routes.js';
import { kanbanMigrationRoutes } from './src/crm/routes/kanban-migration.js';
import { SettingsStore, settingsRoutes } from './src/crm/routes/settings.js';
import { DealsStore, dealRoutes } from './src/crm/routes/deals.js';
import { dealCompany, validateNewDeal } from './src/domain/deals.js';
import { randomBytes } from 'node:crypto';
import { ActivitiesStore, activityRoutes } from './src/crm/routes/activities.js';
import { actorOf, createConversationAccess } from './src/crm/access.js';
import { canViewReports, has } from './src/domain/access-contract.js';
import { canAssign, canViewAllContacts } from './src/domain/access-contract.js';
import { sameClient } from './src/domain/activities.js';
import { appendServiceEvent, claimForReply, createQueuedAssignment, needsReopen, reopenClosedAssignment, recordCustomerMessage as withCustomerMessage, recordReply as withReply } from './src/domain/service-timeline.js';
import { calculateSlaAlerts, calculateConversationClock, firstReplyOf, tmaSecondsOf } from './src/domain/sla-engine.js';
import { visibleSlaAlerts } from './src/crm/sla-audience.js';
import { readAiConfig } from './src/ai/config.js';
import { isWhatsAppHomologationMode, canStartWhatsApp, canResumeWhatsAppSession } from './src/whatsapp/homologation.js';
import { createCopilotService } from './src/ai/service.js';
import { INGRESSO_LABEL, MOTIVO_LABEL, SDR_HANDOFF_TEXT, applyIntent, askSdr, emptySdrState, sdrContext, sdrStateFor, sdrMessages, updateSdrState, type SdrDecision, type SdrState } from './src/ai/sdr.js';
import { createOllamaProvider } from './src/ai/providers/ollama.js';
import { createGeminiProvider } from './src/ai/providers/gemini.js';
import { copilotRoutes } from './src/ai/routes.js';
import { createLiveCopilot } from './src/ai/live.js';

// S2/S8: tudo que o servidor cria (data/, anexos, sessão do WhatsApp) nasce legível só pelo
// usuário do serviço: arquivos 0600 e pastas 0700.
process.umask(0o077);

const makeWASocket: typeof baileysMakeWASocket =
  typeof baileysMakeWASocket === 'function'
    ? baileysMakeWASocket
    : typeof baileysDefault === 'function'
      ? baileysDefault
      : (baileysDefault as any)?.default || (baileysDefault as any)?.makeWASocket;

const baileysLogger = P({ level: 'silent' });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
// F1.3 (R9/S6): nenhuma origem externa liberada por padrão; extras só por CRM_ALLOWED_ORIGINS.
const ALLOWED_ORIGINS = readAllowedOrigins();
const io = new Server(server, {
  cors: { origin: [...ALLOWED_ORIGINS], credentials: true },
  // WebSocket não passa por CORS: a origem é conferida aqui, antes de qualquer autenticação.
  allowRequest: (req, callback) => callback(null, isAllowedOrigin(req.headers.origin, req, ALLOWED_ORIGINS))
});

// Atrás de proxy reverso, CRM_TRUST_PROXY = número de proxies confiáveis na frente do servidor
// (ex.: 1). Vazio/0 = conexão direta: o X-Forwarded-For é ignorado e não pode ser forjado.
const TRUST_PROXY_HOPS = Number(process.env.CRM_TRUST_PROXY || 0);
if (!Number.isInteger(TRUST_PROXY_HOPS) || TRUST_PROXY_HOPS < 0 || TRUST_PROXY_HOPS > 5) {
  throw new Error('CRM_TRUST_PROXY deve ser um número inteiro de 0 a 5.');
}
if (TRUST_PROXY_HOPS > 0) app.set('trust proxy', TRUST_PROXY_HOPS);
app.use(securityHeaders(process.env.NODE_ENV === 'production'));
app.use(cors({ origin: (origin, callback) => callback(null, Boolean(origin && ALLOWED_ORIGINS.has(origin))), credentials: true }));
app.use('/api', originGuard(ALLOWED_ORIGINS));
app.use(express.json({ limit: '1mb' }));

// F1.6: se uma gravação falhar e a memória não puder ser recarregada do disco, os dados em
// memória deixam de ser confiáveis. A partir daí toda a API responde 503 e o processo encerra
// para que o supervisor reinicie (a partida recarrega do disco ou para se o arquivo estiver ruim).
let storesUnavailable = false;
function failClosedStores(error: StoreUnavailableError) {
  if (storesUnavailable) return;
  storesUnavailable = true;
  console.error(`[CRM][${error.store}] Armazenamento local indisponível; encerrando para reinício.`);
  // Pequena espera para a resposta em andamento sair antes do encerramento.
  setTimeout(() => process.exit(1), 1000);
}
app.use('/api', (_req, res, next) => {
  if (!storesUnavailable) return next();
  res.status(503).json({ error: 'Armazenamento local indisponível. O CRM será reiniciado; tente novamente em instantes.' });
});

// O bypass nunca é inferido de NODE_ENV: exige opt-in explícito e é proibido em produção.
const AUTH_DISABLED = process.env.NODE_ENV === 'development' && process.env.CRM_DEV_AUTH_BYPASS === 'true';
const HOMOLOGATION_MODE = isWhatsAppHomologationMode(process.env);
if (HOMOLOGATION_MODE && process.env.NODE_ENV !== 'production') {
  console.warn('[CRM] CRM_HOMOLOGATION_MODE ativo: WhatsApp permanece bloqueado e a autenticação real continua obrigatória.');
}
if (process.env.CRM_DEV_AUTH_BYPASS === 'true' && process.env.NODE_ENV === 'production') {
  throw new Error('CRM_DEV_AUTH_BYPASS=true não é permitido com NODE_ENV=production.');
}
// Acesso exclusivo do proprietário (Issue #51): em produção, sem credencial válida o servidor não sobe.
if (!AUTH_DISABLED) {
  assertOwnerAuthForStartup(process.env, {
    totpStateFile: path.join(process.env.CRM_DATA_DIR || path.join(__dirname, 'data'), 'owner-totp.json')
  });
}
const PREVIEW_USER: CrmUser = { id: 'ai-studio-preview', name: 'Administrador (preview)', email: 'preview@local.test', role: 'admin', active: true };
const requireAuth: express.RequestHandler = AUTH_DISABLED
  ? (req, _res, next) => { (req as any).crmUser = PREVIEW_USER; next(); }
  : authenticateRequest;

// Rotas públicas de autenticação. Todo o restante da API exige sessão válida.
app.get('/api/auth/options', authOptions);
app.post('/api/auth/login', loginUser);
app.post('/api/auth/logout', (req, res) => { res.on('finish', () => revalidateSockets()); return logoutUser(req, res); });
app.post('/api/auth/change-password', (req, res) => { if (AUTH_DISABLED) return res.status(400).json({ error: 'Indisponível no modo de pré-visualização.' }); res.on('finish', () => revalidateSockets()); return changePassword(req, res); });
// Multiempresa: o administrador geral escolhe a empresa em uso (tudo o que ele vê passa a ser dela).
app.post('/api/auth/company', requireAuth, (req, res) => {
  const user = currentUser(req);
  if (!user || user.kind === 'user' || user.role !== 'admin') return res.status(403).json({ error: 'Só o administrador geral troca de empresa.' });
  const companyId = typeof req.body?.companyId === 'string' ? req.body.companyId : '';
  const company = companiesStore.get(companyId);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  if (!AUTH_DISABLED && !setOwnerCompany(req, company.id)) return res.status(401).json({ error: 'Sessão expirada.' });
  revalidateSockets();
  emitConversationHistory();
  return res.json({ company: { id: company.id, name: company.name, active: company.active } });
});
app.get('/api/auth/me', (req, res, next) => AUTH_DISABLED ? res.json({ user: PREVIEW_USER }) : whoAmI(req, res));
app.post('/api/users', requireAuth, createUser);
app.use('/api', (req, res, next) => {
  if (req.path === '/health' || req.path === '/health/ready' || req.path.startsWith('/auth/')) return next();
  return requireAuth(req, res, next);
});


const PORT = Number(process.env.PORT || 3000);
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || path.join(__dirname, '.baileys_auth');

// S2/S8: pastas de dados e da sessão do WhatsApp fechadas (0700) já na partida, inclusive as
// que já existiam com permissão aberta, inclusive subpastas; arquivos passam a 0600.
{
  const dataDir = process.env.CRM_DATA_DIR || path.join(__dirname, 'data');
  for (const dir of [dataDir, process.env.CRM_MEDIA_DIR || path.join(dataDir, 'media'), AUTH_DIR]) restrictTree(dir);
}

// Sessões do WhatsApp: uma por número (src/whatsapp/line-session.ts), criadas mais abaixo.
const RECONNECT_DELAYS_MS = readReconnectDelays(process.env.WHATSAPP_RECONNECT_DELAYS_MS);
const SESSION_LOCK_RENEW_MS = (() => {
  const value = Number(process.env.WHATSAPP_SESSION_LOCK_HEARTBEAT_MS);
  return Number.isInteger(value) && value >= 50 && value <= SESSION_LOCK_HEARTBEAT_MS ? value : SESSION_LOCK_HEARTBEAT_MS;
})();

const conversations = new Map<string, StoredConversation>();
const ASSIGNMENTS_FILE = path.join(process.env.CRM_DATA_DIR || path.join(__dirname, 'data'), 'conversation-assignments.json');
const assignments = new Map<string, AssignmentRecord>();
function loadAssignments() { loadAssignmentsFile(ASSIGNMENTS_FILE, assignments); }
function saveAssignments() {
  persistOrRevert(
    () => saveAssignmentsFile(ASSIGNMENTS_FILE, assignments),
    () => { assignments.clear(); loadAssignments(); },
    'assignments',
    failClosedStores
  );
}
function withAssignment(conversation: StoredConversation): StoredConversation {
  const a = assignments.get(conversation.id);
  return { ...conversation, assignedTo: a?.assignedTo ?? null, assignedName: a?.assignedName ?? null, assignedAt: a?.assignedAt ?? null, status: a?.status ?? 'queue', statusVersion: a?.statusVersion ?? 0, statusChangedAt: a?.statusChangedAt ?? null, observations: a?.observations ?? '', heat: a?.heat ?? null, heatReason: a?.heatReason ?? '', stagePoint: a?.stagePoint ?? '' } as StoredConversation;
}
// F1.8 (ADR-002, PR 4): visibilidade pelo contrato de permissões (src/crm/access.ts).
// Conversa completa = histórico, contato e anexos; prévia da fila = sem texto nem telefone.
// Ativo: conversa iniciada pelo CRM fica com quem iniciou (em atendimento), fora da fila.
// Na fila (Aquário) ficam só as de receptivo. Conversa que já tem responsável não muda.
function assignToStarter(conversationId: string, user: { id: string; name: string }) {
  const previous = assignments.get(conversationId);
  const at = new Date().toISOString();
  if (previous?.status === 'closed') {
    // "Nova conversa" com um cliente de atendimento finalizado: é uma reabertura explícita.
    // Novo ciclo com quem iniciou (evento claimed); o motivo do encerramento anterior sai.
    const { closeReason: _reason, closeNote: _note, ...rest } = previous;
    assignments.set(conversationId, appendServiceEvent({
      ...rest,
      assignedTo: user.id, assignedName: user.name, assignedAt: at, status: 'in_progress',
      statusVersion: (previous.statusVersion ?? 0) + 1, statusChangedAt: at
    }, { type: 'claimed', at, actorId: user.id, assignedTo: user.id }));
    saveAssignments();
    ensureDealForConversation(conversationId, user.id);
    return;
  }
  if (previous?.assignedTo) return;
  assignments.set(conversationId, {
    ...(previous ?? {}),
    assignedTo: user.id, assignedName: user.name, assignedAt: at, status: 'in_progress',
    statusVersion: (previous?.statusVersion ?? 0) + 1, statusChangedAt: at
  });
  saveAssignments();  ensureDealForConversation(conversationId, user.id);
}
const conversationAccess = createConversationAccess({ conversations, assignments, withAssignment });
function canViewConversation(user: CrmUser, conversation: StoredConversation) { return conversationAccess.canView(user, conversation); }
function visibleConversations(user: CrmUser) { return conversationAccess.visible(user); }
/** Eventos de conversa só para quem a vê por completo (shouldDeliverConversationEvent). */
/** Guarda na conversa uma mensagem que o próprio CRM enviou, sem depender do eco do WhatsApp
 * (o eco às vezes não chega). Se o eco chegar depois, ele encontra o mesmo id e é ignorado. */
function storeSentMessage(conversationId: string, id: string, text: string) {
  const conversation = conversations.get(conversationId);
  if (!conversation || !id || conversation.messages.some(saved => saved.id === id)) return;
  const now = Date.now();
  const message = { id, fromMe: true, text, time: formatTime(now), at: new Date(now).toISOString(), deliveryStatus: 'sent' as any };
  conversation.messages.push(message);
  conversation.lastMessage = text;
  conversation.time = message.time;
  emitConversationEvent('whatsapp:message', { chatId: conversationId, phone: conversation.phone, name: conversation.name, ...message }, conversationId);
  const early = takeEarlyStatus(id);
  if (early) {
    message.deliveryStatus = early.statusName as any;
    emitConversationEvent('whatsapp:message-status', { id, statusName: early.statusName, errorCode: early.errorCode }, conversationId);
  }
}

function emitConversationEvent(event: string, payload: any, chatId: string) {
  const conversation = conversations.get(chatId); if (!conversation) return;
  // Mensagem nova vai para o disco antes de aparecer na tela de alguém.
  if (event === 'whatsapp:message') persistConversationsNow();
  for (const client of io.sockets.sockets.values()) {
    const user = client.data.crmUser as CrmUser | undefined;
    if (!user) continue;
    const level = conversationAccess.access(user, conversation);
    if (level === 'full') client.emit(event, payload);
    // Quem vê a fila só em prévia recebe a lista nova (sem o conteúdo da mensagem).
    else if (level === 'preview' && event === 'whatsapp:message') client.emit('whatsapp:history', visibleConversations(user));
  }
}
function emitAdminEvent(event: string, payload?: any) {
  emitToAdmins(io.sockets.sockets.values(), event, payload);
}
function emitConversationHistory() {
  for (const client of io.sockets.sockets.values()) { const user = client.data.crmUser as CrmUser | undefined; if (user) client.emit('whatsapp:history', visibleConversations(user)); }
}
function loadAssignmentsOnce() { loadAssignments(); }
loadAssignmentsOnce();


const DATA_DIR = process.env.CRM_DATA_DIR || path.join(__dirname, 'data');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
// Conversas e mensagens em disco (modo arquivos locais). Sem isto, cada reinício do CRM
// esvaziava a Caixa de entrada: os atendimentos continuavam atribuídos, mas a conversa sumia
// da tela até o cliente mandar outra mensagem.
const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');
// Multiempresa (src/crm/company-settings.ts): cada empresa tem a sua boas-vindas, menu, base de
// conhecimento/produtos e espera pelo cliente. Empresa 1 = os arquivos de sempre em data/.
// Aguardando cliente: depois de X minutos sem o cliente responder, lembrete de follow-up; depois
// de Y minutos, o CRM sugere encerrar como "Sem resposta do cliente" (nunca encerra sozinho).
const customerWaitOf = companySetting({
  dataDir: DATA_DIR, fileName: 'customer-wait.json', label: 'espera-cliente',
  fallback: () => ({ followUpMinutes: 120, closeMinutes: 1440 }),
  read: raw => {
    const w = raw as any;
    if (!Number.isInteger(w?.followUpMinutes) || !Number.isInteger(w?.closeMinutes)) throw new Error('formato');
    return { followUpMinutes: w.followUpMinutes as number, closeMinutes: w.closeMinutes as number };
  }
});
const knowledgeOf = companySetting<KnowledgeBase>({
  dataDir: DATA_DIR, fileName: 'knowledge.json', label: 'conhecimento',
  fallback: () => normalizeKnowledge(EMPTY_KNOWLEDGE), read: raw => normalizeKnowledge(raw)
});
type WelcomeSettings = { enabled: boolean; text: string };
// Mensagem automática de boas-vindas (Configurações). Texto e liga/desliga em welcome.json.
const welcomeOf = companySetting<WelcomeSettings>({
  dataDir: DATA_DIR, fileName: 'welcome.json', label: 'boas-vindas',
  fallback: () => ({ enabled: false, text: 'Olá! Seja bem-vindo(a) ao atendimento. Em instantes um de nossos atendentes vai falar com você.' }),
  read: raw => {
    const w = raw as any;
    if (typeof w?.text !== 'string') throw new Error('formato');
    return { enabled: w.enabled === true, text: w.text.slice(0, 1000) };
  }
});
// Menu de atendimento (opções numeradas) que vai junto com a boas-vindas. service-menu.json.
const serviceMenuOf = companySetting<ServiceMenu>({
  dataDir: DATA_DIR, fileName: 'service-menu.json', label: 'menu',
  fallback: () => normalizeMenu(EMPTY_MENU), read: raw => normalizeMenu(raw)
});
// Atendimentos em que o menu está respondendo. Só em memória: depois de um reinício o menu
// fica quieto nos atendimentos abertos e o atendente segue normalmente.
const menuSessions = new Map<string, MenuSession>();
try {
  if (fs.existsSync(CONVERSATIONS_FILE)) {
    const saved = JSON.parse(fs.readFileSync(CONVERSATIONS_FILE, 'utf8')) as StoredConversation[];
    if (Array.isArray(saved)) for (const item of saved) if (item?.id && !conversations.has(item.id)) conversations.set(item.id, { ...item, messages: Array.isArray(item.messages) ? item.messages : [] });
    console.log(`[CRM] ${conversations.size} conversa(s) restaurada(s) do disco.`);
  }
} catch (error) { console.error('[CRM] Falha ao ler conversas salvas; seguindo sem elas.', error); }
// Partida: atendimento encerrado em que o cliente escreveu depois (e ninguém respondeu ainda,
// nem pelo celular) volta para a fila. Cobre mensagens que chegaram com o CRM fora do ar.
{
  let reopened = 0;
  for (const [conversationId, record] of assignments) {
    const customerAt = record.lastCustomerMessageAt;
    const last = conversations.get(conversationId)?.messages.at(-1);
    if (!customerAt || !last || last.fromMe || !needsReopen(record, customerAt)) continue;
    assignments.set(conversationId, reopenClosedAssignment(record, customerAt));
    reopened += 1;
  }
  if (reopened) {
    try { saveAssignments(); console.log(`[CRM][fila] ${reopened} atendimento(s) encerrado(s) com mensagem nova do cliente voltaram para a fila.`); }
    catch { console.error('[CRM][fila] Falha ao gravar a volta para a fila.'); }
  }
}
let lastSavedConversations = '';
/** Grava conversations.json se algo mudou desde a última gravação. */
function persistConversationsNow() {
  try {
    const snapshot = JSON.stringify([...conversations.values()]);
    if (snapshot === lastSavedConversations) return;
    writeJsonAtomically(CONVERSATIONS_FILE, JSON.parse(snapshot));
    lastSavedConversations = snapshot;
  } catch (error) { console.error('[CRM] Falha ao salvar conversas.', error); }
}
// Rede de segurança para mudanças menores (nome, não lidas, status de entrega, anexo baixado).
// Mensagem nova (recebida ou enviada) é gravada na hora em emitConversationEvent: uma queda
// logo depois não pode apagar uma mensagem que a tela já mostrou (QA do PR 152, cenário 13b).
setInterval(persistConversationsNow, 3000).unref();
const MEDIA_DIR = process.env.CRM_MEDIA_DIR || path.join(DATA_DIR, 'media');
const MEDIA_INDEX_FILE = path.join(DATA_DIR, 'media-index.json');
const configuredMediaLimitMb = Number(process.env.WHATSAPP_MAX_INCOMING_MEDIA_MB || 50);
const MAX_INCOMING_MEDIA_BYTES = Math.min(200, Math.max(1, Number.isFinite(configuredMediaLimitMb) ? configuredMediaLimitMb : 50)) * 1024 * 1024;
const contacts = new Map<string, StoredContact>();
const mediaFiles = new Map<string, StoredMediaAttachment>();
const processingIncomingMessageIds = new Set<string>();

function persistContacts() {
  persistOrRevert(
    () => persistContactsFile(CONTACTS_FILE, contacts),
    () => { contacts.clear(); loadContactsFile(CONTACTS_FILE, contacts); },
    'contacts',
    failClosedStores
  );
}

function upsertContact(input: { jid: string; phone?: string; whatsappName?: string }) {
  const contact = upsertContactIn(contacts, input);
  persistContacts();
  return contact;
}

loadContactsFile(CONTACTS_FILE, contacts);

function persistMediaIndex() { persistMediaIndexFile(MEDIA_INDEX_FILE, mediaFiles); }

// F1.7: pasta de anexos só do usuário do processo (0700). Se não der para garantir, não sobe.
try {
  if (ensureMediaDirPrivate(MEDIA_DIR)) console.warn('[CRM][media] Permissão da pasta de anexos restringida para 0700.');
} catch (error) {
  console.error('[CRM][media]', (error as Error).message);
  process.exit(1);
}

loadMediaIndexFile(MEDIA_INDEX_FILE, MEDIA_DIR, mediaFiles);

// F1.6: auditoria dos anexos na partida, em segundo plano (não atrasa a subida). Anexos antigos
// ganham hash; ausentes e corrompidos ficam no relatório de /api/storage/status.
let mediaAudit: MediaAuditReport | null = null;
const mediaAuditDone = auditMediaStore(MEDIA_DIR, mediaFiles).then(({ report, hashes }) => {
  const filled: StoredMediaAttachment[] = [];
  for (const [id, sha256] of hashes) {
    const media = mediaFiles.get(id);
    if (media && !media.sha256) { media.sha256 = sha256; filled.push(media); }
  }
  if (filled.length) {
    try {
      persistMediaIndex();
      report.hashed = filled.length;
    } catch (error) {
      for (const media of filled) delete media.sha256;
      console.error('[CRM][media] Não foi possível gravar o hash dos anexos antigos:', (error as Error)?.message);
    }
  }
  mediaAudit = report;
  const summary = describeMediaAudit(report);
  if (report.missing.length || report.corrupt.length) console.error('[CRM][media] Auditoria encontrou anexos com problema:', summary);
  else console.log('[CRM][media] Auditoria de anexos concluída:', summary);
}).catch(error => console.error('[CRM][media] Auditoria de anexos falhou:', (error as Error)?.message));
// F1.7: anexos enviados pelo CRM, para o eco da própria mensagem não baixar uma segunda cópia.
const outgoingMedia = createOutgoingMediaRegistry();
// F1.7: outros endereços (número/LID) de cada conversa, compartilhados por recebimento e envio.
const conversationAliases = createConversationAliases();

// Cópia para as planilhas do OneDrive (só com CRM_STORAGE_BACKEND=planilhas).
// Os arquivos locais continuam sendo a fonte principal nesta etapa; o espelho lê este
// retrato periodicamente e grava em segundo plano o que mudou.
function storageSnapshot(): MirrorSnapshot {
  return {
    contacts: [...contacts.values()].map(c => ({ id: c.id, jid: c.jid, phone: c.phone, whatsappName: c.whatsappName, crmName: c.crmName, updatedAt: c.updatedAt })),
    conversations: [...conversations.values()].map(withAssignment).map(c => ({
      id: c.id, name: c.name, phone: c.phone, lastMessage: c.lastMessage, status: c.status ?? 'queue',
      assignedTo: c.assignedTo ?? null, assignedName: c.assignedName ?? null, assignedAt: c.assignedAt ?? null,
      messages: c.messages.map(m => ({ id: m.id, fromMe: m.fromMe, text: m.text, attachmentId: m.attachment?.id ?? null, at: m.at ?? null }))
    })),
    attachments: [...mediaFiles.values()].map(m => ({ id: m.id, kind: m.kind, originalName: m.originalName, mimetype: m.mimetype, filePath: path.join(MEDIA_DIR, m.storageName), ...(m.sha256 ? { sha256: m.sha256 } : {}) }))
  };
}
const storageConfig = readStorageConfig();
console.log('[CRM] ' + describeStorageConfig(storageConfig));
const storage = createStorageRuntime(storageConfig, { dataDir: DATA_DIR, snapshot: storageSnapshot });

// Leitura do histórico das planilhas na partida (P-B). Conversas e mensagens continuam em
// memória; a planilha só devolve o que existia antes de reiniciar.
const restoreStatus = initialRestoreStatus(Boolean(storage.repositories));

function timeFromIso(iso: string) {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? formatTime(at) : '';
}

// F1.7: o histórico lido das planilhas só é completo longe do limite de linhas do fluxo.
let restoredNearRowLimit = false;

function applyRestoredHistory(result: RestoreResult) {
  restoredNearRowLimit = result.nearRowLimit;
  // Atribuição/status só vêm da planilha se o arquivo local não tiver nada para a conversa
  // (ex.: pasta de dados perdida). O arquivo local continua mandando quando existe.
  const assignmentsChanged = restoreMissingAssignments(assignments, result.conversations) > 0;
  if (assignmentsChanged) saveAssignments();
  const applied = mergeRestoredHistory<StoredMessage, StoredConversation>(
    conversations,
    result.conversations,
    (c, messages) => ({ id: c.id, name: c.name, phone: c.phone, lastMessage: c.lastMessage, time: timeFromIso(c.lastActivityAt), unread: 0, messages }),
    m => {
      const media = m.attachmentId ? mediaFiles.get(m.attachmentId) : undefined;
      const at = Number.isFinite(Date.parse(m.createdAt)) ? new Date(m.createdAt).toISOString() : undefined;
      return { id: m.id, fromMe: m.fromMe, text: m.text, time: timeFromIso(m.createdAt), ...(at ? { at } : {}), ...(media ? { attachment: toPublicMediaAttachment(media) } : {}) };
    },
    m => m.at
  );
  if (applied.conversationsAdded || applied.messagesAdded || assignmentsChanged) emitConversationHistory();
  return applied;
}

/** Estado geral dos números; com empresa, só dos números dela (o que a equipe dela vê no topo). */
function whatsappSummary(companyId?: string) {
  const states = [...lineSessions.entries()].filter(([lineId]) => !companyId || lineCompany(lineId) === companyId).map(([, session]) => session.state());
  const connected = states.some(state => state.connected);
  const connecting = !connected && states.some(state => state.connecting);
  return { connected, connecting, status: connected ? 'connected' : connecting ? 'connecting' : 'disconnected' };
}
function emitStatus() {
  for (const client of io.sockets.sockets.values()) client.emit('whatsapp:status', statusFor(client.data.crmUser as CrmUser | undefined));
  for (const client of io.sockets.sockets.values()) {
    const user = client.data.crmUser as CrmUser | undefined;
    if (user?.role === 'admin') client.emit('whatsapp:lines', linesFor(user));
  }
}

const resolveRecipientJidFromPhone = createRecipientResolver({ socket: () => anyConnectedSocket(), connected: () => anyConnectedSocket() !== null });

let liveCopilot: ReturnType<typeof createLiveCopilot> | null = null;
const { processIncomingMessage } = createIncomingHandlers({
  mediaDir: MEDIA_DIR, maxIncomingMediaBytes: MAX_INCOMING_MEDIA_BYTES, mediaFiles, persistMediaIndex, conversations,
  processingIncomingMessageIds, upsertContact, emitConversationEvent, downloadMediaMessage, baileysLogger, outgoingMedia, conversationAliases,
  recordQueueEntry: (conversationId, at, contactName, existingConversation) => {
    const current = assignments.get(conversationId);
    if (needsReopen(current, at)) {
      // Cliente voltou depois do encerramento: novo atendimento na fila, com boas-vindas.
      assignments.set(conversationId, reopenClosedAssignment(current!, at));
      saveAssignments();
      console.log('[CRM][fila] Cliente voltou a escrever depois do encerramento: novo atendimento na fila.');
      startMenuSession(conversationId, at);
      void sendWelcome(conversationId, at, contactName);
      return;
    }
    // Só cria o marco inicial. Histórico antigo sem timestamp não recebe horário inventado.
    if (current || existingConversation) return;
    assignments.set(conversationId, createQueuedAssignment(at));
    saveAssignments();
    // Novo atendimento receptivo: boas-vindas automáticas, uma vez só. O marco acima já está
    // gravado em disco, então um reinício não manda de novo para o mesmo atendimento.
    startMenuSession(conversationId, at);
    void sendWelcome(conversationId, at, contactName);
  },
  onCustomerText: (conversationId, text) => { liveCopilot?.push(conversationId, text); void answerMenu(conversationId, text); },
  recordCustomerMessage: (conversationId, at) => {
    const record = assignments.get(conversationId) ?? createQueuedAssignment(at);
    assignments.set(conversationId, withCustomerMessage(record, at));
    try { saveAssignments(); }
    catch { console.error('[CRM][sla] Falha ao gravar o horário da mensagem do cliente.'); }
  }
});

async function getBaileysVersion(): Promise<[number, number, number]> {
  try {
    const result = await fetchLatestBaileysVersion();
    return result.version;
  } catch (error) {
    console.warn('Não foi possível consultar a versão mais recente do WhatsApp Web; usando fallback.', error);
    return [2, 3000, 1043857760];
  }
}

// Vários números de WhatsApp (src/whatsapp/lines.ts): cada número tem a própria sessão, liga e
// desliga sozinho. Sem data/whatsapp-lines.json existe só o "principal", com a pasta de sempre.
// Multiempresa (etapa 2, src/accounts/companies-store.ts): sem data/companies.json existe só a
// empresa 1, dona de tudo o que o CRM já tinha. Arquivo inválido: o CRM não sobe.
const companiesStore = new CompaniesStore(path.join(DATA_DIR, 'companies.json'));
const linesStore = new LinesStore(path.join(DATA_DIR, 'whatsapp-lines.json'));
const lineSessions = new Map<string, LineSession>();
/** Empresa dona do número (sem o número cadastrado: empresa 1). */
function lineCompany(lineId: string): string {
  return linesStore.get(lineId)?.companyId ?? DEFAULT_COMPANY_ID;
}

function lineSession(lineId: string): LineSession {
  const existing = lineSessions.get(lineId);
  if (existing) return existing;
  const authDir = lineAuthDir(AUTH_DIR, lineId);
  const session = createLineSession({
    lineId,
    authDir,
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason: DisconnectReason as any,
    getBaileysVersion,
    qrToDataUrl: qr => QRCode.toDataURL(qr),
    socketConfig: {
      logger: baileysLogger,
      printQRInTerminal: false,
      browser: ['Conversa CRM', 'Chrome', '1.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false,
      msgRetryCounterCache,
      maxMsgRetryCount: 5,
      enableRecentMessageCache: true,
      enableAutoSessionRecreation: true,
      getMessage: async (key: any) => getCachedMessageForRetry(key)
    },
    canStart: () => canStartWhatsApp(process.env),
    reconnectDelays: RECONNECT_DELAYS_MS,
    lockRenewMs: SESSION_LOCK_RENEW_MS,
    onSocketCreated: (socket, state) => {
      const companyId = lineCompany(lineId);
      // F1.6: falha ao gravar contatos não pode derrubar o tratamento de eventos do Baileys.
      const syncWhatsAppContacts = (items: any[]) => {
        try { syncContacts(items, { contacts, conversations, persistContacts, emitConversationEvent, companyId }); }
        catch (error) { console.error('[CRM][contacts] Falha ao gravar contatos sincronizados do WhatsApp:', publicErrorMessage(error, 'erro de gravação')); }
      };
      try { clearOwnWhatsAppName(state.creds.me, { contacts, conversations, persistContacts, emitConversationEvent, companyId }); }
      catch (error) { console.error('[CRM][contacts] Falha ao gravar limpeza do nome da própria conta:', publicErrorMessage(error, 'erro de gravação')); }
      socket.ev.on('contacts.upsert', (items: any[]) => syncWhatsAppContacts(items));
      socket.ev.on('contacts.update', (items: any[]) => syncWhatsAppContacts(items));
    },
    onMessagesUpsert: (socket, { messages, type }) => {
      console.log('[WhatsApp][messages.upsert]', { type, count: messages?.length || 0 });
      // Preservar payloads originais antes dos filtros para permitir retry de descriptografia.
      for (const item of messages || []) cacheMessageForRetry(item);
      if (type !== 'notify' && type !== 'append') return;
      for (const item of messages || []) {
        void processIncomingMessage(item, type, socket, lineId, lineCompany(lineId)).catch(error => {
          console.error('[WhatsApp][messages.upsert] Falha ao processar mensagem recebida:', error);
        });
      }
    },
    onMessagesUpdate: updates => handleMessageStatusUpdates(updates, { conversations, emitConversationEvent }),
    onOpen: socket => {
      // A conversa do número com ele mesmo ("Mensagem para mim") não é atendimento: tira do
      // CRM a que tenha entrado antes desta regra. As mensagens continuam no celular.
      for (const id of [...conversations.keys()]) {
        if (companyOfId(id) !== lineCompany(lineId) || !isOwnChat([jidOf(id)], socket.user)) continue;
        conversations.delete(id);
        if (assignments.delete(id)) { try { saveAssignments(); } catch { console.error('[CRM] Falha ao gravar a fila sem a conversa do próprio número.'); } }
        io.emit('whatsapp:conversation-removed', { chatId: id });
        console.log('[CRM] Conversa do próprio número retirada dos atendimentos.');
      }
      io.emit('whatsapp:connected');
    },
    onChange: () => emitStatus(),
    onQr: qr => {
      // O QR permite parear o número: só administradores.
      emitLineEvent(lineCompany(lineId), 'whatsapp:line-qr', { lineId, qr });
      if (legacyLineId() === lineId) emitAdminEvent('whatsapp:qr', qr);
    },
    onError: text => emitAdminEvent('whatsapp:error', text),
    onDisconnected: reason => { if (!whatsappSummary().connected) io.emit('whatsapp:disconnected', reason); }
  });
  lineSessions.set(lineId, session);
  return session;
}
for (const line of linesStore.list()) lineSession(line.id);
process.once('exit', () => { for (const session of lineSessions.values()) session.releaseLock(); });

/** Número das rotas antigas (/api/whatsapp/connect etc.): o principal, ou o primeiro da lista. */
function legacyLineId(): string | null {
  return linesStore.get(DEFAULT_LINE_ID)?.id ?? linesStore.list()[0]?.id ?? null;
}
function firstConnectedSession(companyId?: string): LineSession | null {
  for (const line of linesStore.list()) {
    if (companyId !== undefined && line.companyId !== companyId) continue;
    const session = lineSessions.get(line.id);
    if (session?.connected() && session.socket()) return session;
  }
  return null;
}
function anyConnectedSocket() { return firstConnectedSession()?.socket() ?? null; }

/**
 * Por qual número sai a resposta de uma conversa: o número em que o cliente falou por último.
 * Conversa de antes dos vários números (ou cujo número foi removido) usa o primeiro ligado.
 * Se o número da conversa está desligado, nada sai por outro número (o cliente estranharia).
 */
function lineForConversation(conversationId: string): { socket: any | null; lineId: string | null; offlineName?: string } {
  const conversation = conversations.get(conversationId) ?? conversations.get(conversationAliases.get(conversationId) ?? '');
  // Multiempresa: só números da empresa da conversa; nunca sai por número de outra empresa.
  const company = companyOfId(conversation?.id ?? conversationId);
  const candidate = conversation?.lineId ? linesStore.get(conversation.lineId) : undefined;
  const own = candidate && candidate.companyId === company ? candidate : undefined;
  if (own) {
    const session = lineSessions.get(own.id);
    return session?.connected() && session.socket() ? { socket: session.socket(), lineId: own.id } : { socket: null, lineId: own.id, offlineName: own.name };
  }
  const first = firstConnectedSession(company);
  return first ? { socket: first.socket(), lineId: first.id } : { socket: null, lineId: null };
}
function lineUnavailableMessage(conversationId: string): string {
  const target = lineForConversation(conversationId);
  return target.offlineName
    ? `O número "${target.offlineName}", por onde esta conversa chegou, está desligado. Ligue-o em Configurações > WhatsApp.`
    : 'WhatsApp não está conectado.';
}

/** Acesso ao WhatsApp para as rotas: sem conversa, qualquer número ligado; com conversa, o dela. */
const whatsappAccess = {
  socket: (conversationId?: string) => conversationId ? lineForConversation(conversationId).socket : anyConnectedSocket(),
  connected: (conversationId?: string) => (conversationId ? lineForConversation(conversationId).socket : anyConnectedSocket()) !== null,
  unavailableMessage: lineUnavailableMessage,
  /** Número escolhido para iniciar uma conversa (ativo): o pedido, se ligado; senão o primeiro ligado. */
  startLine: (lineId?: string, companyId?: string) => {
    if (lineId) {
      const line = linesStore.get(lineId);
      const session = line && (companyId === undefined || line.companyId === companyId) ? lineSessions.get(lineId) : undefined;
      return session?.connected() && session.socket() ? { lineId, socket: session.socket() } : null;
    }
    const first = firstConnectedSession(companyId);
    return first ? { lineId: first.id, socket: first.socket() } : null;
  }
};

function lineStatusText(state: ReturnType<LineSession['state']>, enabled: boolean) {
  if (state.connected) return 'connected';
  if (state.hasQr) return 'qr';
  if (state.connecting) return 'connecting';
  if (!enabled) return 'off';
  return 'disconnected';
}
/** Lista para o administrador: nome, número, estado e QR pendente. */
/** Administrador geral vê o estado de todos os números; os demais, só os da própria empresa. */
function statusFor(user: CrmUser | undefined) {
  return isGeneralAdmin(user) ? whatsappSummary() : whatsappSummary(companyScopeOf(user));
}
/** Números que a pessoa gere: o administrador geral vê todos; o da empresa, só os dela. */
function linesFor(user: CrmUser | undefined | null) {
  const all = publicLines();
  if (!user || user.role !== 'admin') return [];
  return isGeneralAdmin(user) ? all : all.filter(line => line.companyId === companyScopeOf(user));
}
/** Evento de número só para quem o gere: administrador geral e administradores da empresa do número. */
function emitLineEvent(companyId: string, event: string, payload?: unknown) {
  for (const client of io.sockets.sockets.values()) {
    const user = client.data.crmUser as CrmUser | undefined;
    if (user?.role !== 'admin') continue;
    if (isGeneralAdmin(user) || companyScopeOf(user) === companyId) client.emit(event, payload);
  }
}
function publicLines() {
  return linesStore.list().map(line => {
    const state = lineSession(line.id).state();
    return {
      id: line.id, name: line.name, companyId: line.companyId, companyName: companiesStore.nameOf(line.companyId), enabled: line.enabled,
      phone: state.phone, status: lineStatusText(state, line.enabled), qr: state.qr || null,
      reconnect: state.reconnect, diagnosisError: state.lastConnectionDiagnosis?.error ?? null
    };
  });
}

app.get('/api/storage/status', storageStatusHandler(storage, currentUser, () => restoreStatus, () => mediaAudit));

// S1: rota pública só diz que o processo está vivo. Estado e diagnóstico do WhatsApp ficam
// em /api/whatsapp/status, que exige sessão de administrador.
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});
// F1.7 (src/ops/health.ts): prontidão pública só com { ready }; detalhe por parte só para admin.
app.get('/api/health/ready', readyHandler(() => restoreStatus));
app.get('/api/health/details', healthDetailsHandler(() => {
  const legacy = legacyLineId();
  const state = legacy ? lineSession(legacy).state() : null;
  return {
    uptimeMs: process.uptime() * 1000,
    memoryRssBytes: process.memoryUsage().rss,
    restore: restoreStatus,
    mirror: storage.mirror ? storage.mirror.status() : null,
    media: mediaAudit,
    whatsapp: { connected: Boolean(state?.connected), connecting: Boolean(state?.connecting), hasQr: Boolean(state?.hasQr), reconnect: state?.reconnect ?? null, diagnosisError: state?.lastConnectionDiagnosis?.error ?? null,
      lines: publicLines().map(({ qr: _qr, phone: _phone, ...rest }) => rest) },
    audit: auditLog.status()
  };
}, currentUser));

app.get('/api/whatsapp/status', whatsappStatusHandler(() => {
  const legacy = legacyLineId();
  const state = legacy ? lineSession(legacy).state() : null;
  return {
    connected: Boolean(state?.connected),
    connecting: Boolean(state?.connecting),
    hasQr: Boolean(state?.hasQr),
    socketAvailable: typeof makeWASocket === 'function',
    lastConnectionDiagnosis: state?.lastConnectionDiagnosis ?? null,
    reconnect: state?.reconnect ?? null
  };
}, currentUser));

/** Liga (conecta) um número; responde como a rota antiga de conectar. */
async function connectLine(req: express.Request, res: express.Response, lineId: string, action: 'whatsapp.connect' | 'whatsapp.line_on') {
  const step = beginAudit(auditLog, res, currentUser(req), { action, target: { type: 'whatsapp', id: action === 'whatsapp.connect' ? 'session' : lineId } });
  if (!step) return;
  try {
    if (linesStore.get(lineId)?.enabled === false) linesStore.update(lineId, { enabled: true });
    const result = await lineSession(lineId).connect();
    step.ok();
    emitStatus();
    res.json(result);
  } catch (error) {
    step.error(error instanceof SessionLockedError ? 'session_locked' : 'start_failed');
    // F1.8 (D5): detalhe só no log; a resposta leva texto fixo (ou o aviso da trava da sessão).
    console.error('[WhatsApp][connect] Falha ao iniciar:', error);
    const message = publicWhatsAppError(error, WHATSAPP_PUBLIC_ERRORS.start);
    // F1.7: sessão em uso por outra instância é conflito, não falha do servidor.
    res.status(error instanceof SessionLockedError ? 409 : 500).json({ error: message });
  }
}

app.post('/api/whatsapp/connect', async (req, res) => {
  if (!isGeneralAdmin(currentUser(req))) {
    auditDenied(auditLog, currentUser(req), 'whatsapp.connect', { type: 'whatsapp', id: 'session' });
    return res.status(403).json({ error: 'Somente o administrador pode conectar o WhatsApp.' });
  }
  const lineId = legacyLineId();
  if (!lineId) return res.status(409).json({ error: 'Cadastre um número em Configurações > WhatsApp.' });
  return connectLine(req, res, lineId, 'whatsapp.connect');
});

app.post('/api/whatsapp/disconnect', async (req, res) => {
  if (!isGeneralAdmin(currentUser(req))) {
    auditDenied(auditLog, currentUser(req), 'whatsapp.disconnect', { type: 'whatsapp', id: 'session' });
    return res.status(403).json({ error: 'Somente o administrador pode desconectar o WhatsApp.' });
  }
  const step = beginAudit(auditLog, res, currentUser(req), { action: 'whatsapp.disconnect', target: { type: 'whatsapp', id: 'session' } });
  if (!step) return;
  const lineId = legacyLineId();
  // F1.7: desconexão pedida pelo administrador nunca é seguida de reconexão automática,
  // invalida qualquer inicialização em andamento e libera a trava para outra instância.
  const { logoutFailed } = lineId ? await lineSession(lineId).logout() : { logoutFailed: false };
  if (!whatsappSummary().connected) io.emit('whatsapp:disconnected', '');
  emitStatus();
  // A sessão local é encerrada de qualquer jeito; o resultado registra se o logout no WhatsApp falhou.
  if (logoutFailed) step.error('logout_failed'); else step.ok();
  res.json({ ok: true });
});

// Gestão dos números (Configurações > WhatsApp), só do administrador.
// O administrador da empresa só mexe nos números da própria empresa (número de outra = 404).
function requireLineAdmin(req: express.Request, res: express.Response, action: string): boolean {
  const user = currentUser(req);
  if (user?.role === 'admin' && req.params.id && !isGeneralAdmin(user)) {
    const line = linesStore.get(String(req.params.id));
    if (!line || line.companyId !== companyScopeOf(user)) { res.status(404).json({ error: 'Número não encontrado.' }); return false; }
  }
  if (user?.role === 'admin') return true;
  auditDenied(auditLog, currentUser(req), action as any, { type: 'whatsapp', id: String(req.params.id ?? 'lines') });
  res.status(403).json({ error: 'Somente o administrador gerencia os números de WhatsApp.' });
  return false;
}
app.get('/api/whatsapp/lines', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Somente o administrador vê os números de WhatsApp.' });
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ lines: linesFor(currentUser(req)), max: MAX_LINES });
});
// Nomes dos números (sem telefone nem estado), para a tela mostrar por qual número a conversa chegou.
app.get('/api/whatsapp/line-names', (req, res) => {
  if (!currentUser(req)) return res.status(401).json({ error: 'Não autenticado.' });
  const scope = companyScopeOf(currentUser(req));
  return res.json({ lines: linesStore.list().filter(line => line.companyId === scope).map(line => ({ id: line.id, name: line.name })) });
});
app.post('/api/whatsapp/lines', async (req, res) => {
  if (!requireLineAdmin(req, res, 'whatsapp.line_add')) return;
  const name = cleanLineName(req.body?.name);
  if (!name) return res.status(400).json({ error: 'Dê um nome ao número (ex.: Vendas, Suporte).' });
  if (linesStore.list().length >= MAX_LINES) return res.status(409).json({ error: `O CRM aceita até ${MAX_LINES} números.` });
  // Cada número é de uma empresa; sem escolha, fica com a empresa 1.
  // O administrador da empresa cadastra só na própria empresa.
  const user = currentUser(req);
  const companyId = !isGeneralAdmin(user) ? companyScopeOf(user) : req.body?.companyId ? String(req.body.companyId) : DEFAULT_COMPANY_ID;
  if (!isGeneralAdmin(user) && req.body?.companyId && String(req.body.companyId) !== companyId) return res.status(400).json({ error: 'Escolha uma empresa cadastrada e ativa.' });
  if (!companiesStore.isActive(companyId)) return res.status(400).json({ error: 'Escolha uma empresa cadastrada e ativa.' });
  const step = beginAudit(auditLog, res, currentUser(req), { action: 'whatsapp.line_add', target: { type: 'whatsapp', id: 'lines' } });
  if (!step) return;
  let line: WhatsAppLine;
  try { line = linesStore.add(name, companyId); }
  catch (error) { step.error('save_failed'); console.error('[WhatsApp][números] Falha ao gravar número novo:', error); return res.status(500).json({ error: 'Não foi possível salvar o número.' }); }
  step.ok({ lineId: line.id, companyId });
  // Número novo já começa a conexão: o QR aparece na tela para parear.
  lineSession(line.id).connect().catch(error => console.error('[WhatsApp][números] Falha ao iniciar número novo:', publicErrorMessage(error, 'erro ao iniciar')));
  emitStatus();
  return res.status(201).json({ line: publicLines().find(item => item.id === line.id) });
});
app.patch('/api/whatsapp/lines/:id', (req, res) => {
  if (!requireLineAdmin(req, res, 'whatsapp.line_update')) return;
  const line = linesStore.get(String(req.params.id));
  if (!line) return res.status(404).json({ error: 'Número não encontrado.' });
  const name = cleanLineName(req.body?.name);
  if (!name) return res.status(400).json({ error: 'Dê um nome ao número.' });
  const step = beginAudit(auditLog, res, currentUser(req), { action: 'whatsapp.line_update', target: { type: 'whatsapp', id: line.id } });
  if (!step) return;
  try { linesStore.update(line.id, { name }); }
  catch (error) { step.error('save_failed'); console.error('[WhatsApp][números] Falha ao renomear:', error); return res.status(500).json({ error: 'Não foi possível salvar.' }); }
  step.ok();
  emitStatus();
  return res.json({ line: publicLines().find(item => item.id === line.id) });
});
app.post('/api/whatsapp/lines/:id/on', async (req, res) => {
  if (!requireLineAdmin(req, res, 'whatsapp.line_on')) return;
  const line = linesStore.get(String(req.params.id));
  if (!line) return res.status(404).json({ error: 'Número não encontrado.' });
  return connectLine(req, res, line.id, 'whatsapp.line_on');
});
app.post('/api/whatsapp/lines/:id/off', (req, res) => {
  if (!requireLineAdmin(req, res, 'whatsapp.line_off')) return;
  const line = linesStore.get(String(req.params.id));
  if (!line) return res.status(404).json({ error: 'Número não encontrado.' });
  const step = beginAudit(auditLog, res, currentUser(req), { action: 'whatsapp.line_off', target: { type: 'whatsapp', id: line.id } });
  if (!step) return;
  try { linesStore.update(line.id, { enabled: false }); }
  catch (error) { step.error('save_failed'); console.error('[WhatsApp][números] Falha ao gravar desligamento:', error); return res.status(500).json({ error: 'Não foi possível salvar.' }); }
  // Desligar não sai do WhatsApp: as credenciais ficam e "Ligar" volta sem QR.
  lineSession(line.id).pause();
  if (!whatsappSummary().connected) io.emit('whatsapp:disconnected', '');
  step.ok();
  emitStatus();
  return res.json({ line: publicLines().find(item => item.id === line.id) });
});
app.delete('/api/whatsapp/lines/:id', async (req, res) => {
  if (!requireLineAdmin(req, res, 'whatsapp.line_remove')) return;
  const line = linesStore.get(String(req.params.id));
  if (!line) return res.status(404).json({ error: 'Número não encontrado.' });
  const step = beginAudit(auditLog, res, currentUser(req), { action: 'whatsapp.line_remove', target: { type: 'whatsapp', id: line.id } });
  if (!step) return;
  const session = lineSession(line.id);
  const { logoutFailed } = await session.logout();
  try {
    linesStore.remove(line.id);
    lineSessions.delete(line.id);
    // As credenciais saem do disco (o principal usa a pasta de sempre, que também é limpa).
    fs.rmSync(session.authDir, { recursive: true, force: true });
  } catch (error) {
    step.error('save_failed');
    console.error('[WhatsApp][números] Falha ao remover:', error);
    return res.status(500).json({ error: 'Não foi possível remover o número.' });
  }
  if (!whatsappSummary().connected) io.emit('whatsapp:disconnected', '');
  if (logoutFailed) step.error('logout_failed'); else step.ok();
  emitStatus();
  return res.json({ ok: true });
});

// F1.8 (ADR-002, PR 2b/3): contas dos usuários, geridas só pelo administrador geral. O
// arquivo é lido na partida: corrompido ou fora do schema, o CRM não sobe (falha fechada).
// As contas fazem login (PR 3), mas só acessam os dados do CRM quando o PR 4 aplicar as permissões.
const usersStore = new UsersStore(path.join(DATA_DIR, 'users.json'), { ownerEmail: process.env.CRM_OWNER_EMAIL || '' });
const auditLog = new AuditLog(path.join(DATA_DIR, 'audit'));
configureUserAccounts({ users: usersStore, audit: auditLog, companyActive: id => companiesStore.isActive(id) });
// F1.8 (PR 5): intenções que ficaram sem resultado (queda no meio da ação) viram `unknown`,
// nunca sucesso. Falha aqui não impede a partida: a intenção continua no arquivo.
try {
  const reconciled = auditLog.reconcilePending();
  if (reconciled.closed || reconciled.unreadable) console.warn('[CRM][audit] Reconciliação na partida', reconciled);
} catch (error) {
  console.error('[CRM][audit] Falha na reconciliação da partida:', error);
}
app.use(auditRoutes({ audit: auditLog }));
// ADR-002, seção 8A (PR 7a): horário de atendimento e limites dos alertas. Arquivo ilegível impede a partida.
const settingsStore = new SettingsStore(path.join(DATA_DIR, 'settings.json'));
app.use(settingsRoutes({ store: settingsStore, audit: auditLog }));
/** Troca {nome} pelo primeiro nome do contato (CRM, agenda ou perfil do WhatsApp). Sem nome,
 * remove a variável e arruma a pontuação: "Olá, {nome}!" vira "Olá!". */
function fillWelcome(text: string, contactName?: string) {
  const first = (contactName || '').trim().split(/\s+/)[0] || '';
  const clean = first && !/^[+\d\s()-]+$/.test(first) ? first : '';
  text = fillGreetingGender(text, clean);
  if (clean) return text.replace(/\{\s*nome\s*\}/gi, clean);
  return text
    .replace(/\{\s*nome\s*\}[ \t]*,[ \t]*/gi, '')
    .replace(/[ \t]*,?[ \t]*\{\s*nome\s*\}/gi, '')
    .replace(/[ \t]+([!?.,])/g, '$1')
    .replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_m, lead, letter) => lead + letter.toLocaleUpperCase('pt-BR'))
    .trim();
}
function startMenuSession(conversationId: string, at: string) {
  const serviceMenu = serviceMenuOf.get(companyOfId(conversationId));
  if (!serviceMenu.enabled || Date.now() - Date.parse(at) > 10 * 60 * 1000) return;
  // A mensagem que abriu o atendimento ("oi") não é resposta ao menu: a próxima é.
  menuSessions.set(conversationId, { startedAt: at, skipNext: true, replies: 0, fallbacks: 0, done: false, aiReplies: 0 });
}
/** Responde à opção escolhida enquanto o atendimento está na fila e ninguém assumiu. */
async function answerMenu(conversationId: string, text: string) {
  const session = menuSessions.get(conversationId);
  if (!session) return;
  if (session.skipNext) { session.skipNext = false; return; }
  if (humanTookOver(conversationId, session)) { menuSessions.delete(conversationId); return; }
  const decision = decideMenuReply(serviceMenuOf.get(companyOfId(conversationId)), session, text);
  if (decision.ai) { scheduleSdr(conversationId); return; }
  if (decision.done) menuSessions.delete(conversationId);
  if (decision.send) await sendAutomatic(conversationId, decision.send, 'menu');
}
async function sendAutomatic(conversationId: string, text: string, origin: 'menu' | 'ia-sdr') {
  const sock = whatsappAccess.socket(conversationId);
  if (!sock) return false;
  try {
    const sent = await sock.sendMessage(jidOf(conversationId), { text });
    if (sent) cacheMessageForRetry(sent);
    if (sent?.key?.id) storeSentMessage(conversationId, sent.key.id, text);
    console.log(`[CRM][${origin}] Resposta automática enviada.`);
    return true;
  } catch (error) { console.error(`[CRM][${origin}] Falha ao enviar a resposta automática.`, error); return false; }
}
// IA de pré-atendimento (SDR) depois do menu. Espera o cliente terminar de digitar (várias
// mensagens seguidas viram uma resposta só), responde só com a base de conhecimento e passa
// para humano no fechamento, quando não sabe ou quando o cliente pede. Para quando alguém assume.
const SDR_WAIT_MS = 6000;
const SDR_MAX_REPLIES = 12;
const sdrTimers = new Map<string, ReturnType<typeof setTimeout>>();
const sdrStates = new Map<string, SdrState>();
function scheduleSdr(conversationId: string) {
  clearTimeout(sdrTimers.get(conversationId));
  sdrTimers.set(conversationId, setTimeout(() => { sdrTimers.delete(conversationId); void runSdr(conversationId); }, SDR_WAIT_MS));
}
function humanTookOver(conversationId: string, session: MenuSession) {
  const record = assignments.get(conversationId);
  return !record || record.status !== 'queue' || Boolean(record.assignedTo)
    || Boolean(record.firstReplyAt && Date.parse(record.firstReplyAt) >= Date.parse(session.startedAt));
}
async function runSdr(conversationId: string) {
  const session = menuSessions.get(conversationId);
  const conversation = conversations.get(conversationId);
  if (!session || session.done || !conversation) return;
  if (humanTookOver(conversationId, session)) { menuSessions.delete(conversationId); return; }
  let decision: SdrDecision | null = null;
  if (session.aiReplies >= SDR_MAX_REPLIES) decision = { reply: '', handoff: true, motivo: 'limite', ingresso: 'indefinido', resumo: '', categoria: 'indefinida', curso: '' };
  else {
    try {
      // Só o atendimento atual: mensagens desde a entrada na fila (o "oi" que abriu já conta).
      const startMs = Date.parse(session.startedAt) - 60_000;
      const history = conversation.messages.filter(m => !m.at || Date.parse(m.at) >= startMs);
      const state = sdrStateFor(sdrStates.get(conversationId), session.topic || '');
      const company = companyOfId(conversationId);
      const context = sdrContext(state, history, knowledgeOf.get(company).products);
      decision = (await askSdr({ sdr: (messages, extra) => copilotService.sdr(messages, extra, undefined, company) }, sdrMessages(history), context.text)).decision;
      if (decision) decision = applyIntent(decision, context.intent);
      if (decision) sdrStates.set(conversationId, updateSdrState({ ...state, categoria: context.categoria }, decision));
    } catch { decision = null; }
    if (!decision) decision = { reply: '', handoff: true, motivo: 'falha_ia', ingresso: 'indefinido', resumo: '', categoria: 'indefinida', curso: '' };
  }
  // Um atendente pode ter assumido enquanto a IA pensava: aí ela fica quieta.
  if (!menuSessions.has(conversationId) || humanTookOver(conversationId, session)) { menuSessions.delete(conversationId); return; }
  session.aiReplies++;
  const reply = decision.reply || (decision.handoff ? SDR_HANDOFF_TEXT : '');
  if (reply) await sendAutomatic(conversationId, reply, 'ia-sdr');
  if (!decision.handoff) return;
  session.done = true;
  menuSessions.delete(conversationId);
  const final = sdrStates.get(conversationId) ?? emptySdrState();
  sdrStates.delete(conversationId);
  // Resumo para o consultor nas observações internas do atendimento (sem copiar mensagens).
  const record = assignments.get(conversationId);
  if (record) {
    const note = `[IA pré-atendimento ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' })}] Passou para humano: ${MOTIVO_LABEL[decision.motivo ?? 'sem_informacao']}. Curso: ${final.curso || 'não definido'}. Ingresso: ${INGRESSO_LABEL[decision.ingresso]}.${(decision.resumo || final.resumo) ? ' ' + (decision.resumo || final.resumo) : ''}`;
    assignments.set(conversationId, { ...record, observations: [record.observations, note].filter(Boolean).join('\n').slice(-4000) });
    try { saveAssignments(); } catch { console.error('[CRM][ia-sdr] Falha ao gravar o resumo do pré-atendimento.'); }
    emitConversationHistory();
  }
  console.log('[CRM][ia-sdr] Pré-atendimento passou para humano:', decision.motivo);
}
async function sendWelcome(conversationId: string, at: string, contactName?: string) {
  const serviceMenu = serviceMenuOf.get(companyOfId(conversationId));
  const welcomeSettings = welcomeOf.get(companyOfId(conversationId));
  const menuOn = serviceMenu.enabled && menuSessions.has(conversationId);
  if ((!welcomeSettings.enabled || !welcomeSettings.text.trim()) && !menuOn) return;
  const sock = whatsappAccess.socket(conversationId);
  if (!sock) return;
  // Só para conversa que acabou de chegar: histórico antigo sincronizado não recebe boas-vindas.
  if (Date.now() - Date.parse(at) > 10 * 60 * 1000) return;
  try {
    const greeting = welcomeSettings.enabled ? fillWelcome(welcomeSettings.text.trim(), contactName) : '';
    const text = [greeting, menuOn ? menuText(serviceMenu) : ''].filter(Boolean).join('\n\n');
    const sent = await sock.sendMessage(jidOf(conversationId), { text });
    if (sent) cacheMessageForRetry(sent);
    if (sent?.key?.id) storeSentMessage(conversationId, sent.key.id, text);
    console.log('[CRM][boas-vindas] Mensagem automática enviada a um novo atendimento.');
  } catch (error) { console.error('[CRM][boas-vindas] Falha ao enviar a mensagem automática.', error); }
}
// Foto de perfil do WhatsApp do cliente. Cache em memória: 6 h quando há foto, 1 h quando não
// há (ou a privacidade do cliente esconde). Só para quem vê a conversa completa.
const profilePhotoCache = new Map<string, { url: string | null; at: number }>();
app.get('/api/conversations/:id/photo', async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Não autenticado.' });
  const conversation = conversations.get(req.params.id) ?? conversations.get(conversationAliases.get(req.params.id) ?? '');
  if (!conversation || conversationAccess.access(user, conversation) !== 'full') return res.json({ url: null });
  const cached = profilePhotoCache.get(conversation.id);
  if (cached && Date.now() - cached.at < (cached.url ? 6 : 1) * 60 * 60 * 1000) return res.json({ url: cached.url });
  const sock = whatsappAccess.socket(conversation.id);
  if (!sock) return res.json({ url: cached?.url ?? null });
  let url: string | null = null;
  try { url = (await Promise.race([sock.profilePictureUrl(jidOf(conversation.id), 'image'), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 8000))])) || null; }
  catch { url = null; }
  profilePhotoCache.set(conversation.id, { url, at: Date.now() });
  res.set('Cache-Control', 'private, max-age=3600');
  return res.json({ url });
});
// A foto vem de pps.whatsapp.net, mas a CSP do CRM só aceita imagem do próprio servidor
// (img-src 'self'): o navegador bloqueava e o cartão ficava só com as iniciais. O servidor
// busca a imagem e devolve os bytes; a URL assinada do WhatsApp nunca chega à tela.
const profilePhotoBytes = new Map<string, { url: string; type: string; body: Buffer }>();
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
app.get('/api/conversations/:id/photo/image', async (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Não autenticado.' });
  const conversation = conversations.get(req.params.id) ?? conversations.get(conversationAliases.get(req.params.id) ?? '');
  if (!conversation || conversationAccess.access(user, conversation) !== 'full') return res.status(404).end();
  let url = profilePhotoCache.get(conversation.id)?.url ?? null;
  const sock = whatsappAccess.socket(conversation.id);
  if (!url && sock) {
    try { url = (await Promise.race([sock.profilePictureUrl(jidOf(conversation.id), 'image'), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 8000))])) || null; }
    catch { url = null; }
    profilePhotoCache.set(conversation.id, { url, at: Date.now() });
  }
  if (!url || !/^https:\/\//i.test(url)) return res.status(404).end();
  let stored = profilePhotoBytes.get(conversation.id);
  if (!stored || stored.url !== url) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!response.ok || !PHOTO_TYPES.has(type)) return res.status(404).end();
      const body = Buffer.from(await response.arrayBuffer());
      if (!body.length || body.length > 2 * 1024 * 1024) return res.status(404).end();
      stored = { url, type, body };
      profilePhotoBytes.set(conversation.id, stored);
    } catch { return res.status(404).end(); }
  }
  res.set('Content-Type', stored.type);
  res.set('Cache-Control', 'private, max-age=3600');
  res.set('X-Content-Type-Options', 'nosniff');
  return res.send(stored.body);
});
app.get('/api/admin/customer-wait', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador vê esta configuração.' });
  return res.json(customerWaitOf.get(companyScopeOf(currentUser(req))));
});
app.put('/api/admin/customer-wait', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador altera esta configuração.' });
  const followUpMinutes = Number(req.body?.followUpMinutes);
  const closeMinutes = Number(req.body?.closeMinutes);
  if (!Number.isInteger(followUpMinutes) || !Number.isInteger(closeMinutes) || followUpMinutes < 1 || closeMinutes < 1 || followUpMinutes > 43200 || closeMinutes > 43200) return res.status(400).json({ error: 'Informe minutos inteiros entre 1 e 43200.' });
  if (closeMinutes <= followUpMinutes) return res.status(400).json({ error: 'A sugestão de encerrar precisa vir depois do lembrete de follow-up.' });
  try { return res.json(customerWaitOf.set(companyScopeOf(currentUser(req)), { followUpMinutes, closeMinutes })); }
  catch { return res.status(500).json({ error: 'Não foi possível salvar.' }); }
});
// Produtos ativos para escolher ao registrar uma venda (qualquer conta logada; só o necessário).
app.get('/api/products', (req, res) => {
  if (!currentUser(req)) return res.status(401).json({ error: 'Não autenticado.' });
  return res.json({ products: knowledgeOf.get(companyScopeOf(currentUser(req))).products.filter(item => item.active).map(item => ({ id: item.id, name: item.name, type: item.type, price: item.price })) });
});
app.get('/api/admin/knowledge', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador vê a base de conhecimento.' });
  return res.json(knowledgeOf.get(companyScopeOf(currentUser(req))));
});
app.put('/api/admin/knowledge', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador altera a base de conhecimento.' });
  const next = normalizeKnowledge(req.body);
  try { return res.json(knowledgeOf.set(companyScopeOf(currentUser(req)), next)); }
  catch { return res.status(500).json({ error: 'Não foi possível salvar.' }); }
});
app.get('/api/admin/service-menu', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador vê esta configuração.' });
  return res.json(serviceMenuOf.get(companyScopeOf(currentUser(req))));
});
app.put('/api/admin/service-menu', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador altera o menu de atendimento.' });
  const next = normalizeMenu(req.body);
  if (req.body?.enabled === true && !next.enabled) return res.status(400).json({ error: 'Cadastre ao menos uma opção antes de ligar o menu.' });
  const company = companyScopeOf(currentUser(req));
  try { serviceMenuOf.set(company, next); }
  catch { return res.status(500).json({ error: 'Não foi possível salvar.' }); }
  // Menu desligado: para só os atendimentos desta empresa.
  if (!next.enabled) for (const id of [...menuSessions.keys()]) if (companyOfId(id) === company) menuSessions.delete(id);
  return res.json(next);
});
app.get('/api/admin/welcome', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador vê esta configuração.' });
  return res.json(welcomeOf.get(companyScopeOf(currentUser(req))));
});
app.put('/api/admin/welcome', (req, res) => {
  if (currentUser(req)?.role !== 'admin') return res.status(403).json({ error: 'Só o administrador altera a mensagem automática.' });
  const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 1000) : '';
  const enabled = req.body?.enabled === true;
  if (enabled && !text) return res.status(400).json({ error: 'Escreva a mensagem antes de ligar.' });
  try { return res.json(welcomeOf.set(companyScopeOf(currentUser(req)), { enabled, text })); }
  catch { return res.status(500).json({ error: 'Não foi possível salvar.' }); }
});
// ADR-002, seção 8 (PR 6c): migração assistida do Kanban que ficava no navegador (só o proprietário).
app.use(kanbanMigrationRoutes({ file: path.join(DATA_DIR, 'kanban-migrations.json'), conversations: () => [...conversations.values()].filter(c => c.id !== 'demo-1' && companyOfId(c.id) === DEFAULT_COMPANY_ID).map(withAssignment), audit: auditLog }));
app.use(accountRoutes({ users: usersStore, audit: auditLog, reauth: verifyAdminReauth, companies: companiesStore, sessions: { revoke: id => { const count = revokeUserSessions(id); revalidateSockets(); return count; }, unlock: unlockAccount } }));
app.use(companyRoutes({
  companies: companiesStore, users: usersStore, audit: auditLog, reauth: verifyOwnerReauth,
  linesOf: companyId => linesStore.list().filter(line => line.companyId === companyId).length,
  revokeSessions: id => { const count = revokeUserSessions(id); revalidateSockets(); return count; }
}));
// Destino de transferência: conta ativa (cadastro lido na hora) ou o administrador geral.
/** Conta ativa (ou o administrador geral). Com empresa: só conta dessa empresa. */
function assignableUser(id: string, companyId?: string): { id: string; name: string } | null {
  const owner = ownerUser();
  if (owner && id === owner.id) return { id: owner.id, name: owner.name };
  try {
    const account = usersStore.get(id);
    if (companyId !== undefined && account && account.companyId !== companyId) return null;
    return account && account.active ? { id: account.id, name: account.name } : null;
  } catch { return null; }
}
app.get('/api/users', requireAuth, (req, res) => {
  // F1.8 (PR 4): lista para transferir atendimentos. Só para quem distribui (conversations.assign);
  // só id e nome, nunca e-mail. A gestão completa das contas é /api/admin/users.
  if (!canAssign(actorOf(currentUser(req)))) return res.status(403).json({ error: 'Sua conta não distribui atendimentos.' });
  let accounts: Array<{ id: string; name: string }> = [];
  try { accounts = usersStore.list(companyScopeOf(currentUser(req))).filter(account => account.active).map(account => ({ id: account.id, name: account.name })); } catch { accounts = []; }
  const owner = ownerUser();
  return res.json({ users: owner ? [{ id: owner.id, name: owner.name }, ...accounts] : accounts });
});
// Funil comercial do Senac (PR 2 do novo layout): negócios/leads com as 7 etapas, em data/deals.json.
const dealsStore = new DealsStore(path.join(DATA_DIR, 'deals.json'));
// Todo atendimento é uma oportunidade: ao ficar com alguém (Pegar ou conversa iniciada pelo CRM),
// a conversa vira um card em Negócios, um por conversa/telefone, sem duplicar.
function ensureDealForConversation(conversationId: string, ownerId: string) {
  const conversation = conversations.get(conversationId);
  if (!conversation) return;
  const phone = (conversation.phone || '').replace(/\D/g, '');
  // Multiempresa: o negócio é da empresa da conversa; só procura duplicado dentro dela.
  const company = companyOfId(conversationId);
  const exists = dealsStore.list().some(deal => dealCompany(deal) === company && (deal.conversationId === conversationId || (phone && (deal.phone || '').replace(/\D/g, '') === phone)));
  if (exists) return;
  const checked = validateNewDeal({ name: (conversation.name || phone || 'Contato do WhatsApp').slice(0, 120), phone: phone || null, origin: 'whatsapp', conversationId });
  if (!checked.ok) { console.error('[CRM][deals] Não foi possível criar o negócio automático:', checked.error); return; }
  const at = new Date().toISOString();
  try {
    dealsStore.put({ ...checked.value, id: 'd_' + randomBytes(12).toString('base64url'), stage: 'lead_recebido', ownerId, version: 1, createdAt: at, createdBy: ownerId, updatedAt: at, stageHistory: [{ stage: 'lead_recebido', at, by: ownerId }], ...(company !== DEFAULT_COMPANY_ID ? { companyId: company } : {}) });
  } catch (error) { console.error('[CRM][deals] Falha ao gravar o negócio automático.', error); }
}
// Atendimentos que já estão com alguém (de antes desta regra) também viram negócio.
for (const [conversationId, record] of assignments) {
  if (record.assignedTo && record.status !== 'closed') ensureDealForConversation(conversationId, record.assignedTo);
}
app.use(dealRoutes({ store: dealsStore, audit: auditLog, ownerExists: (id, companyId) => assignableUser(id, companyId) !== null }));
// Notas e atividades do Cliente (PR 5, issue #128), em data/activities.json.
const activitiesStore = new ActivitiesStore(path.join(DATA_DIR, 'activities.json'));
/** Mesma regra de GET /api/contacts: contacts.view_all vê os contatos salvos; senão, só clientes de conversas visíveis. */
function clientVisible(user: CrmUser, clientKey: string): boolean {
  const scope = companyScopeOf(user);
  if (canViewAllContacts(actorOf(user)) && [...contacts.values()].some(contact => companyOfId(contact.id) === scope && ( contact.id === clientKey || contact.jid === clientKey || sameClient(clientKey, contact.phone)))) return true;
  return [...conversations.values()].some(conversation => canViewConversation(user, conversation) && (conversation.id === clientKey || sameClient(clientKey, conversation.phone)));
}
app.use(activityRoutes({ store: activitiesStore, deals: dealsStore, audit: auditLog, clientVisible, accountActive: (id, companyId) => assignableUser(id, companyId) !== null }));
app.use(conversationRoutes({ onAssigned: (id, userId) => ensureDealForConversation(id, userId), conversations, assignments, saveAssignments, emitConversationHistory, withAssignment, visibleConversations, access: conversationAccess, assignableUser, audit: auditLog }));

const aiConfig = readAiConfig(process.env);
const copilotService = createCopilotService({
  config: aiConfig,
  providers: {
    ollama: createOllamaProvider(aiConfig.ollama),
    gemini: createGeminiProvider(aiConfig.gemini)
  },
  knowledge: companyId => knowledgeForPrompt(knowledgeOf.get(companyId ?? DEFAULT_COMPANY_ID))
});
// Endpoint autenticado: o histórico e as permissões são resolvidos no servidor.
// O Copiloto permanece inativo por padrão e esta rota nunca envia mensagens ao WhatsApp.
// Calor do negócio: guarda TEMPERATURA e ETAPA da última análise do Copiloto no atendimento.
// Ao encerrar, o registro fica com o ponto em que a conversa parou (base do mapa de calor).
function recordHeat(conversationId: string, text: string) {
  const heatMatch = /TEMPERATURA\s*:\s*(QUENTE|MORNA|FRIA)\s*[-–—:]?\s*([^\n]*)/i.exec(text);
  const stageMatch = /ETAPA\s*:\s*([^\n]+)/i.exec(text);
  if (!heatMatch && !stageMatch) return;
  const record = assignments.get(conversationId) ?? createQueuedAssignment(new Date().toISOString());
  assignments.set(conversationId, {
    ...record,
    ...(heatMatch ? { heat: heatMatch[1].toLowerCase() as 'quente' | 'morna' | 'fria', heatReason: heatMatch[2].trim().slice(0, 300) } : {}),
    ...(stageMatch ? { stagePoint: stageMatch[1].trim().replace(/[.*]+$/, '').toLowerCase().slice(0, 60) } : {}),
    heatAt: new Date().toISOString()
  });
  saveAssignments();
  emitConversationHistory();
}
app.use(copilotRoutes({ conversations, access: conversationAccess, service: copilotService, onAnalysis: recordHeat, canViewReports: user => canViewReports(actorOf(user)), audit: auditLog,
  reportContext: user => {
    const companyId = companyScopeOf(user);
    return {
      memberName: id => {
        const owner = ownerUser();
        if (owner && id === owner.id) return owner.name;
        try {
          const account = usersStore.get(id);
          return account?.active && account.companyId === companyId ? account.name : undefined;
        } catch { return undefined; }
      },
      courseExists: name => dealsStore.list().some(deal =>
        dealCompany(deal) === companyId && (deal.course || '').trim() === name
      )
    };
  } }));
// Mapa de calor: atendimentos encerrados agrupados pela etapa em que pararam e pelo motivo.
app.get('/api/reports/heatmap', (req, res) => {
  if (!canViewReports(actorOf(currentUser(req)))) return res.status(403).json({ error: 'Sua conta não vê relatórios.' });
  const cells: Record<string, Record<string, number>> = {};
  const heat: Record<string, number> = { quente: 0, morna: 0, fria: 0, sem_analise: 0 };
  let closed = 0;
  const scope = companyScopeOf(currentUser(req));
  for (const [conversationId, record] of assignments) {
    // Multiempresa: só os atendimentos da empresa em uso.
    if (record.status !== 'closed' || companyOfId(conversationId) !== scope) continue;
    closed += 1;
    const stage = record.stagePoint || 'sem análise do Copiloto';
    const reason = record.closeReason || 'sem motivo';
    (cells[stage] ||= {})[reason] = ((cells[stage] ||= {})[reason] ?? 0) + 1;
    heat[record.heat ?? 'sem_analise'] += 1;
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.json({ closed, cells, heat });
});
liveCopilot = createLiveCopilot({
  enabled: aiConfig.enabled,
  waitMs: aiConfig.debounce.waitMs,
  maxWaitMs: aiConfig.debounce.maxWaitMs,
  conversations,
  access: conversationAccess,
  service: copilotService,
  sockets: () => io.sockets.sockets.values()
});

app.use(mediaRoutes({ mediaDir: MEDIA_DIR, mediaFiles, conversations, canViewConversation, audit: auditLog }));

app.use(contactRoutes({ whatsapp: whatsappAccess, contacts, conversations, upsertContact, persistContacts, resolveRecipientJidFromPhone, canViewConversation, visibleConversations, emitConversationHistory, emitConversationEvent, conversationAliases, audit: auditLog, assignToStarter }));
app.use(messageRoutes({ recordReply: (conversationId, at, actorId) => {
  const current = assignments.get(conversationId);
  if (!current) return;
  let record = current;
  let claimedNow = false;
  const events = [...(record.serviceEvents ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastQueue = [...events].reverse().find(event => event.type === 'queue_entered');
  const claim = [...events].reverse().find(event => event.type === 'claimed'
    && (!lastQueue || Date.parse(event.at) >= Date.parse(lastQueue.at)));
  const anotherOwner = record.status === 'in_progress' && Boolean(record.assignedTo) && record.assignedTo !== actorId;
  if (!anotherOwner && (record.status === 'queue' || !claim)) {
    const actor = assignableUser(actorId);
    if (!actor) return;
    record = claimForReply(record, actorId, actor.name, at);
    claimedNow = record !== current;
  }
  assignments.set(conversationId, withReply(record, at));
  saveAssignments();
  if (claimedNow) ensureDealForConversation(conversationId, actorId);
}, whatsapp: whatsappAccess, mediaDir: MEDIA_DIR, mediaFiles, conversations, persistMediaIndex, resolveRecipientJidFromPhone, replyAccess: conversationAccess.replyAccess, outgoingMedia, conversationAliases, audit: auditLog, onSent: storeSentMessage, signAgentName: process.env.CRM_AGENT_SIGNATURE !== 'off' }));

io.use(async (socket, next) => {
  try {
    if (AUTH_DISABLED) { socket.data.crmUser = PREVIEW_USER; return next(); }
    const user = await authenticateSocket(socket.handshake.headers.cookie);
    if (!user) return next(new Error('Não autenticado'));
    socket.data.crmUser = user;
    return next();
  } catch (error) {
    console.error('[CRM Auth] Falha ao autenticar Socket.IO:', error);
    return next(new Error('Falha ao validar sessão'));
  }
});

// F1.8 (PR 4): socket aberto não sobrevive à sessão. Reconfere todos os sockets sem contar
// como atividade: na hora, quando o administrador encerra sessões, desativa, troca permissões
// ou redefine a senha (e em saídas e trocas de senha), e a cada 15 s para expiração e
// mudanças feitas fora do servidor (CLI). Atualiza nome e permissões de quem continua.
function revalidateSockets() {
  if (AUTH_DISABLED) return;
  for (const client of io.sockets.sockets.values()) {
    const user = socketSessionUser(client.handshake.headers.cookie);
    if (!user) { client.disconnect(true); continue; }
    client.data.crmUser = user;
  }
}
setInterval(revalidateSockets, 15_000).unref();

function slaAlertsForUser(user: CrmUser) {
  const companyId = companyScopeOf(user);
  const scoped = [...conversations.values()].filter(conversation => companyOfId(conversation.id) === companyId);
  const alerts = calculateSlaAlerts(scoped, assignments, settingsStore.get(companyId).settings);
  return visibleSlaAlerts({ alerts, user, conversations, assignments, access: conversationAccess });
}
// Temporizadores ao vivo: o atendente vê os seus; quem tem "Ver alertas de todos" (supervisor)
// ou é administrador vê todos, no painel de SLA. Mesmas regras de visibilidade dos alertas.
app.get('/api/sla/clocks', (req, res) => {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Não autenticado.' });
  const actor = actorOf(user);
  const canSeeAll = actor.kind === 'admin' || has(actor, 'alerts.view_all');
  const defaultSettings = settingsStore.get(companyScopeOf(user)).settings;
  const now = Date.now();
  const clocks = [];
  for (const conversation of conversations.values()) {
    if (conversation.id === 'demo-1') continue;
    const level = conversationAccess.access(user, conversation);
    if (level === 'none') continue;
    const assignment = assignments.get(conversation.id);
    if (!canSeeAll && assignment?.assignedTo !== user.id) continue;
    const settings = settingsStore.get(companyOfId(conversation.id)).settings;
    const clock = calculateConversationClock(conversation, assignment, settings, now);
    if (!clock) continue;
    clocks.push({
      ...clock,
      conversationId: level === 'full' ? conversation.id : conversationAccess.previewIdOf(conversation),
      name: level === 'full' ? conversation.name : 'Cliente na fila',
      status: assignment?.status ?? 'queue',
      assignedName: assignment?.assignedName ?? null
    });
  }
  // Média da 1ª resposta humana hoje (atendimentos visíveis com resposta no dia de hoje).
  const today = new Date(now).toLocaleDateString('pt-BR', { timeZone: defaultSettings.timezone });
  let replySum = 0, replyCount = 0;
  for (const [id, assignment] of assignments) {
    const conversation = conversations.get(id);
    if (!conversation || !assignment.firstReplyAt) continue;
    if (conversationAccess.access(user, conversation) === 'none') continue;
    if (!canSeeAll && assignment.assignedTo !== user.id) continue;
    const settings = settingsStore.get(companyOfId(id)).settings;
    if (new Date(assignment.firstReplyAt).toLocaleDateString('pt-BR', { timeZone: settings.timezone }) !== today) continue;
    const reply = firstReplyOf(assignment, settings, now);
    if (reply.seconds === null) continue;
    replySum += reply.seconds; replyCount++;
  }
  // TMA médio dos atendimentos encerrados hoje e espera média dos clientes que ainda não responderam.
  let tmaSum = 0, tmaCount = 0;
  for (const [id, assignment] of assignments) {
    const conversation = conversations.get(id);
    if (!conversation || assignment.status !== 'closed' || !assignment.statusChangedAt) continue;
    if (conversationAccess.access(user, conversation) === 'none') continue;
    if (!canSeeAll && assignment.assignedTo !== user.id) continue;
    const settings = settingsStore.get(companyOfId(id)).settings;
    if (new Date(assignment.statusChangedAt).toLocaleDateString('pt-BR', { timeZone: settings.timezone }) !== today) continue;
    const tma = tmaSecondsOf(assignment, settings, now);
    if (tma === null) continue;
    tmaSum += tma; tmaCount++;
  }
  const waiting = clocks.filter(c => c.customerWaitSeconds !== null);
  const waitAvg = waiting.length ? Math.round(waiting.reduce((sum, c) => sum + (c.customerWaitSeconds ?? 0), 0) / waiting.length) : null;
  return res.json({ scope: canSeeAll ? 'all' : 'own', serverTime: new Date(now).toISOString(), clocks, firstReplyToday: { count: replyCount, averageSeconds: replyCount ? Math.round(replySum / replyCount) : null }, tmaClosedToday: { count: tmaCount, averageSeconds: tmaCount ? Math.round(tmaSum / tmaCount) : null }, customerWaitNow: { count: waiting.length, averageSeconds: waitAvg }, customerWait: customerWaitOf.get(companyScopeOf(user)) });
});
const lastSlaSnapshotBySocket = new Map<string, string>();
function emitSlaAlerts(socket: import('socket.io').Socket) {
  const user = socket.data.crmUser as CrmUser | undefined;
  if (!user) return;
  const alerts = slaAlertsForUser(user);
  // A identidade do alerta (conversa + indicador + nível) só é emitida quando entra,
  // escala ou é resolvida; o snapshot substitui o estado no cliente e remove resolvidos.
  const signature = alerts.map(a => `${a.conversationId}:${a.indicator}:${a.level}`).sort().join('|');
  if (lastSlaSnapshotBySocket.get(socket.id) === signature) return;
  lastSlaSnapshotBySocket.set(socket.id, signature);
  socket.emit('crm:sla-alerts', alerts);
}
function broadcastSlaAlerts() {
  for (const client of io.sockets.sockets.values()) emitSlaAlerts(client);
}
io.on('connection', (socket) => {
  socket.emit('whatsapp:status', statusFor(socket.data.crmUser as CrmUser | undefined));

  if (socket.data.crmUser?.role === 'admin') {
    socket.emit('whatsapp:lines', linesFor(socket.data.crmUser as CrmUser));
  }
  if (isGeneralAdmin(socket.data.crmUser as CrmUser)) {
    const legacy = legacyLineId();
    const legacyQr = legacy ? lineSession(legacy).state().qr : '';
    if (legacyQr) socket.emit('whatsapp:qr', legacyQr);
  }
  socket.emit('whatsapp:history', visibleConversations(socket.data.crmUser as CrmUser));
  emitSlaAlerts(socket);
  socket.on('disconnect', () => {
    lastSlaSnapshotBySocket.delete(socket.id);
    liveCopilot?.disconnect(socket);
  });
});

// Recalcula os indicadores a cada 30 segundos e envia snapshots filtrados por usuário.
setInterval(broadcastSlaAlerts, 30_000).unref();

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      configFile: path.join(__dirname, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: false },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`WhatsApp CRM disponível na porta ${PORT}`);
    // Primeiro lê o histórico das planilhas; o espelho começa depois (com ou sem sucesso),
    // para já enxergar as conversas devolvidas e não regravá-las como novas.
    const repositories = storage.repositories;
    const restored = repositories && storageConfig.backend === 'planilhas'
      ? runStartupRestore({
        read: () => readHistoryFromSpreadsheets(repositories, storageConfig.organizationId),
        apply: applyRestoredHistory,
        status: restoreStatus
      })
      : Promise.resolve();
    restored.finally(() => storage.mirror?.start());
    // F1.7: depois da leitura das planilhas e da auditoria, conta anexos do índice que nenhuma
    // mensagem usa. Só informa (status de administrador); nada é apagado.
    void Promise.all([restored, mediaAuditDone]).then(() => {
      if (!mediaAudit) return;
      mediaAudit.unreferenced = unreferencedMedia(mediaFiles, conversations.values(), {
        historyComplete: restoreStatus.state === 'ok' && !restoredNearRowLimit
      });
      if (mediaAudit.unreferenced.count) console.warn('[CRM][media] Anexos no índice sem mensagem que os use:', { count: mediaAudit.unreferenced.count });
    });
    // Libera a trava do espelho ao sair; se o processo morrer sem isso, a próxima partida
    // detecta que o dono da trava não existe mais.
    process.once('exit', () => {
      liveCopilot?.dispose();
      storage.mirror?.stop();
    });
    // Cada número ligado e já pareado volta sozinho; desligado fica parado até "Ligar".
    if (canResumeWhatsAppSession(process.env)) {
      for (const line of linesStore.list()) {
        const session = lineSession(line.id);
        if (!line.enabled || !session.hasPairedSession()) continue;
        console.log(`[Baileys][${line.id}] Sessão pareada encontrada. Reconectando automaticamente...`);
        session.start().catch((err) => {
          console.warn(`[Baileys][${line.id}] Não foi possível retomar sessão automaticamente:`, err?.message || err);
        });
      }
    }
  });
}

startServer().catch((error) => {
  console.error('Falha ao iniciar o servidor:', error);
  process.exit(1);
});
