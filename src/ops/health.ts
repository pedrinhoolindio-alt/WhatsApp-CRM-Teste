// F1.7: saúde do CRM separada em três partes (processo, armazenamento, WhatsApp).
// - GET /api/health          público: só { ok: true } (o processo responde). Inalterado (S1).
// - GET /api/health/ready    público: só { ready } (200 ou 503), true depois que a partida
//                            terminou de ler o histórico. Para orquestrador/monitor, sem detalhe.
// - GET /api/health/details  só administrador: estado de cada parte, sem número, JID, URL do
//                            fluxo nem mensagem de erro externa.
// WhatsApp desconectado não deixa o CRM "não pronto": as telas e o histórico funcionam sem ele.
import type { Request, Response } from 'express';
import type { RestoreStatus } from '../storage/spreadsheet-restore.js';
import type { MediaAuditReport } from '../crm/media-integrity.js';

export type ComponentState = 'ok' | 'starting' | 'degraded' | 'down' | 'off';
export type Component = { state: ComponentState; reason: string | null };

type MirrorLike = { running: boolean; consecutiveFailures: number; attention: string[]; lastSuccessAt: string | null } | null;
type WhatsAppLike = {
  connected: boolean;
  connecting: boolean;
  hasQr: boolean;
  reconnect: { attempt: number; nextAt: string } | { stopped: string } | null;
  diagnosisError: string | null;
};

export type HealthInput = {
  uptimeMs: number;
  memoryRssBytes: number;
  restore: RestoreStatus;
  mirror: MirrorLike;
  media: MediaAuditReport | null;
  whatsapp: WhatsAppLike;
  /** F1.8: estado do registro de auditoria (AuditLog.status()). */
  /** PR #141 (R-2/R-5): livro durável dos envios (DurableSendLedger.stats()). */
  sendLedger?: SendLedgerStats;
  audit?: { state: 'ok' | 'degraded'; lastError: { at: string; phase: string } | null; months: string[]; reconcile: { closed: number; unreadable: number; at: string } | null };
};

const MIRROR_FAILURES_DEGRADED = 3;

type SendLedgerStats = { available: boolean; reason: string | null; entries: number; pending: number; completed: number; maxEntries: number; oldestPendingAt: number | null };
/** Fração da capacidade a partir da qual o livro de envios aparece como degradado. */
export const SEND_LEDGER_NEAR_LIMIT = 0.8;

/**
 * Livro de envios: indisponível (envios com chave bloqueados) é 'down'; pendentes aguardando
 * conferência ou capacidade perto do limite é 'degraded', com o motivo. Sem conteúdo nem chaves.
 */
export function sendLedgerHealth(stats: SendLedgerStats, now = Date.now()): Component & { entries: number; pending: number; maxEntries: number; oldestPendingMinutes: number | null } {
  const base = { entries: stats.entries, pending: stats.pending, maxEntries: stats.maxEntries, oldestPendingMinutes: stats.oldestPendingAt === null ? null : Math.max(0, Math.round((now - stats.oldestPendingAt) / 60_000)) };
  if (!stats.available) return { state: 'down', reason: 'livro de envios ilegível: envios bloqueados', ...base };
  if (stats.entries >= stats.maxEntries * SEND_LEDGER_NEAR_LIMIT) return { state: 'degraded', reason: `livro de envios em ${Math.round(stats.entries / stats.maxEntries * 100)}% da capacidade`, ...base };
  if (stats.pending > 0) return { state: 'degraded', reason: `${stats.pending} envio(s) com resultado incerto aguardando conferência`, ...base };
  return { state: 'ok', reason: null, ...base };
}

export function storageHealth({ restore, mirror, media }: Pick<HealthInput, 'restore' | 'mirror' | 'media'>): Component & { parts: Record<string, Component> } {
  const parts: Record<string, Component> = {};
  // Arquivos locais: se uma gravação falhar sem conseguir reverter, o processo se encerra (F1.6);
  // estando no ar, estão ok.
  parts.local = { state: 'ok', reason: null };
  parts.restore = restore.state === 'desligado' ? { state: 'off', reason: null }
    : restore.state === 'lendo' ? { state: 'starting', reason: 'lendo histórico das planilhas' }
      : restore.state === 'falhou' ? { state: 'degraded', reason: 'leitura das planilhas falhou na partida' }
        : { state: restore.attention.length ? 'degraded' : 'ok', reason: restore.attention.length ? 'perto do limite de linhas' : null };
  parts.mirror = !mirror ? { state: 'off', reason: null }
    : !mirror.running ? { state: 'down', reason: 'cópia para as planilhas parada' }
      : mirror.consecutiveFailures >= MIRROR_FAILURES_DEGRADED ? { state: 'degraded', reason: `${mirror.consecutiveFailures} falhas seguidas na cópia` }
        : mirror.attention.length ? { state: 'degraded', reason: 'anexos retidos ou bloqueados na cópia' }
          : { state: 'ok', reason: null };
  parts.media = !media ? { state: 'starting', reason: 'auditoria de anexos em andamento' }
    : media.missing.length || media.corrupt.length ? { state: 'degraded', reason: `${media.missing.length} anexos ausentes, ${media.corrupt.length} danificados` }
      : { state: 'ok', reason: null };
  return { ...worst(Object.values(parts)), parts };
}

export function whatsappHealth(w: WhatsAppLike): Component {
  if (w.connected) return { state: 'ok', reason: null };
  if (w.connecting || w.hasQr) return { state: 'starting', reason: w.hasQr ? 'aguardando leitura do QR Code' : 'conectando' };
  if (w.reconnect && 'attempt' in w.reconnect) return { state: 'degraded', reason: `reconectando (tentativa ${w.reconnect.attempt})` };
  const stopped = w.reconnect && 'stopped' in w.reconnect ? w.reconnect.stopped : null;
  if (stopped === 'manual') return { state: 'off', reason: 'desconectado pelo administrador' };
  if (w.diagnosisError === 'session_locked') return { state: 'down', reason: 'sessão em uso por outra instância' };
  const reasons: Record<string, string> = {
    logged_out: 'sessão encerrada no celular; parear de novo',
    replaced: 'sessão aberta em outra instância',
    lock_lost: 'trava da sessão passou para outra instância',
    forbidden: 'conta recusada pelo WhatsApp',
    not_retryable: 'falha sem nova tentativa',
    not_paired: 'aguardando pareamento',
    exhausted: 'tentativas de reconexão esgotadas'
  };
  if (stopped) return { state: 'down', reason: reasons[stopped] ?? 'desconectado' };
  return { state: 'off', reason: 'não conectado' };
}

const ORDER: ComponentState[] = ['ok', 'off', 'starting', 'degraded', 'down'];
function worst(components: Component[]): Component {
  let pick: Component = { state: 'ok', reason: null };
  for (const component of components) if (ORDER.indexOf(component.state) > ORDER.indexOf(pick.state)) pick = component;
  // "off" sozinho (ex.: planilhas desligadas) não piora o conjunto.
  return pick.state === 'off' ? { state: 'ok', reason: null } : pick;
}

export function healthReport(input: HealthInput) {
  return {
    checkedAt: new Date().toISOString(),
    ready: isReady(input.restore),
    process: { state: 'ok' as ComponentState, uptimeSeconds: Math.round(input.uptimeMs / 1000), memoryMb: Math.round(input.memoryRssBytes / 1024 / 1024) },
    storage: storageHealth(input),
    whatsapp: whatsappHealth(input.whatsapp),
    ...(input.sendLedger ? { sendLedger: sendLedgerHealth(input.sendLedger) } : {}),
    ...(input.audit ? { audit: { state: input.audit.state, reason: input.audit.lastError ? `última gravação falhou (${input.audit.lastError.phase})` : null, lastErrorAt: input.audit.lastError?.at ?? null, months: input.audit.months.length, reconcile: input.audit.reconcile } } : {})
  };
}

/** Pronto para atender: a partida terminou de ler o histórico (ou não há planilhas). */
export const isReady = (restore: RestoreStatus) => restore.state !== 'lendo';

type UserLike = { role?: string } | undefined;

export function readyHandler(restore: () => RestoreStatus) {
  return (_req: Request, res: Response) => {
    const ready = isReady(restore());
    res.status(ready ? 200 : 503).json({ ready });
  };
}

export function healthDetailsHandler(input: () => HealthInput, currentUser: (req: Request) => UserLike) {
  return (req: Request, res: Response) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
    if (user.role !== 'admin') return res.status(403).json({ error: 'Somente o administrador pode ver a saúde do sistema.' });
    return res.json(healthReport(input()));
  };
}
