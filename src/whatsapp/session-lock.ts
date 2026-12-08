// F1.7: só um processo do CRM pode usar a sessão do WhatsApp (WHATSAPP_AUTH_DIR) por vez.
// Dois processos com as mesmas credenciais se derrubam em sequência (440, connectionReplaced)
// e podem corromper as chaves gravadas. A trava é um arquivo ao lado da pasta da sessão
// (<pasta>.lock), fora dela, para não ser apagada junto no logout.
//
// - Criação exclusiva (flag wx): dois processos nunca ficam com a trava ao mesmo tempo.
// - O dono renova a data do arquivo (heartbeat) a cada 30 s.
// - Trava abandonada: mesmo computador e processo dono já encerrado; ou, de qualquer origem,
//   sem renovação há mais de 2 minutos (cobre contêiner recriado com o mesmo disco).
import fs from 'fs';
import os from 'os';
import path from 'path';

export const SESSION_LOCK_STALE_MS = 120_000;
export const SESSION_LOCK_HEARTBEAT_MS = 30_000;

export class SessionLockedError extends Error {
  constructor(readonly holder: { pid?: number; host?: string; startedAt?: string }) {
    super('Outra instância do CRM já está usando esta sessão do WhatsApp. Encerre a outra instância (ou aguarde 2 minutos se ela caiu) e tente de novo.');
    this.name = 'SessionLockedError';
  }
}

export type SessionLock = { file: string; heartbeat(): void; release(): void };

type Options = {
  lockFile: string;
  pid?: number;
  host?: string;
  now?: () => number;
  staleMs?: number;
  isProcessAlive?: (pid: number) => boolean;
};

/**
 * Processo ainda existe? No Linux, um processo encerrado cujo pai não o recolheu (zumbi,
 * comum em contêiner sem init) ainda responde a kill(pid, 0): /proc diz se é zumbi.
 */
const defaultIsAlive = (pid: number) => {
  try { process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
    if (state === 'Z' || state === 'X') return false;
  } catch { /* sem /proc (ex.: macOS): fica com o resultado do kill */ }
  return true;
};

export function acquireSessionLock({ lockFile, pid = process.pid, host = os.hostname(), now = Date.now, staleMs = SESSION_LOCK_STALE_MS, isProcessAlive = defaultIsAlive }: Options): SessionLock {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  const lock: SessionLock = {
    file: lockFile,
    heartbeat() {
      const at = new Date(now());
      try { fs.utimesSync(lockFile, at, at); } catch { /* trava removida por fora: a próxima partida cria outra */ }
    },
    release() {
      try {
        const holder = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (holder?.pid === pid && holder?.host === host) fs.rmSync(lockFile, { force: true });
      } catch { /* já não existe */ }
    }
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(lockFile, JSON.stringify({ pid, host, startedAt: new Date(now()).toISOString() }), { flag: 'wx', mode: 0o600 });
      return lock;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    let holder: { pid?: number; host?: string; startedAt?: string } = {};
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(lockFile).mtimeMs;
      holder = JSON.parse(fs.readFileSync(lockFile, 'utf8')) ?? {};
    } catch { /* trava ilegível: decide só pela idade */ }
    // A trava já é deste processo (ex.: socket recriado depois do 515).
    if (holder.pid === pid && holder.host === host) return lock;
    const sameHostDead = holder.host === host && Number.isInteger(holder.pid) && !isProcessAlive(holder.pid!);
    const expired = mtimeMs > 0 && now() - mtimeMs > staleMs;
    if (!sameHostDead && !expired) throw new SessionLockedError({ pid: holder.pid, host: holder.host, startedAt: holder.startedAt });
    fs.rmSync(lockFile, { force: true });
  }
  throw new SessionLockedError({});
}
