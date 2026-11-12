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
  fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';
import P from 'pino';
import QRCode from 'qrcode';
import { createServer as createViteServer } from 'vite';

const makeWASocket: typeof baileysMakeWASocket =
  typeof baileysMakeWASocket === 'function'
    ? baileysMakeWASocket
    : typeof baileysDefault === 'function'
      ? baileysDefault
      : (baileysDefault as any)?.default || (baileysDefault as any)?.makeWASocket;

const baileysLogger = P({ level: 'silent' });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });

app.use(cors());
app.use(express.json({ limit: '1mb' }));

const PORT = Number(process.env.PORT || 3000);
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || path.join(__dirname, '.baileys_auth');

let sock: ReturnType<typeof makeWASocket> | null = null;
let isConnected = false;
let isStarting = false;
let latestQr = '';
let reconnecting = false;
let lastConnectionDiagnosis: Record<string, any> | null = null;
let saveCredsQueue: Promise<void> = Promise.resolve();

type StoredMessage = {
  id: string;
  fromMe: boolean;
  text: string;
  time: string;
};

type StoredConversation = {
  id: string;
  name: string;
  phone: string;
  lastMessage: string;
  time: string;
  unread: number;
  messages: StoredMessage[];
};

const conversations = new Map<string, StoredConversation>();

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
const contacts = new Map<string, StoredContact>();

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
    const wrapped = content.ephemeralMessage?.message || content.viewOnceMessage?.message || content.viewOnceMessageV2?.message || content.documentWithCaptionMessage?.message;
    if (!wrapped) break;
    content = wrapped;
  }
  return content || {};
}

function extractText(message: any): string {
  const content = unwrapMessage(message);
  const text = content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || content.videoMessage?.caption || content.documentMessage?.caption || content.documentMessage?.fileName || content.buttonsResponseMessage?.selectedDisplayText || content.listResponseMessage?.title || content.listResponseMessage?.singleSelectReply?.selectedRowId || content.templateButtonReplyMessage?.selectedDisplayText || content.interactiveResponseMessage?.body?.text;
  if (typeof text === 'string' && text.trim()) return text.trim();
  if (content.imageMessage) return '[Imagem recebida]';
  if (content.videoMessage) return '[Vídeo recebido]';
  if (content.audioMessage) return '[Áudio recebido]';
  if (content.stickerMessage) return '[Figurinha recebida]';
  if (content.documentMessage) return '[Documento recebido]';
  if (content.locationMessage || content.liveLocationMessage) return '[Localização recebida]';
  if (content.contactMessage || content.contactsArrayMessage) return '[Contato recebido]';
  if (content.pollCreationMessage || content.pollCreationMessageV2 || content.pollCreationMessageV3) return '[Enquete recebida]';
  return '[Mensagem não textual]';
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
    target.end(undefined);
  } catch {}
}

async function startWhatsApp(): Promise<{ status: string; qrGenerated?: boolean }> {
  if (sock || isStarting) {
    if (latestQr) {
      io.emit('whatsapp:qr', latestQr);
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

    const advFp = String(state.creds.advSecretKey || '').slice(0, 8);
    const identFp = Buffer.from(state.creds.signedIdentityKey.public).toString('base64').slice(0, 8);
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
      meId: state.creds.me?.id || null,
      advSecretKeyFp: advFp,
      identityKeyFp: identFp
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

    currentSocket.ev.on('creds.update', () => {
      saveCredsQueue = saveCredsQueue
        .then(async () => {
          await saveCreds();
          console.log('[Baileys][creds.update] Credenciais salvas em', AUTH_DIR, {
            meId: state.creds.me?.id || null,
            advSecretKeyFp: String(state.creds.advSecretKey || '').slice(0, 8)
          });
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

      const qrParts = qr ? qr.split(',') : [];
      const qrIdentityFp = qrParts[2] ? qrParts[2].slice(0, 8) : null;
      const qrAdvFp = qrParts[3] ? qrParts[3].slice(0, 8) : null;

      const diag: Record<string, any> = {
        timestamp: new Date().toISOString(),
        connection: connection ?? null,
        qrGenerated: Boolean(qr),
        qrLength: qr ? qr.length : 0,
        qrAdvSecretFp: qrAdvFp,
        qrIdentityFp,
        stateAdvSecretFp: String(state.creds.advSecretKey || '').slice(0, 8),
        stateIdentityFp: Buffer.from(state.creds.signedIdentityKey.public).toString('base64').slice(0, 8),
        statusCode: statusCode ?? null,
        disconnectReasonName: statusCode !== undefined ? DisconnectReason[statusCode] || 'UNKNOWN' : null
      };

      if (errObj && statusCode !== DisconnectReason.restartRequired) {
        diag.disconnectReason = errorMessage || null;
        diag.lastDisconnectDate = lastDisconnect?.date ?? null;
      }

      lastConnectionDiagnosis = diag;
      console.log('[Baileys][connection.update]', JSON.stringify(diag));

      if (qr) {
        try {
          latestQr = await QRCode.toDataURL(qr);
          isStarting = false;
          console.log('[Baileys][QR] QR Code gerado com sucesso (DataURL length:', latestQr.length, ')');
          io.emit('whatsapp:qr', latestQr);
          emitStatus();
        } catch (qrErr) {
          console.error('[Baileys][QR] Erro ao converter QR Code para DataURL:', qrErr);
          io.emit('whatsapp:error', `Erro ao gerar imagem do QR Code: ${qrErr instanceof Error ? qrErr.message : String(qrErr)}`);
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
          errorMessage ? `detalhe="${errorMessage}"` : null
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
      for (const item of messages) {
        // Eventos append podem incluir histórico sincronizado; importar apenas itens recentes.
        const messageTimestamp = Number(item.messageTimestamp || 0) * 1000;
        if (type === 'append' && (!messageTimestamp || Date.now() - messageTimestamp > 2 * 60 * 1000)) continue;
        const jid = item.key?.remoteJid;
        if (!item.message || !jid) continue;
        // Canais/newsletters, status e listas de transmissão não são chats individuais.
        if (jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast') || jid.endsWith('@g.us')) continue;
        const alternateJid = (item.key as any)?.remoteJidAlt;
        const phone = phoneFromJid(jid) || (typeof alternateJid === 'string' ? phoneFromJid(alternateJid) : '');
        console.log('[WhatsApp][incoming-chat]', { jidDomain: jid.split('@')[1] || 'unknown', hasPhoneJid: Boolean(phoneFromJid(jid)), hasAlternatePhone: Boolean(phone), hasPushName: Boolean(item.pushName?.trim()), fromMe: Boolean(item.key.fromMe) });
        const id = jid;
        const contact = upsertContact({ jid, phone, whatsappName: item.pushName || '' });
        const displayName = contact.crmName || contact.whatsappName || phone || 'Contato do WhatsApp';
        const text = extractText(item);
        const time = formatTime(Number(item.messageTimestamp) * 1000);
        const message: StoredMessage = { id: item.key.id || String(Date.now()), fromMe: Boolean(item.key.fromMe), text, time };
        const existing = conversations.get(id);
        const fallbackName = phone || 'Contato do WhatsApp';
        const conversation: StoredConversation = existing || { id, name: displayName || fallbackName, phone, lastMessage: text, time, unread: 0, messages: [] };
        if (conversation.messages.some((saved) => saved.id === message.id)) continue;
        conversation.name = displayName || conversation.name;
        conversation.phone = phone || conversation.phone;
        conversation.lastMessage = text;
        conversation.time = time;
        if (!message.fromMe) conversation.unread += 1;
        conversation.messages.push(message);
        conversations.set(id, conversation);
        io.emit('whatsapp:message', { chatId: id, phone: conversation.phone, name: conversation.name, contact, ...message });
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
          io.emit('whatsapp:message-status', {
            id: messageId,
            status: update.status,
            statusName,
            errorCode: statusName === 'failed' && stubCodes.length ? stubCodes.join(',') : null
          });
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

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    connected: isConnected,
    connecting: isStarting,
    hasQr: Boolean(latestQr),
    socketAvailable: typeof makeWASocket === 'function',
    lastConnectionDiagnosis
  });
});

app.post('/api/whatsapp/connect', async (_req, res) => {
  try {
    const result = await startWhatsApp();
    res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Erro ao iniciar WhatsApp.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/whatsapp/disconnect', async (_req, res) => {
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

app.get('/api/conversations', (_req, res) => {
  res.json([...conversations.values()]);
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
    const displayName = saved.crmName || saved.whatsappName || phone;
    const existing = conversations.get(jid);
    if (!existing) {
      const conversation: StoredConversation = { id: jid, name: displayName, phone, lastMessage: 'Conversa iniciada pelo CRM', time: formatTime(), unread: 0, messages: [] };
      conversations.set(jid, conversation);
    } else {
      existing.phone = phone;
      existing.name = displayName;
      conversations.set(jid, existing);
    }
    io.emit('whatsapp:history', [...conversations.values()]);
    res.json({ ok: true, jid, phone, name: displayName, whatsappName: saved.whatsappName });
  } catch (error) {
    console.error('[CRM][contacts/start] Falha ao iniciar conversa:', error);
    res.status(502).json({ error: error instanceof Error ? error.message : 'Não foi possível validar o número no WhatsApp.' });
  }
});

app.get('/api/contacts', (_req, res) => {
  res.json([...contacts.values()]);
});

app.put('/api/contacts/:id', async (req, res) => {
  const id = req.params.id;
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

    const displayName = updated.crmName || updated.whatsappName || updated.phone || 'Contato do WhatsApp';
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
      io.emit('whatsapp:contact-updated', {
        chatId: conversationId,
        contact: updated,
        name: displayName,
        phone: updated.phone
      });
    }

    res.json({ ok: true, contact: updated, name: displayName, phone: updated.phone });
  } catch (error) {
    console.error('[CRM][contacts] Falha ao validar/salvar cadastro:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Não foi possível salvar o contato.' });
  }
});

app.post('/api/messages/send', async (req, res) => {
  if (!sock || !isConnected) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
  const { jid: requestedJid, to, text } = req.body || {};
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Informe o texto da mensagem.' });

  const requested = typeof requestedJid === 'string' ? requestedJid.trim() : '';
  const digits = typeof to === 'string' ? to.replace(/\D/g, '') : '';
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

io.on('connection', (socket) => {
  socket.emit('whatsapp:status', {
    connected: isConnected,
    connecting: isStarting,
    status: isConnected ? 'connected' : isStarting ? 'connecting' : 'disconnected'
  });

  if (latestQr) socket.emit('whatsapp:qr', latestQr);
  socket.emit('whatsapp:history', [...conversations.values()]);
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
