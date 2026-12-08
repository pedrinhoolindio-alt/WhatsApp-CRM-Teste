// F1.7: só um processo do CRM pode usar a sessão do WhatsApp (WHATSAPP_AUTH_DIR) por vez.
// Dois processos com as mesmas credenciais se derrubam em sequência (440, connectionReplaced)
// e podem corromper as chaves gravadas. A trava fica ao lado da pasta da sessão
// (<pasta>.lock), fora dela, para não ser apagada junto no logout.
//
// Protocolo por gerações (seguro sob concorrência, sem apagar a trava de ninguém):
// - <pasta>.lock é um diretório (0700) com registros numerados: 1.json, 2.json, ...
// - O dono atual é o registro de MAIOR número, se ele não for de liberação nem estiver abandonado.
// - Para adquirir (inclusive tomar uma trava abandonada), o processo publica o registro
//   N+1 de forma atômica e exclusiva (escreve um temporário e faz link(2), que falha com EEXIST
//   se o número já existe). Entre vários concorrentes que viram o mesmo N, só um consegue o N+1;
//   os demais releem e recebem SessionLockedError. Ninguém remove o registro do dono para tomar a
//   trava, então um recuperador atrasado não consegue derrubar quem acabou de adquirir.
// - Cada aquisição tem um token aleatório. Renovar (heartbeat) mexe só no arquivo da própria
//   geração, depois de conferir que ela ainda é a maior e que o token confere; liberar publica um
//   registro N+1 de liberação, também exclusivo, e só se a geração do chamador ainda for a maior.
// - Trava abandonada: mesmo computador e processo dono já encerrado (inclusive zumbi); ou, de
//   qualquer origem, sem renovação há mais de 2 minutos (contêiner recriado com o mesmo disco).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';

export const SESSION_LOCK_STALE_MS = 120_000;
export const SESSION_LOCK_HEARTBEAT_MS = 30_000;

export class SessionLockedError extends Error {
  constructor(readonly holder: { pid?: number; host?: string; startedAt?: string }) {
    super('Outra instância do CRM já está usando esta sessão do WhatsApp. Encerre a outra instância (ou aguarde 2 minutos se ela caiu) e tente de novo.');
    this.name = 'SessionLockedError';
  }
}

export type SessionLock = {
  dir: string;
  generation: number;
  token: string;
  /** A aquisição ainda é a dona da trava? */
  owned(): boolean;
  /** Renova a trava; devolve false (sem tocar em nada) se ela já não pertence a esta aquisição. */
  heartbeat(): boolean;
  /** Libera, apenas se esta aquisição ainda for a dona. */
  release(): void;
};

type LockRecord = { pid?: number; host?: string; token?: string; startedAt?: string; released?: boolean };

type Options = {
  lockFile: string;
  pid?: number;
  host?: string;
  now?: () => number;
  staleMs?: number;
  isProcessAlive?: (pid: number) => boolean;
  /** Só para testes: chamado depois de decidir que a trava está livre e antes de publicar o registro. */
  beforeClaim?: () => void;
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

const GENERATION = /^(\d+)\.json$/;
const recordPath = (dir: string, generation: number) => path.join(dir, `${generation}.json`);

function generations(dir: string): number[] {
  return fs.readdirSync(dir).map(name => GENERATION.exec(name)).filter(Boolean).map(match => Number(match![1])).sort((a, b) => a - b);
}

function readRecord(dir: string, generation: number): { record: LockRecord | null; mtimeMs: number } | null {
  try {
    const file = recordPath(dir, generation);
    const mtimeMs = fs.statSync(file).mtimeMs;
    let record: LockRecord | null = null;
    try { record = JSON.parse(fs.readFileSync(file, 'utf8')) ?? null; } catch { /* ilegível: decide só pela idade */ }
    return { record, mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Publica o registro de uma geração de forma atômica e exclusiva; false se ela já existe. */
function publish(dir: string, generation: number, record: LockRecord): boolean {
  const temp = path.join(dir, `.tmp-${randomBytes(12).toString('hex')}`);
  fs.writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  try {
    fs.linkSync(temp, recordPath(dir, generation));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Remove gerações antigas e temporários abandonados. Nunca toca na geração atual nem na anterior. */
function prune(dir: string, current: number, now: number) {
  try {
    for (const name of fs.readdirSync(dir)) {
      const match = GENERATION.exec(name);
      const file = path.join(dir, name);
      if (match && Number(match[1]) < current - 1) fs.rmSync(file, { force: true });
      else if (name.startsWith('.tmp-') && now - fs.statSync(file).mtimeMs > 60_000) fs.rmSync(file, { force: true });
    }
  } catch { /* limpeza é só arrumação */ }
}

export function acquireSessionLock({ lockFile, pid = process.pid, host = os.hostname(), now = Date.now, staleMs = SESSION_LOCK_STALE_MS, isProcessAlive = defaultIsAlive, beforeClaim }: Options): SessionLock {
  const dir = lockFile;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.statSync(dir).isDirectory()) throw new Error(`Trava da sessão inválida: ${dir} não é um diretório.`);

  for (let attempt = 0; attempt < 5; attempt++) {
    const all = generations(dir);
    const current = all.length ? all[all.length - 1] : 0;
    if (current > 0) {
      const found = readRecord(dir, current);
      if (!found) continue; // sumiu entre a listagem e a leitura: relê
      const { record, mtimeMs } = found;
      const holder = record ?? {};
      const free = holder.released === true;
      const sameHostDead = holder.host === host && Number.isInteger(holder.pid) && !isProcessAlive(holder.pid!);
      const expired = now() - mtimeMs > staleMs;
      if (!free && !sameHostDead && !expired) throw new SessionLockedError({ pid: holder.pid, host: holder.host, startedAt: holder.startedAt });
    }

    beforeClaim?.();
    const generation = current + 1;
    const token = randomBytes(16).toString('hex');
    if (!publish(dir, generation, { pid, host, token, startedAt: new Date(now()).toISOString() })) continue; // outro chegou antes: relê

    const lock = createHandle(dir, generation, token, now);
    if (!lock.owned()) continue; // geração recriada abaixo da atual (corrida com a limpeza): relê
    prune(dir, generation, now());
    return lock;
  }
  throw new SessionLockedError({});
}

function createHandle(dir: string, generation: number, token: string, now: () => number): SessionLock {
  const owned = () => {
    try {
      const all = generations(dir);
      if (all[all.length - 1] !== generation) return false;
      return readRecord(dir, generation)?.record?.token === token;
    } catch { return false; }
  };
  return {
    dir,
    generation,
    token,
    owned,
    heartbeat() {
      if (!owned()) return false;
      const at = new Date(now());
      try { fs.utimesSync(recordPath(dir, generation), at, at); return true; } catch { return false; }
    },
    release() {
      try {
        if (owned()) publish(dir, generation + 1, { token, released: true, startedAt: new Date(now()).toISOString() });
      } catch { /* trava já não existe */ }
    }
  };
}
