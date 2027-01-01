// R-5 (parecer v3 do PR #141): um único processo do CRM por pasta de dados (CRM_DATA_DIR).
// Dois processos na mesma pasta sobrescrevem os arquivos um do outro (livro de envios, contatos,
// atendimentos) e a proteção contra envio duplicado deixa de valer. A trava reaproveita o
// protocolo por gerações da trava da sessão do WhatsApp (src/whatsapp/session-lock.ts): exclusiva,
// com renovação e recuperação de trava abandonada (processo encerrado no mesmo computador, ou sem
// renovação há mais de 2 minutos). O segundo processo não sobe, com mensagem clara.
import path from 'path';
import { acquireSessionLock, SessionLockedError, SESSION_LOCK_HEARTBEAT_MS, type SessionLock } from '../whatsapp/session-lock.js';

export class DataDirLockedError extends Error {
  constructor(readonly dataDir: string, readonly holder: { pid?: number; host?: string; startedAt?: string }) {
    super(`Outro processo do CRM já está usando a pasta de dados (${dataDir}). Encerre o outro processo (ou aguarde 2 minutos se ele caiu) antes de iniciar este.`);
    this.name = 'DataDirLockedError';
  }
}

export const dataDirLockFile = (dataDir: string) => path.join(path.resolve(dataDir), '.crm-instance.lock');

type Options = Omit<Parameters<typeof acquireSessionLock>[0], 'lockFile'> & { heartbeatMs?: number; onLost?: () => void };

/**
 * Adquire a trava da pasta de dados e a renova em segundo plano. Se outra instância assumir a
 * trava (este processo ficou suspenso além do prazo), chama onLost: o processo deve parar de
 * gravar. Lança DataDirLockedError se a pasta já tem dono vivo.
 */
export function acquireDataDirLock(dataDir: string, { heartbeatMs = SESSION_LOCK_HEARTBEAT_MS, onLost, ...options }: Options = {}): SessionLock & { stop(): void } {
  let lock: SessionLock;
  try {
    lock = acquireSessionLock({ ...options, lockFile: dataDirLockFile(dataDir) });
  } catch (error) {
    if (error instanceof SessionLockedError) throw new DataDirLockedError(path.resolve(dataDir), error.holder);
    throw error;
  }
  const timer = setInterval(() => { if (!lock.heartbeat()) { clearInterval(timer); onLost?.(); } }, heartbeatMs);
  timer.unref();
  return Object.assign(lock, { stop() { clearInterval(timer); lock.release(); } });
}
