// F1.8 (ADR-002, seção 8, PR 6c): migração assistida do Kanban que ficava no navegador.
//
// Só o administrador geral (o proprietário). Duas rotas:
// - POST /api/kanban-migration/preview { board }: compara o quadro antigo com as conversas
//   do servidor (regras em src/domain/kanban-migration.ts) e diz se este mesmo quadro já foi
//   migrado (hash do conteúdo). Não grava nada.
// - POST /api/kanban-migration/confirm { board, hash }: registra a migração em
//   data/kanban-migrations.json (hash, data, quem confirmou, contagens). Idempotente: o mesmo
//   quadro já registrado devolve o registro existente sem gravar de novo. Não muda status:
//   cada sugestão aceita já passou pela rota de status, com as regras, a versão e a auditoria
//   de sempre. A tela só apaga a chave local depois desta confirmação e de reler a lista.
//
// Arquivo com as regras da seção 5: falha fechada (ilegível ou fora do schema = 500 e nada é
// gravado), schema versionado, gravação atômica com fsync, 0600; entra no backup de data/.
import express from 'express';
import { createHash } from 'node:crypto';
import { currentUser } from '../../auth.js';
import {
  canonicalLegacyBoard, countMigration, planLegacyMigration, validateLegacyBoard,
  type MigrationConversation, type MigrationCounts
} from '../../domain/kanban-migration.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied, beginAudit } from '../audited.js';
import { LocalStoreReadError, readJsonStore, writeJsonAtomically } from '../stores.js';

export const KANBAN_MIGRATIONS_FILE_VERSION = 1;
/** Registros guardados (os mais antigos saem primeiro). */
export const MAX_KANBAN_MIGRATIONS = 200;

export type KanbanMigrationRecord = { hash: string; at: string; by: string; counts: MigrationCounts };

const HASH = /^[0-9a-f]{64}$/;

function isCounts(value: unknown): value is MigrationCounts {
  if (!value || typeof value !== 'object') return false;
  const counts = value as Record<string, unknown>;
  return ['same', 'suggestion', 'unmatched', 'invalid'].every(key => Number.isInteger(counts[key]) && (counts[key] as number) >= 0);
}

/** Lê os registros. Ausente = lista vazia; qualquer desvio do schema = LocalStoreReadError. */
export function readKanbanMigrations(file: string): KanbanMigrationRecord[] {
  const raw = readJsonStore(file);
  if (raw === null) return [];
  const data = raw as { version?: unknown; migrations?: unknown };
  if (typeof raw !== 'object' || Array.isArray(raw) || data.version !== KANBAN_MIGRATIONS_FILE_VERSION || !Array.isArray(data.migrations)) {
    throw new LocalStoreReadError(file, 'corrompido');
  }
  return data.migrations.map(item => {
    const record = item as Partial<KanbanMigrationRecord>;
    if (!record || typeof record !== 'object' || typeof record.hash !== 'string' || !HASH.test(record.hash)
      || typeof record.at !== 'string' || Number.isNaN(Date.parse(record.at))
      || typeof record.by !== 'string' || !record.by || !isCounts(record.counts)) {
      throw new LocalStoreReadError(file, 'corrompido');
    }
    return { hash: record.hash, at: record.at, by: record.by, counts: { ...record.counts } };
  });
}

export function hashLegacyBoard(board: Record<string, string>): string {
  return createHash('sha256').update(canonicalLegacyBoard(board)).digest('hex');
}

export type KanbanMigrationDeps = {
  file: string;
  /** Conversas que o proprietário vê (todas, completas), sem a de demonstração. */
  conversations: () => MigrationConversation[];
  audit?: AuditLog;
  now?: () => Date;
};

export function kanbanMigrationRoutes({ file, conversations, audit, now = () => new Date() }: KanbanMigrationDeps) {
  const router = express.Router();

  function ownerOnly(req: express.Request, res: express.Response, route: string) {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role === 'admin' && user.kind !== 'user') return user;
    if (user) auditDenied(audit, user, route, { type: 'session', id: 'kanban-migration' });
    res.status(403).json({ error: 'Só o administrador geral migra o Kanban antigo.' });
    return null;
  }

  function records(res: express.Response): KanbanMigrationRecord[] | null {
    try {
      return readKanbanMigrations(file);
    } catch (error) {
      if (!(error instanceof LocalStoreReadError)) throw error;
      console.error('[CRM][kanban-migration] Registro de migrações ilegível; nada foi gravado.');
      res.status(500).json({ error: 'O registro de migrações do Kanban está ilegível. Nada foi alterado.' });
      return null;
    }
  }

  router.post('/api/kanban-migration/preview', (req, res) => {
    if (!ownerOnly(req, res, 'kanban.migration.preview')) return;
    const board = validateLegacyBoard(req.body?.board);
    if (!board) return res.status(400).json({ error: 'Quadro antigo inválido.' });
    const existing = records(res);
    if (!existing) return;
    const hash = hashLegacyBoard(board);
    const items = planLegacyMigration(board, conversations());
    return res.json({ hash, migration: existing.find(record => record.hash === hash) ?? null, items, counts: countMigration(items) });
  });

  router.post('/api/kanban-migration/confirm', (req, res) => {
    const user = ownerOnly(req, res, 'kanban.migration.confirm');
    if (!user) return;
    const board = validateLegacyBoard(req.body?.board);
    if (!board) return res.status(400).json({ error: 'Quadro antigo inválido.' });
    const hash = hashLegacyBoard(board);
    // A tela confirma o quadro que revisou; se o conteúdo mudou desde a prévia, revisa de novo.
    if (req.body?.hash !== hash) return res.status(409).json({ error: 'O quadro antigo mudou desde a revisão. Revise de novo.', code: 'board_changed' });
    const existing = records(res);
    if (!existing) return;
    const already = existing.find(record => record.hash === hash);
    if (already) return res.json({ ok: true, alreadyRecorded: true, migration: already });
    const counts = countMigration(planLegacyMigration(board, conversations()));
    const step = beginAudit(audit, res, user, { action: 'kanban.migrate', target: { type: 'session', id: 'kanban-migration' } });
    if (!step) return;
    const record: KanbanMigrationRecord = { hash, at: now().toISOString(), by: user.id, counts };
    try {
      writeJsonAtomically(file, { version: KANBAN_MIGRATIONS_FILE_VERSION, migrations: [...existing, record].slice(-MAX_KANBAN_MIGRATIONS) });
    } catch {
      console.error('[CRM][kanban-migration] Falha ao gravar o registro da migração.');
      step.error('save_failed');
      return res.status(500).json({ error: 'Não foi possível registrar a migração. A chave local continua no navegador.' });
    }
    step.ok({ cardsSame: counts.same, cardsSuggestion: counts.suggestion, cardsUnmatched: counts.unmatched });
    return res.json({ ok: true, alreadyRecorded: false, migration: record });
  });

  return router;
}
