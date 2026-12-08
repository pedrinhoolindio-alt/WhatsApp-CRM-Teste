import express from 'express';
import cors from 'cors';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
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
import { initialRestoreStatus, mergeRestoredHistory, readHistoryFromSpreadsheets, runStartupRestore, type RestoreResult } from './src/storage/spreadsheet-restore.js';
import { readAllowedOrigins, isAllowedOrigin, originGuard, securityHeaders } from './src/security/http-security.js';
import { restrictTree, whatsappStatusHandler, emitToAdmins, sanitizeExternalError } from './src/whatsapp/hardening.js';
import type { MirrorSnapshot } from './src/storage/spreadsheet-mirror.js';
import { assertOwnerAuthForStartup, authenticateRequest, authenticateSocket, login as loginUser, logout as logoutUser, whoAmI, listUsers, createUser, currentUser, activeUserById, type CrmUser } from './src/auth.js';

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

// O bypass nunca é inferido de NODE_ENV: exige opt-in explícito e é proibido em produção.
const AUTH_DISABLED = process.env.NODE_ENV === 'development' && process.env.CRM_DEV_AUTH_BYPASS === 'true';
if (process.env.CRM_DEV_AUTH_BYPASS === 'true' && process.env.NODE_ENV === 'production') {
  throw new Error('CRM_DEV_AUTH_BYPASS=true não é permitido com NODE_ENV=production.');
}
// Acesso exclusivo do proprietário (Issue #51): em produção, sem credencial válida o servidor não sobe.
if (!AUTH_DISABLED) assertOwnerAuthForStartup();
const PREVIEW_USER: CrmUser = { id: 'ai-studio-preview', name: 'Administrador (preview)', email: 'preview@local.test', role: 'admin', active: true };
const requireAuth: express.RequestHandler = AUTH_DISABLED
  ? (req, _res, next) => { (req as any).crmUser = PREVIEW_USER; next(); }
  : authenticateRequest;

// Rotas públicas de autenticação. Todo o restante da API exige sessão válida.
app.post('/api/auth/login', loginUser);
app.post('/api/auth/logout', logoutUser);
app.get('/api/auth/me', (req, res, next) => AUTH_DISABLED ? res.json({ user: PREVIEW_USER }) : whoAmI(req, res));
app.get('/api/users', requireAuth, listUsers);
app.post('/api/users', requireAuth, createUser);
app.use('/api', (req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/auth/')) return next();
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

let sock: ReturnType<typeof makeWASocket> | null = null;
let isConnected = false;
let isStarting = false;
let latestQr = '';
let reconnecting = false;
let lastConnectionDiagnosis: Record<string, any> | null = null;
let saveCredsQueue: Promise<void> = Promise.resolve();

type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

type PublicMediaAttachment = {
  id: string;
  kind: MediaKind;
  originalName: string;
  mimetype: string;
  size: number;
  url: string;
  createdAt: string;
};

type StoredMediaAttachment = PublicMediaAttachment & {
  storageName: string;
};

type StoredMessage = {
  id: string;
  fromMe: boolean;
  text: string;
  time: string;
  attachment?: PublicMediaAttachment;
  attachmentError?: string;
};

type StoredConversation = {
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

const conversations = new Map<string, StoredConversation>();
const ASSIGNMENTS_FILE = path.join(process.env.CRM_DATA_DIR || path.join(__dirname, 'data'), 'conversation-assignments.json');
type AssignmentRecord = { assignedTo: string | null; assignedName: string | null; assignedAt: string | null; status: 'queue' | 'in_progress' | 'waiting' | 'closed' };
const assignments = new Map<string, AssignmentRecord>();
function loadAssignments() {
  try {
    fs.mkdirSync(path.dirname(ASSIGNMENTS_FILE), { recursive: true });
    const rows = JSON.parse(fs.readFileSync(ASSIGNMENTS_FILE, 'utf8'));
    if (rows && typeof rows === 'object' && !Array.isArray(rows)) for (const [id, value] of Object.entries(rows)) {
      const item = value as any;
      if (item && ['queue', 'in_progress', 'waiting', 'closed'].includes(item.status)) assignments.set(id, { assignedTo: typeof item.assignedTo === 'string' ? item.assignedTo : null, assignedName: typeof item.assignedName === 'string' ? item.assignedName : null, assignedAt: typeof item.assignedAt === 'string' ? item.assignedAt : null, status: item.status });
    }
  } catch { /* Assignment file is created on first update. */ }
}
function saveAssignments() {
  fs.mkdirSync(path.dirname(ASSIGNMENTS_FILE), { recursive: true });
  const temp = ASSIGNMENTS_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(assignments), null, 2), { mode: 0o600 });
  fs.renameSync(temp, ASSIGNMENTS_FILE);
}
function withAssignment(conversation: StoredConversation): StoredConversation {
  const a = assignments.get(conversation.id);
  return { ...conversation, assignedTo: a?.assignedTo ?? null, assignedName: a?.assignedName ?? null, assignedAt: a?.assignedAt ?? null, status: a?.status ?? 'queue' };
}
function canViewConversation(user: CrmUser, conversation: StoredConversation) {
  const a = assignments.get(conversation.id);
  return user.role !== 'agent' || !a?.assignedTo || a.assignedTo === user.id;
}
function visibleConversations(user: CrmUser) { return [...conversations.values()].filter(c => canViewConversation(user, c)).map(withAssignment); }
function emitConversationEvent(event: string, payload: any, chatId: string) {
  const conversation = conversations.get(chatId); if (!conversation) return;
  for (const client of io.sockets.sockets.values()) { const user = client.data.crmUser as CrmUser | undefined; if (user && canViewConversation(user, conversation)) client.emit(event, payload); }
}
function emitAdminEvent(event: string, payload?: any) {
  emitToAdmins(io.sockets.sockets.values(), event, payload);
}
function emitConversationHistory() {
  for (const client of io.sockets.sockets.values()) { const user = client.data.crmUser as CrmUser | undefined; if (user) client.emit('whatsapp:history', visibleConversations(user)); }
}
function loadAssignmentsOnce() { loadAssignments(); }
loadAssignmentsOnce();

// Retry counters are kept outside the socket so they survive Baileys socket restarts.
const retryCounterEntries = new Map<string, { value: number; expiresAt: number }>();
const RETRY_COUNTER_TTL_MS = 60 * 60 * 1000;
const RETRY_COUNTER_LIMIT = 2000;
const msgRetryCounterCache = {
  get<T>(key: string): T | undefined {
    const entry = retryCounterEntries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      retryCounterEntries.delete(key);
      return undefined;
    }
    return entry.value as T;
  },
  set<T>(key: string, value: T): boolean {
    retryCounterEntries.delete(key);
    retryCounterEntries.set(key, { value: Number(value) || 0, expiresAt: Date.now() + RETRY_COUNTER_TTL_MS });
    while (retryCounterEntries.size > RETRY_COUNTER_LIMIT) {
      const oldestKey = retryCounterEntries.keys().next().value;
      if (!oldestKey) break;
      retryCounterEntries.delete(oldestKey);
    }
    return true;
  },
  del(key: string): boolean { return retryCounterEntries.delete(key); },
  flushAll(): void { retryCounterEntries.clear(); }
};

const retryMessageCache = new Map<string, any>();
const RETRY_MESSAGE_CACHE_LIMIT = 500;

function cacheMessageForRetry(message: any) {
  const id = message?.key?.id;
  const jid = message?.key?.remoteJid;
  if (!id || !jid || !message?.message) return;
  const entry = { message: message.message, timestamp: Date.now() };
  const keys = [`${jid}:${id}`];
  const alternateJid = message?.key?.remoteJidAlt;
  if (typeof alternateJid === 'string' && alternateJid) keys.push(`${alternateJid}:${id}`);
  for (const key of keys) {
    retryMessageCache.delete(key);
    retryMessageCache.set(key, entry);
  }
  while (retryMessageCache.size > RETRY_MESSAGE_CACHE_LIMIT) {
    const oldestKey = retryMessageCache.keys().next().value;
    if (!oldestKey) break;
    retryMessageCache.delete(oldestKey);
  }
}

function getCachedMessageForRetry(key: any) {
  const id = key?.id;
  const jid = key?.remoteJid;
  if (!id || !jid) return undefined;
  const cached = retryMessageCache.get(`${jid}:${id}`);
  if (cached) return cached.message;
  for (const [cacheKey, entry] of retryMessageCache) {
    if (cacheKey.endsWith(`:${id}`)) return entry.message;
  }
  return undefined;
}


type StoredContact = {
  id: string;
  jid: string;
  phone: string;
  whatsappName: string;
  crmName: string;
  updatedAt: string;
};

const DATA_DIR = process.env.CRM_DATA_DIR || path.join(__dirname, 'data');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
const MEDIA_DIR = process.env.CRM_MEDIA_DIR || path.join(DATA_DIR, 'media');
const MEDIA_INDEX_FILE = path.join(DATA_DIR, 'media-index.json');
const configuredMediaLimitMb = Number(process.env.WHATSAPP_MAX_INCOMING_MEDIA_MB || 50);
const MAX_INCOMING_MEDIA_BYTES = Math.min(200, Math.max(1, Number.isFinite(configuredMediaLimitMb) ? configuredMediaLimitMb : 50)) * 1024 * 1024;
const contacts = new Map<string, StoredContact>();
const mediaFiles = new Map<string, StoredMediaAttachment>();
const processingIncomingMessageIds = new Set<string>();

function contactKey(phone: string, jid: string) {
  return phone ? phone.replace(/\D/g, '') : jid;
}

function loadContacts() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(CONTACTS_FILE)) return;
    const rows = JSON.parse(fs.readFileSync(CONTACTS_FILE, 'utf8'));
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (row?.id && row?.jid) contacts.set(String(row.id), row as StoredContact);
      }
    }
  } catch (error) {
    console.error('[CRM][contacts] Não foi possível carregar cadastros:', error);
  }
}

function persistContacts() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tempFile = CONTACTS_FILE + '.tmp';
    fs.writeFileSync(tempFile, JSON.stringify([...contacts.values()], null, 2), 'utf8');
    fs.renameSync(tempFile, CONTACTS_FILE);
  } catch (error) {
    console.error('[CRM][contacts] Não foi possível salvar cadastros:', error);
    throw error;
  }
}

function upsertContact(input: { jid: string; phone?: string; whatsappName?: string }) {
  const phone = (input.phone || '').replace(/\D/g, '');
  const id = contactKey(phone, input.jid);
  const previous = contacts.get(id) || [...contacts.values()].find(c =>
    (phone && c.phone === phone) || c.jid === input.jid
  );
  const contact: StoredContact = {
    id: previous?.id || id,
    jid: input.jid || previous?.jid || '',
    phone: phone || previous?.phone || '',
    whatsappName: input.whatsappName?.trim() || previous?.whatsappName || '',
    crmName: previous?.crmName || '',
    updatedAt: new Date().toISOString()
  };
  contacts.set(contact.id, contact);
  persistContacts();
  return contact;
}

loadContacts();

function loadMediaIndex() {
  try {
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    if (!fs.existsSync(MEDIA_INDEX_FILE)) return;

    const rows = JSON.parse(fs.readFileSync(MEDIA_INDEX_FILE, 'utf8'));
    if (!Array.isArray(rows)) return;

    for (const row of rows) {
      const validId = typeof row?.id === 'string' && /^[0-9a-f-]{36}$/i.test(row.id);
      const validStorageName = typeof row?.storageName === 'string' && /^[0-9a-f-]{36}\.[a-z0-9]{1,12}$/i.test(row.storageName);
      if (!validId || !validStorageName || !['image', 'video', 'audio', 'document', 'sticker'].includes(row.kind)) continue;
      if (!Number.isFinite(Number(row.size)) || Number(row.size) < 0) continue;
      mediaFiles.set(row.id, row as StoredMediaAttachment);
    }
  } catch (error) {
    console.error('[CRM][media] Não foi possível carregar o índice de anexos:', error);
  }
}

function persistMediaIndex() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempFile = MEDIA_INDEX_FILE + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify([...mediaFiles.values()], null, 2), 'utf8');
  fs.renameSync(tempFile, MEDIA_INDEX_FILE);
}

loadMediaIndex();

// Cópia para as planilhas do OneDrive (só com CRM_STORAGE_BACKEND=planilhas).
// Os arquivos locais continuam sendo a fonte principal nesta etapa; o espelho lê este
// retrato periodicamente e grava em segundo plano o que mudou.
function storageSnapshot(): MirrorSnapshot {
  return {
    contacts: [...contacts.values()].map(c => ({ id: c.id, jid: c.jid, phone: c.phone, whatsappName: c.whatsappName, crmName: c.crmName, updatedAt: c.updatedAt })),
    conversations: [...conversations.values()].map(withAssignment).map(c => ({
      id: c.id, name: c.name, phone: c.phone, lastMessage: c.lastMessage, status: c.status ?? 'queue',
      assignedTo: c.assignedTo ?? null, assignedName: c.assignedName ?? null, assignedAt: c.assignedAt ?? null,
      messages: c.messages.map(m => ({ id: m.id, fromMe: m.fromMe, text: m.text, attachmentId: m.attachment?.id ?? null }))
    })),
    attachments: [...mediaFiles.values()].map(m => ({ id: m.id, kind: m.kind, originalName: m.originalName, mimetype: m.mimetype, filePath: path.join(MEDIA_DIR, m.storageName) }))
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

function applyRestoredHistory(result: RestoreResult) {
  let assignmentsChanged = false;
  for (const restored of result.conversations) {
    // Atribuição/status só vêm da planilha se o arquivo local não tiver nada para a conversa
    // (ex.: pasta de dados perdida). O arquivo local continua mandando quando existe.
    if (!assignments.has(restored.id) && (restored.assignedTo || restored.status !== 'queue')) {
      assignments.set(restored.id, { assignedTo: restored.assignedTo, assignedName: restored.assignedName, assignedAt: restored.assignedAt, status: restored.status });
      assignmentsChanged = true;
    }
  }
  if (assignmentsChanged) saveAssignments();
  const applied = mergeRestoredHistory<StoredMessage, StoredConversation>(
    conversations,
    result.conversations,
    (c, messages) => ({ id: c.id, name: c.name, phone: c.phone, lastMessage: c.lastMessage, time: timeFromIso(c.lastActivityAt), unread: 0, messages }),
    m => {
      const media = m.attachmentId ? mediaFiles.get(m.attachmentId) : undefined;
      return { id: m.id, fromMe: m.fromMe, text: m.text, time: timeFromIso(m.createdAt), ...(media ? { attachment: toPublicMediaAttachment(media) } : {}) };
    }
  );
  if (applied.conversationsAdded || applied.messagesAdded || assignmentsChanged) emitConversationHistory();
  return applied;
}

function emitStatus() {
  io.emit('whatsapp:status', {
    connected: isConnected,
    connecting: isStarting,
    status: isConnected ? 'connected' : isStarting ? 'connecting' : 'disconnected'
  });
}

function phoneFromJid(jid: string) {
  return (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@hosted'))
    ? jid.split('@')[0].split(':')[0]
    : '';
}

function validRecipientJid(jid: string) {
  // Inclui PN, LID e domínios hosted da linha atual do WhatsApp.
  return /^\d{5,20}(?::\d{1,3})?@(s\.whatsapp\.net|hosted|lid|hosted\.lid)$/.test(jid);
}

/**
 * WhatsApp passou a identificar muitos contatos por LID. Na linha 7 do Baileys,
 * o mapeamento PN -> LID é mantido no SignalRepository e deve ser preferido
 * quando estiver disponível; o número continua sendo mantido no cadastro do CRM.
 */
async function resolveRecipientJidFromPhone(phone: string): Promise<string | null> {
  if (!sock || !isConnected) throw new Error('WhatsApp não está conectado.');
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    throw new Error('Informe um telefone válido com código do país e DDD.');
  }

  const pnJid = digits + '@s.whatsapp.net';
  const matches = await sock.onWhatsApp(pnJid);
  const match = Array.isArray(matches)
    ? matches.find((entry: any) => entry?.exists && typeof entry?.jid === 'string')
    : undefined;

  if (!match?.jid) return null;

  const signalRepository = (sock as any).signalRepository;
  const lidMapping = signalRepository?.lidMapping;
  if (typeof lidMapping?.getLIDForPN === 'function') {
    try {
      const lidJid = await lidMapping.getLIDForPN(match.jid || pnJid);
      if (typeof lidJid === 'string' && (lidJid.endsWith('@lid') || lidJid.endsWith('@hosted.lid'))) {
        console.log('[WhatsApp][jid-resolution]', {
          inputType: 'phone',
          resolvedType: 'lid',
          mappingAvailable: true
        });
        return lidJid;
      }
    } catch (error) {
      console.warn('[WhatsApp][jid-resolution] Não foi possível resolver LID; usando PN:', error instanceof Error ? error.message : String(error));
    }
  }

  console.log('[WhatsApp][jid-resolution]', {
    inputType: 'phone',
    resolvedType: 's.whatsapp.net',
    mappingAvailable: false
  });
  return match.jid;
}

function formatTime(timestamp?: number) {
  return new Date(timestamp || Date.now()).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit'
  });
}

function unwrapMessage(message: any): any {
  let content = message?.message;
  for (let i = 0; i < 5 && content; i++) {
    const wrapped = content.ephemeralMessage?.message || content.viewOnceMessage?.message || content.viewOnceMessageV2?.message || content.viewOnceMessageV2Extension?.message || content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }
  return content || {};
}

function extractText(message: any): string {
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

function sanitizeIncomingFilename(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' && value.trim() ? value : fallback;
  const leaf = raw.replace(/\\/g, '/').split('/').pop() || fallback;
  const cleaned = leaf
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function normalizeIncomingMimeType(value: unknown, kind: MediaKind): string {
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

function extensionForIncomingMedia(kind: MediaKind, mimetype: string, originalName: string): string {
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

function getIncomingMediaDescriptor(message: any): { kind: MediaKind; originalName: string; mimetype: string; extension: string } | null {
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

  return {
    kind: candidate.kind,
    originalName,
    mimetype,
    extension: extensionForIncomingMedia(candidate.kind, mimetype, originalName)
  };
}

function toPublicMediaAttachment(media: StoredMediaAttachment): PublicMediaAttachment {
  const { storageName: _storageName, ...publicMedia } = media;
  return publicMedia;
}

async function downloadIncomingAttachment(message: any, currentSocket: any): Promise<PublicMediaAttachment | undefined> {
  const descriptor = getIncomingMediaDescriptor(message);
  if (!descriptor) return undefined;

  const id = randomUUID();
  const storageName = id + descriptor.extension;
  const tempPath = path.join(MEDIA_DIR, id + '.part');
  const finalPath = path.join(MEDIA_DIR, storageName);

  fs.mkdirSync(MEDIA_DIR, { recursive: true });

  const mediaStream = await downloadMediaMessage(
    message,
    'stream',
    {},
    {
      logger: baileysLogger,
      reuploadRequest: async (mediaMessage: any) => currentSocket.updateMediaMessage(mediaMessage)
    }
  );

  const output = fs.createWriteStream(tempPath, { flags: 'wx' });
  let totalBytes = 0;

  try {
    for await (const rawChunk of mediaStream as AsyncIterable<Buffer>) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalBytes += chunk.length;

      if (totalBytes > MAX_INCOMING_MEDIA_BYTES) {
        mediaStream.destroy();
        throw new Error(`Anexo excede o limite de ${Math.round(MAX_INCOMING_MEDIA_BYTES / 1024 / 1024)} MB.`);
      }

      if (!output.write(chunk)) await once(output, 'drain');
    }

    const finished = once(output, 'finish');
    output.end();
    await finished;
    await fs.promises.rename(tempPath, finalPath);

    const stored: StoredMediaAttachment = {
      id,
      kind: descriptor.kind,
      originalName: descriptor.originalName,
      mimetype: descriptor.mimetype,
      size: totalBytes,
      url: `/api/media/${id}`,
      createdAt: new Date().toISOString(),
      storageName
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

function isViewOnceMessage(message: any): boolean {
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

function isEphemeralMessage(message: any): boolean {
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

async function processIncomingMessage(item: any, type: string, currentSocket: any): Promise<void> {
  const messageTimestamp = Number(item?.messageTimestamp || 0) * 1000;
  if (type === 'append' && (!messageTimestamp || Date.now() - messageTimestamp > 2 * 60 * 1000)) return;

  const jid = item?.key?.remoteJid;
  if (!item?.message || !jid) return;
  if (jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast') || jid.endsWith('@g.us')) return;

  const messageId = typeof item.key.id === 'string' && item.key.id ? item.key.id : randomUUID();
  const processingKey = `${jid}:${messageId}`;
  if (processingIncomingMessageIds.has(processingKey)) return;
  processingIncomingMessageIds.add(processingKey);

  try {
    const viewOnce = isViewOnceMessage(item);
    const ephemeral = isEphemeralMessage(item);
    const detectedMedia = viewOnce ? null : getIncomingMediaDescriptor(item);
    const mediaDescriptor = ephemeral ? null : detectedMedia;
    const existingConversation = conversations.get(jid);
    const existingMessage = existingConversation?.messages.find(saved => saved.id === messageId);

    // Eventos notify/append podem repetir uma mensagem já processada. Não baixe novamente
    // um arquivo que já foi salvo; permita nova tentativa apenas quando a mídia não foi salva.
    if (existingMessage && (existingMessage.attachment || viewOnce || !mediaDescriptor)) return;

    const alternateJid = item.key?.remoteJidAlt;
    const phone = phoneFromJid(jid) || (typeof alternateJid === 'string' ? phoneFromJid(alternateJid) : '');
    console.log('[WhatsApp][incoming-chat]', {
      jidDomain: jid.split('@')[1] || 'unknown',
      hasPhoneJid: Boolean(phoneFromJid(jid)),
      hasAlternatePhone: Boolean(phone),
      hasPushName: Boolean(item.pushName?.trim()),
      fromMe: Boolean(item.key.fromMe)
    });

    const contact = upsertContact({ jid, phone, whatsappName: '' });
    const displayName = contact.whatsappName || contact.crmName || phone || 'Contato do WhatsApp';
    const text = viewOnce
      ? '[Mídia de visualização única — não armazenada]'
      : ephemeral && detectedMedia
        ? '[Mídia temporária — não armazenada]'
        : extractText(item);
    const time = formatTime(messageTimestamp);

    const conversation: StoredConversation = existingConversation || {
      id: jid,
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
        time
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
      conversation.messages.push(message);
      conversations.set(jid, conversation);

      // Registra a mensagem imediatamente para preservar a ordem da conversa,
      // mesmo quando o download do anexo demorar.
      emitConversationEvent('whatsapp:message', {
        chatId: jid,
        phone: conversation.phone,
        name: conversation.name,
        contact,
        ...message
      }, jid);
    } else {
      // Mensagem previamente recebida sem anexo: pode ser reprocessada para recuperar a mídia.
      conversations.set(jid, conversation);
    }

    if (!mediaDescriptor) return;

    try {
      const attachment = await downloadIncomingAttachment(item, currentSocket);
      if (!attachment) return;

      const savedMessage = conversation.messages.find(saved => saved.id === messageId);
      if (!savedMessage) return;

      savedMessage.attachment = attachment;
      delete savedMessage.attachmentError;

      emitConversationEvent('whatsapp:message-updated', {
        chatId: jid,
        id: messageId,
        attachment
      }, jid);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error('[CRM][media] Falha ao baixar anexo da mensagem:', { messageId, detail });

      const savedMessage = conversation.messages.find(saved => saved.id === messageId);
      if (!savedMessage) return;

      savedMessage.attachmentError = 'Não foi possível baixar este anexo. Peça ao contato para reenviar.';
      emitConversationEvent('whatsapp:message-updated', {
        chatId: jid,
        id: messageId,
        attachmentError: savedMessage.attachmentError
      }, jid);
    }
  } finally {
    processingIncomingMessageIds.delete(processingKey);
  }
}

async function getBaileysVersion(): Promise<[number, number, number]> {
  try {
    const result = await fetchLatestBaileysVersion();
    return result.version;
  } catch (error) {
    console.warn('Não foi possível consultar a versão mais recente do WhatsApp Web; usando fallback.', error);
    return [2, 3000, 1043857760];
  }
}

function cleanupSocket(target: ReturnType<typeof makeWASocket> | null) {
  if (!target) return;
  try {
    target.ev.removeAllListeners('connection.update');
    target.ev.removeAllListeners('creds.update');
    target.ev.removeAllListeners('messages.upsert');
    target.ev.removeAllListeners('contacts.upsert');
    target.ev.removeAllListeners('contacts.update');
    target.end(undefined);
  } catch {}
}

async function startWhatsApp(): Promise<{ status: string; qrGenerated?: boolean }> {
  if (sock || isStarting) {
    if (latestQr) {
      emitAdminEvent('whatsapp:qr', latestQr);
      return { status: 'Leia o QR Code', qrGenerated: true };
    }
    return { status: isConnected ? 'Conectado' : 'Conexão já iniciada.' };
  }

  isStarting = true;
  emitStatus();

  try {
    await saveCredsQueue;
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const credsFilePath = path.join(AUTH_DIR, 'creds.json');
    const hadCredsFile = fs.existsSync(credsFilePath);

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

    // Persiste imediatamente creds.json quando gerado pela primeira vez para garantir que
    // advSecretKey e signedIdentityKey nunca mudem ou se percam durante o fluxo de QR Code.
    if (!hadCredsFile) {
      saveCredsQueue = saveCredsQueue.then(() => saveCreds()).catch((err) => {
        console.error('[Baileys][initCreds] Erro ao persistir creds.json inicial:', err);
      });
      await saveCredsQueue;
    }

    const version = await getBaileysVersion();

    if (typeof makeWASocket !== 'function') {
      throw new TypeError(
        'A importação de @whiskeysockets/baileys não retornou makeWASocket como função. Confira a instalação das dependências.'
      );
    }

    console.log('[Baileys] Iniciando makeWASocket:', {
      version,
      authDir: AUTH_DIR,
      hadCredsFile,
      registered: Boolean(state.creds.registered),
      paired: Boolean(state.creds.me?.id)
    });

    const currentSocket = makeWASocket({
      version,
      auth: state,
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
    });

    sock = currentSocket;

    // Tratamento de eventos de erro no WebSocket subjacente do Baileys
    const rawWs = (currentSocket as any)?.ws;
    if (rawWs && typeof rawWs.on === 'function') {
      rawWs.on('error', (wsErr: Error) => {
        console.warn('[Baileys][ws] Evento no WebSocket:', wsErr?.message || String(wsErr));
      });
    }

    const syncWhatsAppContacts = (items: any[]) => {
      if (!Array.isArray(items) || items.length === 0) return;
      let changed = false;
      for (const item of items) {
        const jid = typeof item?.id === 'string' ? item.id : typeof item?.jid === 'string' ? item.jid : '';
        // "name" é o nome salvo na agenda sincronizada. "notify" é o pushName
        // do perfil e pode ser o nome da própria conta conectada; não usar como agenda.
        const whatsappName = typeof item?.name === 'string' ? item.name.trim() : '';
        if (!whatsappName) continue;
        if (!jid || !whatsappName) continue;

        const phone = phoneFromJid(jid) || (typeof item?.phoneNumber === 'string' ? item.phoneNumber.replace(/\D/g, '') : '');
        const existing = [...contacts.values()].find(contact =>
          contact.jid === jid || (phone && contact.phone === phone)
        );
        const id = existing?.id || contactKey(phone, jid);
        const updated: StoredContact = {
          id,
          jid,
          phone: phone || existing?.phone || '',
          whatsappName,
          crmName: existing?.crmName || '',
          updatedAt: new Date().toISOString()
        };
        contacts.set(id, updated);
        changed = true;

        for (const conversation of conversations.values()) {
          const matches = conversation.id === jid || (phone && conversation.phone.replace(/\D/g, '') === phone);
          if (matches) {
            conversation.name = whatsappName;
            emitConversationEvent('whatsapp:contact-updated', {
              chatId: conversation.id,
              name: whatsappName,
              whatsappName,
              phone: updated.phone
            }, conversation.id);
          }
        }
      }
      if (changed) persistContacts();
    };

    const ownWhatsAppName = String((state.creds.me as any)?.name || '').trim().toLocaleLowerCase('pt-BR');
    if (ownWhatsAppName) {
      let staleNamesRemoved = false;
      for (const contact of contacts.values()) {
        if (contact.whatsappName.trim().toLocaleLowerCase('pt-BR') === ownWhatsAppName) {
          contact.whatsappName = '';
          contact.updatedAt = new Date().toISOString();
          staleNamesRemoved = true;
          for (const conversation of conversations.values()) {
            if (conversation.phone && contact.phone && conversation.phone.replace(/\D/g, '') === contact.phone.replace(/\D/g, '')) {
              conversation.name = contact.crmName || contact.phone;
              emitConversationEvent('whatsapp:contact-updated', {
                chatId: conversation.id,
                name: conversation.name,
                whatsappName: '',
                clearWhatsappName: true,
                phone: contact.phone
              }, conversation.id);
            }
          }
        }
      }
      if (staleNamesRemoved) persistContacts();
    }

    currentSocket.ev.on('contacts.upsert', (items: any[]) => syncWhatsAppContacts(items));
    currentSocket.ev.on('contacts.update', (items: any[]) => syncWhatsAppContacts(items));

    currentSocket.ev.on('creds.update', () => {
      saveCredsQueue = saveCredsQueue
        .then(async () => {
          await saveCreds();
          console.log('[Baileys][creds.update] Credenciais salvas.');
        })
        .catch((credErr) => {
          console.error('[Baileys][creds.update] Erro ao salvar credenciais:', credErr);
        });
    });

    currentSocket.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      const errObj = lastDisconnect?.error as any;
      const statusCode = errObj?.output?.statusCode ?? errObj?.data?.statusCode ?? errObj?.statusCode;
      const errorMessage = errObj?.message || errObj?.output?.payload?.message || '';

      const diag: Record<string, any> = {
        timestamp: new Date().toISOString(),
        connection: connection ?? null,
        qrGenerated: Boolean(qr),
        // S7: sem prefixos de chaves nem número do WhatsApp no diagnóstico e nos logs.
        statusCode: statusCode ?? null,
        disconnectReasonName: statusCode !== undefined ? DisconnectReason[statusCode] || 'UNKNOWN' : null
      };

      if (errObj && statusCode !== DisconnectReason.restartRequired) {
        diag.disconnectReason = sanitizeExternalError(errorMessage);
        diag.lastDisconnectDate = lastDisconnect?.date ?? null;
      }

      lastConnectionDiagnosis = diag;
      console.log('[Baileys][connection.update]', JSON.stringify(diag));

      if (qr) {
        try {
          latestQr = await QRCode.toDataURL(qr);
          isStarting = false;
          console.log('[Baileys][QR] QR Code gerado com sucesso (DataURL length:', latestQr.length, ')');
          emitAdminEvent('whatsapp:qr', latestQr); // o QR permite parear o número: só administradores
          emitStatus();
        } catch (qrErr) {
          console.error('[Baileys][QR] Erro ao converter QR Code para DataURL:', qrErr);
          emitAdminEvent('whatsapp:error', `Erro ao gerar imagem do QR Code: ${qrErr instanceof Error ? qrErr.message : String(qrErr)}`);
        }
      }

      if (connection === 'connecting') {
        isStarting = true;
        emitStatus();
      }

      if (connection === 'open') {
        isConnected = true;
        isStarting = false;
        reconnecting = false;
        latestQr = '';
        console.log('[Baileys][connection.update] Conexão ABERTA com sucesso!');
        io.emit('whatsapp:connected');
        emitStatus();
      }

      if (connection === 'close') {
        await saveCredsQueue;

        // Baileys exige recriar o socket uma única vez após o pareamento inicial (código 515).
        if (statusCode === DisconnectReason.restartRequired && !reconnecting) {
          console.log('[Baileys][connection.update] Código 515 (restartRequired) recebido após pareamento. Aguardando escrita de credenciais e reiniciando socket...');
          cleanupSocket(currentSocket);
          if (sock === currentSocket) sock = null;
          isConnected = false;
          isStarting = false;
          reconnecting = true;
          setTimeout(() => {
            reconnecting = false;
            startWhatsApp().catch((err) => {
              console.error('[Baileys] Falha ao reiniciar sessão Baileys após pareamento:', err);
              io.emit('whatsapp:error', err instanceof Error ? err.message : 'Falha ao reiniciar conexão.');
            });
          }, 500);
          return;
        }

        cleanupSocket(currentSocket);
        if (sock === currentSocket) sock = null;
        isConnected = false;
        isStarting = false;
        latestQr = '';

        if (statusCode === DisconnectReason.loggedOut) {
          try {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            console.log('[Baileys] Sessão encerrada (loggedOut). Diretório .baileys_auth limpo.');
          } catch (error) {
            console.error('[Baileys] Não foi possível limpar as credenciais locais:', error);
          }
        }

        const reasonDetail = [
          statusCode !== undefined ? `statusCode=${statusCode} (${DisconnectReason[statusCode] || 'unknown'})` : null,
          errorMessage ? `detalhe="${sanitizeExternalError(errorMessage)}"` : null
        ]
          .filter(Boolean)
          .join(' | ');

        const reason = reasonDetail
          ? `Conexão fechada [${reasonDetail}]`
          : 'Conexão fechada sem código de encerramento adicional.';

        console.warn('[Baileys][connection.close] Encerrado:', reason);
        io.emit('whatsapp:disconnected', reason);
        emitStatus();
      }
    });

    currentSocket.ev.on('messages.upsert', ({ messages, type }) => {
      console.log('[WhatsApp][messages.upsert]', { type, count: messages?.length || 0 });
      // Preservar payloads originais antes dos filtros para permitir retry de descriptografia.
      for (const item of messages || []) cacheMessageForRetry(item);
      if (type !== 'notify' && type !== 'append') return;

      for (const item of messages || []) {
        void processIncomingMessage(item, type, currentSocket).catch(error => {
          console.error('[WhatsApp][messages.upsert] Falha ao processar mensagem recebida:', error);
        });
      }
    });

    currentSocket.ev.on('messages.update', (updates) => {
      for (const item of updates || []) {
        const update = item.update || {};
        if (typeof update.status !== 'number') continue;

        const statusNames: Record<number, string> = {
          0: 'failed',
          1: 'pending',
          2: 'sent',
          3: 'delivered',
          4: 'read',
          5: 'played'
        };
        const statusName = statusNames[update.status] || 'unknown';
        const stubCodes = Array.isArray((update as any).messageStubParameters)
          ? (update as any).messageStubParameters.map((value: unknown) => String(value)).slice(0, 5)
          : [];
        const messageId = item.key?.id || null;

        // O retorno de sendMessage() confirma apenas a aceitação inicial.
        // Este evento posterior informa se o WhatsApp marcou como enviado,
        // entregue, lido ou se houve falha (ex.: stub 463).
        console.log('[WhatsApp][message-status]', {
          id: messageId,
          status: update.status,
          statusName,
          stubCodes,
          messageStubType: (update as any).messageStubType ?? null,
          hasReceipt: Array.isArray((update as any).userReceipt) && (update as any).userReceipt.length > 0
        });

        if (messageId) {
          const owningConversation = [...conversations.values()].find(conversation => conversation.messages.some(message => message.id === messageId));
          if (owningConversation) emitConversationEvent('whatsapp:message-status', {
            id: messageId,
            status: update.status,
            statusName,
            errorCode: statusName === 'failed' && stubCodes.length ? stubCodes.join(',') : null
          }, owningConversation.id);
        }
      }
    });

    return { status: 'Aguardando QR Code ou confirmação de sessão...' };
  } catch (error) {
    sock = null;
    isStarting = false;
    emitStatus();
    console.error('[Baileys][startWhatsApp] Erro fatal ao iniciar:', error);
    throw error;
  }
}

app.get('/api/storage/status', storageStatusHandler(storage, currentUser, () => restoreStatus));

// S1: rota pública só diz que o processo está vivo. Estado e diagnóstico do WhatsApp ficam
// em /api/whatsapp/status, que exige sessão de administrador.
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/whatsapp/status', whatsappStatusHandler(() => ({
  connected: isConnected,
  connecting: isStarting,
  hasQr: Boolean(latestQr),
  socketAvailable: typeof makeWASocket === 'function',
  lastConnectionDiagnosis
}), currentUser));

app.post('/api/whatsapp/connect', async (req, res) => {
  if (currentUser(req).role !== 'admin') return res.status(403).json({ error: 'Somente o administrador pode conectar o WhatsApp.' });
  try {
    const result = await startWhatsApp();
    res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Erro ao iniciar WhatsApp.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/whatsapp/disconnect', async (req, res) => {
  if (currentUser(req).role !== 'admin') return res.status(403).json({ error: 'Somente o administrador pode desconectar o WhatsApp.' });
  const current = sock;
  sock = null;
  isConnected = false;
  isStarting = false;
  latestQr = '';

  try {
    if (current) {
      await current.logout();
      current.end(undefined);
    }
  } catch (error) {
    console.error('Erro ao desconectar:', error);
  }

  io.emit('whatsapp:disconnected', '');
  emitStatus();
  res.json({ ok: true });
});

app.get('/api/conversations', (req, res) => {
  res.json(visibleConversations(currentUser(req)));
});

app.post('/api/conversations/:id/claim', (req, res) => {
  const actor = currentUser(req);
  const conversation = conversations.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const current = assignments.get(conversation.id);
  if (current?.assignedTo && current.assignedTo !== actor.id && actor.role === 'agent') return res.status(409).json({ error: 'Este atendimento já está com outro atendente.' });
  assignments.set(conversation.id, { assignedTo: actor.id, assignedName: actor.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
  saveAssignments(); emitConversationHistory();
  return res.json({ ok: true, conversation: withAssignment(conversation) });
});

app.post('/api/conversations/:id/assign', async (req, res) => {
  const actor = currentUser(req);
  if (actor.role === 'agent') return res.status(403).json({ error: 'Somente supervisores e administradores podem transferir atendimentos.' });
  const conversation = conversations.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const targetId = typeof req.body?.userId === 'string' ? req.body.userId : '';
  if (!targetId) assignments.set(conversation.id, { assignedTo: null, assignedName: null, assignedAt: null, status: 'queue' });
  else {
    const target = await activeUserById(targetId);
    if (!target || target.role !== 'agent') return res.status(400).json({ error: 'Selecione um atendente ativo válido.' });
    assignments.set(conversation.id, { assignedTo: target.id, assignedName: target.name, assignedAt: new Date().toISOString(), status: 'in_progress' });
  }
  saveAssignments(); emitConversationHistory();
  return res.json({ ok: true, conversation: withAssignment(conversation) });
});

app.post('/api/conversations/:id/status', (req, res) => {
  const actor = currentUser(req);
  const conversation = conversations.get(req.params.id);
  if (!conversation) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const current = assignments.get(conversation.id);
  if (actor.role === 'agent' && current?.assignedTo !== actor.id) return res.status(403).json({ error: 'Este atendimento não está atribuído a você.' });
  const status = req.body?.status;
  if (!['in_progress', 'waiting', 'closed', 'queue'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  assignments.set(conversation.id, { assignedTo: current?.assignedTo ?? null, assignedName: current?.assignedName ?? null, assignedAt: current?.assignedAt ?? null, status });
  saveAssignments(); emitConversationHistory();
  return res.json({ ok: true, conversation: withAssignment(conversation) });
});

app.get('/api/media/:id', (req, res) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador de anexo inválido.' });
  }

  const media = mediaFiles.get(id);
  if (!media) return res.status(404).json({ error: 'Anexo não encontrado.' });
  const actor = currentUser(req);
  if (actor.role === 'agent') {
    const owningConversation = [...conversations.values()].find(conversation => conversation.messages.some(message => message.attachment?.id === id));
    if (!owningConversation || !canViewConversation(actor, owningConversation)) return res.status(403).json({ error: 'Você não tem acesso a este anexo.' });
  }

  const mediaRoot = path.resolve(MEDIA_DIR);
  const filePath = path.resolve(MEDIA_DIR, media.storageName);
  if (!filePath.startsWith(mediaRoot + path.sep)) {
    return res.status(400).json({ error: 'Caminho de anexo inválido.' });
  }

  if (!fs.existsSync(filePath) || !fs.lstatSync(filePath).isFile()) {
    return res.status(404).json({ error: 'Arquivo do anexo não está disponível no armazenamento.' });
  }

  const disposition = ['image', 'video', 'audio', 'sticker'].includes(media.kind) ? 'inline' : 'attachment';
  const safeFallbackName = media.originalName.replace(/["\\\\\r\n]/g, '_');
  res.setHeader('Content-Type', media.mimetype);
  res.setHeader('Content-Length', String(fs.statSync(filePath).size));
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeFallbackName}"; filename*=UTF-8''${encodeURIComponent(media.originalName)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');

  const stream = fs.createReadStream(filePath);
  stream.on('error', error => {
    console.error('[CRM][media] Erro ao ler anexo:', { id, detail: error.message });
    if (!res.headersSent) res.status(500).json({ error: 'Não foi possível ler o anexo.' });
    else res.destroy(error);
  });
  stream.pipe(res);
});

app.post('/api/contacts/start', async (req, res) => {
  if (!sock || !isConnected) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.replace(/\D/g, '') : '';
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
  if (phone.length < 10 || phone.length > 15) {
    return res.status(400).json({ error: 'Informe o telefone com código do país e DDD.' });
  }
  try {
    const jid = await resolveRecipientJidFromPhone(phone);
    if (!jid) return res.status(422).json({ error: 'Este número não foi encontrado no WhatsApp. Confira o número e tente novamente.' });
    const contact = upsertContact({ jid, phone, whatsappName: '' });
    if (name) {
      const updated = { ...contact, crmName: name, updatedAt: new Date().toISOString() };
      contacts.set(updated.id, updated);
      persistContacts();
    }
    const saved = contacts.get(contact.id) || contact;
    const displayName = saved.whatsappName || saved.crmName || phone;
    const existing = conversations.get(jid);
    if (!existing) {
      const conversation: StoredConversation = { id: jid, name: displayName, phone, lastMessage: 'Conversa iniciada pelo CRM', time: formatTime(), unread: 0, messages: [] };
      conversations.set(jid, conversation);
    } else {
      existing.phone = phone;
      existing.name = displayName;
      conversations.set(jid, existing);
    }
    emitConversationHistory();
    res.json({ ok: true, jid, phone, name: displayName, whatsappName: saved.whatsappName });
  } catch (error) {
    console.error('[CRM][contacts/start] Falha ao iniciar conversa:', error);
    res.status(502).json({ error: error instanceof Error ? error.message : 'Não foi possível validar o número no WhatsApp.' });
  }
});

app.get('/api/contacts', (req, res) => {
  const actor = currentUser(req);
  if (actor.role !== 'agent') return res.json([...contacts.values()]);
  const allowed = new Set(visibleConversations(actor).map(conversation => conversation.phone.replace(/\D/g, '')).filter(Boolean));
  res.json([...contacts.values()].filter(contact => allowed.has(contact.phone.replace(/\D/g, ''))));
});

app.put('/api/contacts/:id', async (req, res) => {
  const id = req.params.id;
  const actor = currentUser(req);
  if (actor.role === 'agent') {
    const linked = [...conversations.values()].find(conversation => conversation.id === id || conversation.phone === id || conversation.id === contacts.get(id)?.jid);
    if (!linked || !canViewConversation(actor, linked)) return res.status(403).json({ error: 'Você não tem acesso a este contato.' });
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

  try {
    let resolvedJid = existing?.jid || (id.includes('@') ? id : '');
    const knownCurrentPhone = existing?.phone || phoneFromJid(id) || '';
    const phoneUnchanged = req.body?.phoneUnchanged === true && Boolean(phone);
    if (phone && phone !== knownCurrentPhone && !phoneUnchanged) {
      if (!sock || !isConnected) {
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
    res.status(500).json({ error: error instanceof Error ? error.message : 'Não foi possível salvar o contato.' });
  }
});

app.post('/api/messages/send-media', express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
  if (!sock || !isConnected) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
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
  try {
    let recipientJid = '';
    if (digits.length >= 10 && digits.length <= 15) {
      const resolved = await resolveRecipientJidFromPhone(digits);
      if (resolved) recipientJid = resolved;
      else if (validRecipientJid(requestedJid)) recipientJid = requestedJid;
      else return res.status(422).json({ error: 'O WhatsApp não confirmou este número como destinatário.' });
    } else if (validRecipientJid(requestedJid)) recipientJid = requestedJid;
    else return res.status(422).json({ error: 'Esta conversa não possui um destinatário válido para envio.' });
    const linkedConversation = [...conversations.values()].find(conversation => conversation.id === requestedJid || (digits && conversation.phone.replace(/\D/g, '') === digits));
    if (!linkedConversation || !canViewConversation(actor, linkedConversation)) return res.status(403).json({ error: 'Você não tem acesso a este atendimento.' });
    const buffer = req.body as Buffer;
    const payload: Record<string, any> = kind === 'image' ? { image: buffer, mimetype, ...(caption ? { caption } : {}) } : kind === 'video' ? { video: buffer, mimetype, ...(caption ? { caption } : {}) } : kind === 'audio' ? { audio: buffer, mimetype, ptt: false } : { document: buffer, mimetype, fileName: originalName, ...(caption ? { caption } : {}) };
    const id = randomUUID();
    const storageName = id + extensionForIncomingMedia(kind, mimetype, originalName);
    const finalPath = path.join(MEDIA_DIR, storageName);
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    await fs.promises.writeFile(finalPath, buffer, { flag: 'wx' });
    const stored: StoredMediaAttachment = { id, kind, originalName, mimetype, size: buffer.length, url: '/api/media/' + id, createdAt: new Date().toISOString(), storageName };
    try {
      mediaFiles.set(id, stored);
      persistMediaIndex();
      const sent = await sock.sendMessage(recipientJid, payload as any);
      if (sent) cacheMessageForRetry(sent);
      if (!sent?.key?.id) throw new Error('O WhatsApp não confirmou o envio do arquivo.');
      return res.json({ ok: true, id: sent.key.id, jid: recipientJid, status: 'sent_to_whatsapp', attachment: toPublicMediaAttachment(stored) });
    } catch (error) {
      mediaFiles.delete(id);
      await fs.promises.rm(finalPath, { force: true }).catch(() => undefined);
      try { persistMediaIndex(); } catch (persistError) { console.error('[CRM][media] Falha ao reverter índice:', persistError); }
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Não foi possível enviar o arquivo.';
    console.error('[WhatsApp][send-media] Falha no envio:', error);
    return res.status(502).json({ error: message });
  }
});
app.post('/api/messages/send', async (req, res) => {
  if (!sock || !isConnected) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
  const { jid: requestedJid, to, text } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Informe o texto da mensagem.' });

  const requested = typeof requestedJid === 'string' ? requestedJid.trim() : '';
  const digits = typeof to === 'string' ? to.replace(/\D/g, '') : '';
  const actor = currentUser(req);
  let recipientJid = '';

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

    const linkedConversation = [...conversations.values()].find(conversation => conversation.id === requested || (digits && conversation.phone.replace(/\D/g, '') === digits));
    if (!linkedConversation || !canViewConversation(actor, linkedConversation)) return res.status(403).json({ error: 'Você não tem acesso a este atendimento.' });

    console.log('[WhatsApp][send] Resolved recipient', {
      source: requested.endsWith('@lid') ? 'saved-lid' : digits.length > 0 ? 'phone-mapping' : 'saved-jid',
      destinationType: recipientJid.split('@')[1] || 'unknown',
      hasPhone: digits.length > 0
    });
    const sent = await sock.sendMessage(recipientJid, { text: text.trim() });
    if (sent) cacheMessageForRetry(sent); // Disponibiliza a mensagem enviada para retries de outros dispositivos.
    if (!sent?.key?.id) return res.status(502).json({ error: 'O WhatsApp não confirmou o envio da mensagem.' });
    res.json({ ok: true, id: sent.key.id, jid: recipientJid, status: 'sent_to_whatsapp' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Não foi possível enviar a mensagem.';
    console.error('[WhatsApp][send] Falha ao resolver ou enviar destinatário:', error);
    res.status(502).json({ error: message });
  }
});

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

io.on('connection', (socket) => {
  socket.emit('whatsapp:status', {
    connected: isConnected,
    connecting: isStarting,
    status: isConnected ? 'connected' : isStarting ? 'connecting' : 'disconnected'
  });

  if (latestQr && socket.data.crmUser?.role === 'admin') socket.emit('whatsapp:qr', latestQr);
  socket.emit('whatsapp:history', visibleConversations(socket.data.crmUser as CrmUser));
});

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
    // Libera a trava do espelho ao sair; se o processo morrer sem isso, a próxima partida
    // detecta que o dono da trava não existe mais.
    process.once('exit', () => storage.mirror?.stop());
    try {
      const credsFile = path.join(AUTH_DIR, 'creds.json');
      if (fs.existsSync(credsFile)) {
        const saved = JSON.parse(fs.readFileSync(credsFile, 'utf-8'));
        if (saved?.me?.id) {
          console.log('[Baileys] Sessão pareada encontrada em .baileys_auth. Reconectando automaticamente...');
          startWhatsApp().catch((err) => {
            console.warn('[Baileys] Não foi possível retomar sessão automaticamente:', err?.message || err);
          });
        }
      }
    } catch {}
  });
}

startServer().catch((error) => {
  console.error('Falha ao iniciar o servidor:', error);
  process.exit(1);
});
