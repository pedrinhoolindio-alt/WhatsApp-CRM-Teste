// Distribuição de leads por atendente (automática com limite, ou manual), em data/distribution.json.
//
// - Só o administrador geral consulta e altera (mesma regra do cadastro de contas).
// - Arquivo com as regras de dados locais: schema versionado, gravação atômica, falha fechada.
// - Conta sem registro = manual (o comportamento de antes: puxa da fila).
// - Cada alteração entra na auditoria (`distribution.update`, com modo e limite).
// - GET /api/queue/policy (qualquer sessão): se o lead novo fica só na Caixa de entrada.
import express from 'express';
import { currentUser } from '../../auth.js';
import { DEFAULT_DISTRIBUTION, MAX_CONCURRENT, MIN_CONCURRENT, queueOnlyInInbox, validateDistributionSetting, type DistributionSetting } from '../../domain/lead-distribution.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied, beginAudit } from '../audited.js';
import { LocalStoreReadError, readJsonStore, writeJsonAtomically } from '../stores.js';

export const DISTRIBUTION_FILE_VERSION = 1;
const USER_ID = /^[A-Za-z0-9_:-]{1,80}$/;

export function readDistributionFile(file: string): Record<string, DistributionSetting> {
  const raw = readJsonStore(file);
  if (raw === null) return {};
  const data = raw as Record<string, unknown>;
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== DISTRIBUTION_FILE_VERSION) throw new LocalStoreReadError(file, 'corrompido');
  const users = data.users as Record<string, unknown>;
  if (!users || typeof users !== 'object' || Array.isArray(users)) throw new LocalStoreReadError(file, 'corrompido');
  const out: Record<string, DistributionSetting> = {};
  for (const [id, value] of Object.entries(users)) {
    const checked = validateDistributionSetting(value);
    if (!USER_ID.test(id) || !checked.ok) throw new LocalStoreReadError(file, 'corrompido');
    out[id] = checked.value;
  }
  return out;
}

export class DistributionStore {
  private current: Record<string, DistributionSetting>;
  constructor(readonly file: string) {
    this.current = readDistributionFile(file);
  }
  get(userId: string): DistributionSetting {
    return { ...(this.current[userId] ?? DEFAULT_DISTRIBUTION) };
  }
  all(): Record<string, DistributionSetting> {
    return Object.fromEntries(Object.entries(this.current).map(([id, s]) => [id, { ...s }]));
  }
  /** Grava primeiro no disco; a memória só muda se a gravação der certo. */
  set(userId: string, setting: DistributionSetting) {
    const next = { ...this.all(), [userId]: { ...setting } };
    writeJsonAtomically(this.file, { version: DISTRIBUTION_FILE_VERSION, users: next });
    this.current = next;
  }
}

export type DistributionRoutesDeps = {
  store: DistributionStore;
  audit?: AuditLog;
  /** Conta cadastrada (ativa ou não) que pode receber a configuração. */
  accountExists: (id: string) => boolean;
  /** Quantas pessoas atendem hoje (administrador geral + contas ativas que pegam da fila). */
  attendantCount: () => number;
  /** Chamado depois de salvar, para distribuir na hora o que está na fila. */
  onChange?: () => void;
};

export function distributionRoutes({ store, audit, accountExists, attendantCount, onChange }: DistributionRoutesDeps) {
  const router = express.Router();

  function ownerOnly(req: express.Request, res: express.Response, route: string) {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role === 'admin') return user;
    if (user) auditDenied(audit, user, route, { type: 'account', id: 'distribution' });
    res.status(user ? 403 : 401).json({ error: 'Só o administrador geral configura a distribuição de leads.' });
    return null;
  }

  router.get('/api/admin/distribution', (req, res) => {
    if (!ownerOnly(req, res, 'distribution.view')) return;
    return res.json({ users: store.all(), defaults: DEFAULT_DISTRIBUTION, limits: { min: MIN_CONCURRENT, max: MAX_CONCURRENT } });
  });

  router.put('/api/admin/distribution/:id', (req, res) => {
    const user = ownerOnly(req, res, 'distribution.update');
    if (!user) return;
    const id = String(req.params.id || '');
    if (!USER_ID.test(id) || !accountExists(id)) return res.status(404).json({ error: 'Conta não encontrada.' });
    const checked = validateDistributionSetting(req.body);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const before = store.get(id);
    if (before.mode === checked.value.mode && before.maxConcurrent === checked.value.maxConcurrent) return res.json({ ok: true, unchanged: true, setting: before });
    const step = beginAudit(audit, res, user, { action: 'distribution.update', target: { type: 'account', id } });
    if (!step) return;
    try {
      store.set(id, checked.value);
    } catch {
      console.error('[CRM][distribuição] Falha ao gravar data/distribution.json; nada foi alterado.');
      step.error('save_failed');
      return res.status(500).json({ error: 'Não foi possível salvar a distribuição. Nada foi alterado.' });
    }
    step.ok({ mode: checked.value.mode, maxConcurrent: checked.value.maxConcurrent });
    onChange?.();
    return res.json({ ok: true, unchanged: false, setting: store.get(id) });
  });

  router.get('/api/queue/policy', (req, res) => {
    if (!currentUser(req)) return res.status(401).json({ error: 'Não autenticado.' });
    const attendants = attendantCount();
    return res.json({ attendants, queueOnlyInInbox: queueOnlyInInbox(attendants) });
  });

  return router;
}
