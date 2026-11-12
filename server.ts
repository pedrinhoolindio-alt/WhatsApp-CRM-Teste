import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import makeWASocket, {
  DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion
} from 'baileys';
import P from 'pino';
import QRCode from 'qrcode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const PORT = Number(process.env.PORT || 3001);
const AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || path.join(__dirname, '.baileys_auth');
let sock: ReturnType<typeof makeWASocket> | null = null;
let isConnected = false;
let isStarting = false;
let latestQr = '';
type StoredMessage = { id: string; fromMe: boolean; text: string; time: string };
type StoredConversation = { id: string; name: string; phone: string; lastMessage: string; time: string; unread: number; messages: StoredMessage[] };
const conversations = new Map<string, StoredConversation>();

function emitStatus() {
  io.emit('whatsapp:status', { connected: isConnected, connecting: isStarting });
}

function phoneFromJid(jid: string) {
  return jid.split('@')[0].split(':')[0];
}

function formatTime(value?: number) {
  return new Date(value || Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function textFromMessage(message: any): string {
  const content = message?.message;
  if (!content) return '[Mensagem não textual]';
  return content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.documentMessage?.title
    || '[Mensagem não textual]';
}

async function startWhatsApp() {
  if (sock || isStarting) return { status: 'Conexão já iniciada.' };
  isStarting = true;
  emitStatus();
  try {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      auth: state,
      logger: P({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Conversa CRM', 'Chrome', '1.0.0'],
      markOnlineOnConnect: false,
      syncFullHistory: false
    });

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        latestQr = await QRCode.toDataURL(qr);
        io.emit('whatsapp:qr', latestQr);
      }
      if (connection === 'open') {
        isConnected = true;
        isStarting = false;
        latestQr = '';
        io.emit('whatsapp:connected');
        emitStatus();
      }
      if (connection === 'close') {
        isConnected = false;
        isStarting = false;
        const code = (lastDisconnect?.error as any)?.output?.statusCode;
        sock = null;
        io.emit('whatsapp:disconnected', code === DisconnectReason.loggedOut ? 'Sessão encerrada no WhatsApp.' : 'Conexão fechada. Tente conectar novamente.');
        emitStatus();
      }
    });
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const item of messages) {
        if (!item.message || !item.key.remoteJid || item.key.remoteJid === 'status@broadcast') continue;
        const jid = item.key.remoteJid;
        const phone = phoneFromJid(jid);
        const id = jid;
        const text = textFromMessage(item);
        const time = formatTime(Number(item.messageTimestamp) * 1000);
        const message: StoredMessage = {
          id: item.key.id || String(Date.now()),
          fromMe: Boolean(item.key.fromMe),
          text,
          time
        };
        const existing = conversations.get(id);
        const next: StoredConversation = existing || {
          id, name: phone, phone, lastMessage: text, time, unread: 0, messages: []
        };
        next.lastMessage = text;
        next.time = time;
        next.unread = item.key.fromMe ? next.unread : next.unread + 1;
        next.messages.push(message);
        conversations.set(id, next);
        io.emit('whatsapp:message', { chatId: id, phone, name: next.name, ...message });
      }
    });
    return { status: 'Aguardando QR Code...' };
  } catch (error) {
    isStarting = false;
    sock = null;
    emitStatus();
    throw error;
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, connected: isConnected, connecting: isStarting });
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
  try {
    if (sock) {
      await sock.logout();
      sock.end(undefined);
    }
  } catch (error) {
    console.error('Erro ao desconectar:', error);
  }
  sock = null;
  isConnected = false;
  isStarting = false;
  latestQr = '';
  io.emit('whatsapp:disconnected', '');
  emitStatus();
  res.json({ ok: true });
});

app.get('/api/conversations', (_req, res) => {
  res.json([...conversations.values()]);
});

app.post('/api/messages/send', async (req, res) => {
  if (!sock || !isConnected) return res.status(409).json({ error: 'WhatsApp não está conectado.' });
  const { to, text } = req.body || {};
  if (typeof to !== 'string' || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Informe o telefone e o texto da mensagem.' });
  }
  const digits = to.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return res.status(400).json({ error: 'Número de telefone inválido.' });
  try {
    const jid = digits + '@s.whatsapp.net';
    const sent = await sock.sendMessage(jid, { text: text.trim() });
    res.json({ ok: true, id: sent?.key.id || String(Date.now()) });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Não foi possível enviar a mensagem.';
    res.status(500).json({ error: message });
  }
});

io.on('connection', (socket) => {
  socket.emit('whatsapp:status', { connected: isConnected, connecting: isStarting });
  if (latestQr) socket.emit('whatsapp:qr', latestQr);
  socket.emit('whatsapp:history', [...conversations.values()]);
});

const distPath = path.join(__dirname, 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('*', (_req, res) => res.sendFile(path.join(distPath, 'index.html')));
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('WhatsApp CRM server listening on port ' + PORT);
});