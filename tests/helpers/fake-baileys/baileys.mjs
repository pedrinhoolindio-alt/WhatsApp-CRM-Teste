// Dublê do @whiskeysockets/baileys para testar o ciclo de conexão do servidor real sem rede,
// sem conta e sem número de telefone. O teste controla os sockets por um servidor HTTP local
// (FAKE_BAILEYS_CONTROL_PORT, só em 127.0.0.1). Todo pedido precisa do cabeçalho
// x-fake-token igual a FAKE_BAILEYS_CONTROL_TOKEN (segredo aleatório gerado pelo teste):
//   GET  /state                     -> sockets criados e o que aconteceu com cada um
//   POST /emit {socket, event, data} -> emite um evento no socket (socket: número ou "last")
//   POST /end  {socket, statusCode}  -> fecha o socket como o Baileys faz (connection.update close)
//   POST /shutdown                  -> fecha este servidor de controle (responde depois de fechado)
//   POST /config {lidForPn}           -> onWhatsApp confirma qualquer número e o mapeamento
//                                      PN -> LID do SignalRepository devolve lidForPn[pnJid]
//   POST /auth {hold, fail}         -> hold: true segura o próximo useMultiFileAuthState até
//                                      /auth {hold: false}; fail: n faz as próximas n chamadas falharem
// O servidor de controle não segura o processo aberto (unref).
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';

// Mesmos códigos do Baileys 7 (Types/index.js), com o mapa reverso de enum do TypeScript.
export const DisconnectReason = {};
for (const [name, code] of [['connectionClosed', 428], ['connectionLost', 408], ['connectionReplaced', 440], ['timedOut', 408],
  ['loggedOut', 401], ['badSession', 500], ['restartRequired', 515], ['multideviceMismatch', 411], ['forbidden', 403], ['unavailableService', 503]]) {
  DisconnectReason[name] = code;
  DisconnectReason[code] = name;
}

const sockets = [];
let authStateCalls = 0;
let authHold = null; // { promise, release } enquanto o teste segura a leitura das credenciais
let authHeld = 0;
let authFailures = 0;
let lidForPn = null; // { [pnJid]: lidJid } quando o teste liga a resolução de números

export async function useMultiFileAuthState(dir) {
  authStateCalls++;
  if (authFailures > 0) {
    authFailures--;
    throw new Error('Falha simulada ao ler as credenciais.');
  }
  if (authHold) {
    authHeld++;
    await authHold.promise;
    authHeld--;
  }
  const file = path.join(dir, 'creds.json');
  const creds = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { registered: false };
  return {
    state: { creds, keys: {} },
    saveCreds: async () => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(creds));
    }
  };
}

export async function fetchLatestBaileysVersion() {
  return { version: [2, 3000, 1], isLatest: true };
}

// Download de mídia sintético: devolve bytes fixos e conta as chamadas (em /state).
let mediaDownloads = 0;
export async function downloadMediaMessage() {
  mediaDownloads++;
  return Readable.from([Buffer.from('midia-sintetica-do-duble')]);
}

/** Conteúdo da mensagem como o WhatsApp devolve no eco de um envio próprio. */
function ownMessage(content) {
  if (typeof content.text === 'string') return { conversation: content.text };
  const caption = content.caption ? { caption: content.caption } : {};
  if (content.image) return { imageMessage: { mimetype: content.mimetype, ...caption } };
  if (content.video) return { videoMessage: { mimetype: content.mimetype, ...caption } };
  if (content.audio) return { audioMessage: { mimetype: content.mimetype } };
  if (content.document) return { documentMessage: { mimetype: content.mimetype, fileName: content.fileName, ...caption } };
  return null;
}

export function makeWASocket(config) {
  const ev = new EventEmitter();
  const record = { id: sockets.length + 1, sent: [], ended: false, endCalls: 0, loggedOut: false, closeEmitted: false, registered: Boolean(config?.auth?.creds?.registered), paired: Boolean(config?.auth?.creds?.me?.id) };
  // Como o Baileys: end() só emite "close" na primeira vez.
  const end = error => {
    record.endCalls++;
    if (record.ended) return;
    record.ended = true;
    record.closeEmitted = true;
    ev.emit('connection.update', { connection: 'close', lastDisconnect: { error, date: new Date() } });
  };
  const socket = {
    ev,
    ws: new EventEmitter(),
    user: undefined,
    end,
    async logout() {
      record.loggedOut = true;
      end(Object.assign(new Error('Intentional Logout'), { output: { statusCode: DisconnectReason.loggedOut } }));
    },
    // Como o Baileys (emitOwnEvents, padrão ligado): usa o id pedido em options.messageId e,
    // depois do envio, repete a própria mensagem como messages.upsert 'append'.
    async sendMessage(jid, content = {}, options = {}) {
      // Teste de logs: um texto com "[falhar]" faz o envio falhar com o destinatário na mensagem,
      // como erros reais do Baileys.
      if (typeof content?.text === 'string' && content.text.includes('[falhar]')) throw new Error(`falha ao enviar para ${jid}`);
      const id = options?.messageId || 'FAKE' + Date.now();
      const message = ownMessage(content);
      record.sent.push({ jid, id, kind: message ? Object.keys(message)[0] : 'unknown' });
      if (message) process.nextTick(() => ev.emit('messages.upsert', {
        type: 'append',
        messages: [{ key: { remoteJid: jid, fromMe: true, id }, messageTimestamp: Math.floor(Date.now() / 1000), message }]
      }));
      return { key: { remoteJid: jid, fromMe: true, id }, message };
    },
    async onWhatsApp(...jids) {
      if (!lidForPn) return [];
      return jids.map(jid => ({ jid, exists: true }));
    },
    signalRepository: {
      lidMapping: { async getLIDForPN(pnJid) { return lidForPn?.[pnJid] ?? null; } }
    },
    async updateMediaMessage(message) { return message; }
  };
  sockets.push({ record, socket });
  return socket;
}

export default makeWASocket;

const port = Number(process.env.FAKE_BAILEYS_CONTROL_PORT || 0);
const token = process.env.FAKE_BAILEYS_CONTROL_TOKEN || '';
if (port && token.length >= 32) {
  const pick = which => (which === 'last' ? sockets.at(-1) : sockets.find(entry => entry.record.id === Number(which)));
  const control = http.createServer((req, res) => {
    if (req.headers['x-fake-token'] !== token) {
      res.writeHead(403);
      return res.end();
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      if (req.method === 'GET' && req.url === '/state') {
        return reply(200, {
          authStateCalls,
          mediaDownloads,
          authHeld,
          sockets: sockets.map(({ record, socket }) => ({ ...record, listeners: socket.ev.listenerCount('connection.update') }))
        });
      }
      if (req.method === 'POST' && req.url === '/shutdown') {
        // Para de aceitar conexões antes de responder (a porta já está liberada quando o teste
        // recebe a resposta); as conexões abertas são encerradas logo depois da resposta.
        control.close();
        control.closeIdleConnections();
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end(JSON.stringify({ closed: true }), () => control.closeAllConnections());
        return;
      }
      const input = body ? JSON.parse(body) : {};
      if (req.method === 'POST' && req.url === '/config') {
        if ('lidForPn' in input) lidForPn = input.lidForPn;
        return reply(200, { ok: true });
      }
      if (req.method === 'POST' && req.url === '/auth') {
        if (input.hold === true && !authHold) {
          let release;
          const promise = new Promise(resolve => { release = resolve; });
          authHold = { promise, release };
        } else if (input.hold === false && authHold) {
          authHold.release();
          authHold = null;
        }
        if (Number.isInteger(input.fail)) authFailures = input.fail;
        return reply(200, { ok: true });
      }
      const target = pick(input.socket ?? 'last');
      if (!target) return reply(404, { error: 'socket não existe' });
      if (req.method === 'POST' && req.url === '/emit') {
        target.socket.ev.emit(input.event, input.data);
        return reply(200, { ok: true });
      }
      if (req.method === 'POST' && req.url === '/end') {
        target.socket.end(input.statusCode ? Object.assign(new Error(input.message || 'fechado pelo teste'), { output: { statusCode: input.statusCode } }) : undefined);
        return reply(200, { ok: true });
      }
      reply(404, { error: 'rota desconhecida' });
    });
  });
  control.listen(port, '127.0.0.1');
  control.unref();
}
