// Uma sessão do WhatsApp por número ("linha"). Antes o server.ts tinha uma sessão só, em
// variáveis globais; aqui o mesmo ciclo (trava da sessão, QR, 515, reconexão com espera
// crescente, logout) vive num objeto por número, para o CRM atender vários números ao mesmo
// tempo e o administrador ligar ou desligar cada um.
//
// "Desligar" (pause) fecha a conexão sem sair do WhatsApp: as credenciais ficam e "Ligar"
// volta sem QR. "Remover" (logout) sai do WhatsApp e apaga as credenciais, como o antigo
// "Desconectar".
import fs from 'node:fs';
import path from 'node:path';
import { acquireSessionLock, SessionLockedError, type SessionLock } from './session-lock.js';
import { decideAfterClose, type ReconnectStopReason } from './reconnect.js';
import { sanitizeExternalError } from './hardening.js';
import { publicWhatsAppError, WHATSAPP_PUBLIC_ERRORS } from './public-error.js';

export class StartCancelledError extends Error {
  constructor() { super('Inicialização do WhatsApp cancelada pelo administrador.'); this.name = 'StartCancelledError'; }
}

export type ReconnectInfo = { attempt: number; nextAt: string } | { stopped: ReconnectStopReason | 'paused' } | null;

export type LineSessionDeps = {
  lineId: string;
  authDir: string;
  makeWASocket: (config: any) => any;
  useMultiFileAuthState: (dir: string) => Promise<{ state: any; saveCreds: () => Promise<void> }>;
  DisconnectReason: Record<string | number, any>;
  getBaileysVersion: () => Promise<[number, number, number]>;
  qrToDataUrl: (qr: string) => Promise<string>;
  socketConfig: Record<string, unknown>;
  canStart: () => boolean;
  reconnectDelays: number[];
  lockRenewMs: number;
  /** Socket criado (antes de conectar): sincronização de contatos etc. */
  onSocketCreated?: (socket: any, state: any) => void;
  onMessagesUpsert?: (socket: any, event: { messages: any[]; type: string }) => void;
  onMessagesUpdate?: (updates: any) => void;
  onOpen?: (socket: any) => void;
  /** Qualquer mudança de estado (conectado, conectando, QR, desligado). */
  onChange?: () => void;
  onQr?: (dataUrl: string) => void;
  onError?: (publicText: string) => void;
  onDisconnected?: (reason: string) => void;
};

export type LineSessionState = {
  connected: boolean;
  connecting: boolean;
  hasQr: boolean;
  qr: string;
  /** Número conectado (só dígitos), quando há sessão aberta ou credenciais salvas. */
  phone: string;
  reconnect: ReconnectInfo;
  lastConnectionDiagnosis: Record<string, any> | null;
};

/** Número (só dígitos) do id do WhatsApp da própria conta: "5585999999999:12@s.whatsapp.net". */
export function phoneOfAccount(id: unknown): string {
  if (typeof id !== 'string') return '';
  return id.split('@')[0].split(':')[0].replace(/\D/g, '');
}

/** Lê o número pareado nas credenciais salvas, sem abrir a sessão. */
export function pairedPhone(authDir: string): string {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'), 'utf8'));
    return phoneOfAccount(saved?.me?.id);
  } catch { return ''; }
}

export function hasPairedSession(authDir: string): boolean {
  return pairedPhone(authDir) !== '';
}

export function createLineSession(deps: LineSessionDeps) {
  const { DisconnectReason } = deps;
  const tag = `[Baileys][${deps.lineId}]`;
  let sock: any = null;
  let isConnected = false;
  let isStarting = false;
  let latestQr = '';
  let reconnecting = false;
  let phone = pairedPhone(deps.authDir);
  let sessionLock: SessionLock | null = null;
  let sessionLockHeartbeat: ReturnType<typeof setInterval> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let manualStop = false;
  let startGeneration = 0;
  let reconnectInfo: ReconnectInfo = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let lastConnectionDiagnosis: Record<string, any> | null = null;
  let saveCredsQueue: Promise<void> = Promise.resolve();

  const changed = () => { try { deps.onChange?.(); } catch (error) { console.error(tag, 'Falha ao avisar mudança de estado:', error); } };

  function cancelReconnect() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    reconnecting = false;
  }

  function cleanupSocket(target: any) {
    if (!target) return;
    try {
      for (const event of ['connection.update', 'creds.update', 'messages.upsert', 'messages.update', 'contacts.upsert', 'contacts.update']) target.ev.removeAllListeners(event);
      target.end(undefined);
    } catch {}
  }

  function holdSessionLock() {
    // Reentrante pela própria aquisição (token), não pelo pid: socket recriado após 515 reaproveita.
    if (sessionLock?.heartbeat()) return;
    if (sessionLock) {
      onSessionLockLost();
      throw new SessionLockedError({});
    }
    sessionLock = acquireSessionLock({ lockFile: path.resolve(deps.authDir) + '.lock' });
    sessionLockHeartbeat = setInterval(() => {
      if (sessionLock && !sessionLock.heartbeat()) onSessionLockLost();
    }, deps.lockRenewMs);
    sessionLockHeartbeat.unref();
  }

  function dropSessionLock(reason: 'lost' | 'released') {
    if (sessionLockHeartbeat) clearInterval(sessionLockHeartbeat);
    sessionLockHeartbeat = null;
    if (reason === 'lost') console.error(tag + '[trava] A trava da sessão passou para outra instância; a próxima conexão precisa adquiri-la de novo.');
    sessionLock = null;
  }

  function releaseSessionLock() {
    sessionLock?.release();
    dropSessionLock('released');
  }

  /** Encerra o socket atual sem logout e invalida inicializações em andamento. */
  function stopSocket(stopped: ReconnectStopReason | 'paused') {
    manualStop = true;
    startGeneration++;
    cancelReconnect();
    reconnectAttempts = 0;
    reconnectInfo = { stopped };
    const current = sock;
    sock = null;
    isConnected = false;
    isStarting = false;
    latestQr = '';
    cleanupSocket(current);
    return current;
  }

  function onSessionLockLost() {
    dropSessionLock('lost');
    stopSocket('lock_lost');
    lastConnectionDiagnosis = { timestamp: new Date().toISOString(), connection: 'close', error: 'session_lock_lost' };
    changed();
  }

  function handleCloseForReconnect(statusCode: number | undefined, paired: boolean) {
    const decision = decideAfterClose({ statusCode, paired, manualStop, attemptsSoFar: reconnectAttempts, delays: deps.reconnectDelays });
    if (decision.action === 'stop') {
      reconnectInfo = { stopped: decision.reason };
      if (decision.reason !== 'manual') console.warn(tag + '[reconexão] Sem nova tentativa automática:', decision.reason);
      return;
    }
    reconnectAttempts = decision.attempt;
    reconnectInfo = { attempt: decision.attempt, nextAt: new Date(Date.now() + decision.delayMs).toISOString() };
    console.log(tag + '[reconexão] Nova tentativa agendada:', { attempt: decision.attempt, delayMs: decision.delayMs });
    cancelReconnect();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (manualStop || sock || isStarting) return;
      start().catch(error => {
        console.error(tag + '[reconexão] Falha ao reconectar:', sanitizeExternalError(error instanceof Error ? error.message : String(error)));
        handleCloseForReconnect(undefined, true);
      });
    }, decision.delayMs);
  }

  async function start(): Promise<{ status: string; qrGenerated?: boolean }> {
    if (!deps.canStart()) return { status: 'WhatsApp bloqueado no modo de homologação.' };
    if (sock || isStarting) {
      if (latestQr) {
        deps.onQr?.(latestQr);
        return { status: 'Leia o QR Code', qrGenerated: true };
      }
      return { status: isConnected ? 'Conectado' : 'Conexão já iniciada.' };
    }

    isStarting = true;
    changed();
    const generation = startGeneration;
    const ensureCurrent = () => { if (generation !== startGeneration) throw new StartCancelledError(); };

    try {
      holdSessionLock();
      await saveCredsQueue;
      ensureCurrent();
      fs.mkdirSync(deps.authDir, { recursive: true });
      const credsFilePath = path.join(deps.authDir, 'creds.json');
      const hadCredsFile = fs.existsSync(credsFilePath);

      const { state, saveCreds } = await deps.useMultiFileAuthState(deps.authDir);
      ensureCurrent();

      // Persiste creds.json na hora quando é gerado pela primeira vez: as chaves não podem
      // mudar nem se perder durante o QR Code.
      if (!hadCredsFile) {
        saveCredsQueue = saveCredsQueue.then(() => saveCreds()).catch(err => {
          console.error(tag + '[initCreds] Erro ao persistir creds.json inicial:', err);
        });
        await saveCredsQueue;
      }

      const version = await deps.getBaileysVersion();
      ensureCurrent();

      if (typeof deps.makeWASocket !== 'function') {
        throw new TypeError('A importação de @whiskeysockets/baileys não retornou makeWASocket como função. Confira a instalação das dependências.');
      }

      console.log(tag, 'Iniciando makeWASocket:', { version, hadCredsFile, registered: Boolean(state.creds.registered), paired: Boolean(state.creds.me?.id) });

      const currentSocket = deps.makeWASocket({ version, auth: state, ...deps.socketConfig });
      sock = currentSocket;

      const rawWs = currentSocket?.ws;
      if (rawWs && typeof rawWs.on === 'function') {
        rawWs.on('error', (wsErr: Error) => console.warn(tag + '[ws] Evento no WebSocket:', wsErr?.message || String(wsErr)));
      }

      deps.onSocketCreated?.(currentSocket, state);

      currentSocket.ev.on('creds.update', () => {
        saveCredsQueue = saveCredsQueue
          .then(async () => { await saveCreds(); })
          .catch(credErr => console.error(tag + '[creds.update] Erro ao salvar credenciais:', credErr));
      });

      currentSocket.ev.on('connection.update', async (update: any) => {
        const { connection, lastDisconnect, qr } = update;
        const errObj = lastDisconnect?.error as any;
        const statusCode = errObj?.output?.statusCode ?? errObj?.data?.statusCode ?? errObj?.statusCode;
        const errorMessage = errObj?.message || errObj?.output?.payload?.message || '';

        // Socket de uma geração anterior a um "Desligar"/"Remover": não muda estado; no
        // fechamento só limpa (e apaga a sessão se foi logout).
        if (generation !== startGeneration) {
          if (connection === 'close') {
            cleanupSocket(currentSocket);
            if (sock === currentSocket) sock = null;
            if (statusCode === DisconnectReason.loggedOut) {
              try { fs.rmSync(deps.authDir, { recursive: true, force: true }); } catch (error) { console.error(tag, 'Não foi possível limpar as credenciais locais:', error); }
            }
          } else if (connection === 'open' || qr) {
            cleanupSocket(currentSocket);
            if (sock === currentSocket) sock = null;
          }
          return;
        }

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
        console.log(tag + '[connection.update]', JSON.stringify(diag));

        if (qr) {
          try {
            latestQr = await deps.qrToDataUrl(qr);
            isStarting = false;
            deps.onQr?.(latestQr);
            changed();
          } catch (qrErr) {
            console.error(tag + '[QR] Erro ao converter QR Code:', qrErr);
            deps.onError?.(WHATSAPP_PUBLIC_ERRORS.qr);
          }
        }

        if (connection === 'connecting') {
          isStarting = true;
          changed();
        }

        if (connection === 'open') {
          isConnected = true;
          isStarting = false;
          reconnecting = false;
          latestQr = '';
          cancelReconnect();
          reconnectAttempts = 0;
          reconnectInfo = null;
          phone = phoneOfAccount(currentSocket.user?.id) || phone;
          console.log(tag + '[connection.update] Conexão ABERTA com sucesso!');
          deps.onOpen?.(currentSocket);
          changed();
        }

        if (connection === 'close') {
          await saveCredsQueue;

          // Baileys exige recriar o socket uma única vez após o pareamento inicial (515).
          if (statusCode === DisconnectReason.restartRequired && !reconnecting) {
            console.log(tag, 'Código 515 (restartRequired) após pareamento. Reiniciando socket...');
            cleanupSocket(currentSocket);
            if (sock === currentSocket) sock = null;
            isConnected = false;
            isStarting = false;
            reconnecting = true;
            if (restartTimer) clearTimeout(restartTimer);
            restartTimer = setTimeout(() => {
              restartTimer = null;
              reconnecting = false;
              if (manualStop || generation !== startGeneration) return;
              start().catch(err => {
                console.error(tag, 'Falha ao reiniciar sessão Baileys após pareamento:', err);
                deps.onError?.(publicWhatsAppError(err, WHATSAPP_PUBLIC_ERRORS.restart));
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
              fs.rmSync(deps.authDir, { recursive: true, force: true });
              phone = '';
              console.log(tag, 'Sessão encerrada (loggedOut). Credenciais locais apagadas.');
            } catch (error) {
              console.error(tag, 'Não foi possível limpar as credenciais locais:', error);
            }
          }

          const reasonDetail = [
            statusCode !== undefined ? `statusCode=${statusCode} (${DisconnectReason[statusCode] || 'unknown'})` : null,
            errorMessage ? `detalhe="${sanitizeExternalError(errorMessage)}"` : null
          ].filter(Boolean).join(' | ');
          const reason = reasonDetail ? `Conexão fechada [${reasonDetail}]` : 'Conexão fechada sem código de encerramento adicional.';
          console.warn(tag + '[connection.close] Encerrado:', reason);
          handleCloseForReconnect(statusCode, Boolean(state.creds.me?.id));
          deps.onDisconnected?.(reason);
          changed();
        }
      });

      currentSocket.ev.on('messages.upsert', (event: any) => deps.onMessagesUpsert?.(currentSocket, event));
      currentSocket.ev.on('messages.update', (updates: any) => deps.onMessagesUpdate?.(updates));

      return { status: 'Aguardando QR Code ou confirmação de sessão...' };
    } catch (error) {
      if (error instanceof StartCancelledError) {
        console.log(tag, error.message);
        return { status: 'Conexão cancelada.' };
      }
      sock = null;
      isStarting = false;
      if (error instanceof SessionLockedError) {
        lastConnectionDiagnosis = { timestamp: new Date().toISOString(), connection: null, error: 'session_locked' };
        console.error(tag, error.message);
      } else {
        console.error(tag, 'Erro fatal ao iniciar:', error);
      }
      changed();
      throw error;
    }
  }

  /** Pedido do administrador para conectar: zera tentativas automáticas e tenta já. */
  function connect() {
    manualStop = false;
    cancelReconnect();
    reconnectAttempts = 0;
    return start();
  }

  /** Desligar: fecha a conexão sem sair do WhatsApp. Ligar de novo não pede QR. */
  function pause() {
    stopSocket('paused');
    releaseSessionLock();
    changed();
  }

  /** Remover/Desconectar: sai do WhatsApp (o celular perde o aparelho) e libera a trava. */
  async function logout(): Promise<{ logoutFailed: boolean }> {
    const current = sock;
    // stopSocket encerraria o socket antes do logout; aqui o logout vem primeiro.
    sock = null;
    manualStop = true;
    startGeneration++;
    cancelReconnect();
    reconnectAttempts = 0;
    reconnectInfo = { stopped: 'manual' };
    isConnected = false;
    isStarting = false;
    latestQr = '';
    let logoutFailed = false;
    try {
      if (current) {
        await current.logout();
        current.end(undefined);
      }
    } catch (error) {
      console.error(tag, 'Erro ao desconectar:', error);
      logoutFailed = true;
    }
    releaseSessionLock();
    changed();
    return { logoutFailed };
  }

  function state(): LineSessionState {
    return { connected: isConnected, connecting: isStarting, hasQr: Boolean(latestQr), qr: latestQr, phone, reconnect: reconnectInfo, lastConnectionDiagnosis };
  }

  return {
    id: deps.lineId,
    authDir: deps.authDir,
    start,
    connect,
    pause,
    logout,
    state,
    socket: () => sock,
    connected: () => isConnected,
    releaseLock: releaseSessionLock,
    hasPairedSession: () => hasPairedSession(deps.authDir)
  };
}

export type LineSession = ReturnType<typeof createLineSession>;
