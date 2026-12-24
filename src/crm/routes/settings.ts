// F1.8 (ADR-002, seção 8A, PR 7a): horário de atendimento e limites dos alertas de tempo.
//
// - Só o administrador geral consulta e altera (capacidade settings.manage, que nenhuma caixa
//   concede). Conta de atendente recebe 403 e uma linha `access.denied`.
// - Valores em data/settings.json, com as regras de arquivo da seção 5: falha fechada (arquivo
//   ilegível ou fora do schema impede a partida), schema versionado, gravação atômica com
//   fsync, 0600. Entra no backup e na restauração de data/.
// - Validação no servidor (src/domain/sla-settings.ts): valor fora da regra = 400 e nada é
//   gravado. Cada alteração entra na auditoria (`settings.update`, com as partes alteradas,
//   sem os valores). Salvar sem mudança não grava nem audita.
// - Arquivo ausente = valores iniciais da seção 8A (24 horas por dia).
import express from 'express';
import path from 'node:path';
import { companyScopeOf, currentUser } from '../../auth.js';
import { DEFAULT_COMPANY_ID } from '../../accounts/companies-store.js';
import { companySettingsFile } from '../company-settings.js';
import { changedSections, DEFAULT_SLA_SETTINGS, validateSlaSettings, type SlaSettings } from '../../domain/sla-settings.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { auditDenied, beginAudit } from '../audited.js';
import { LocalStoreReadError, readJsonStore, writeJsonAtomically } from '../stores.js';

export const SETTINGS_FILE_VERSION = 1;

type StoredSettings = { settings: SlaSettings; updatedAt: string | null; updatedBy: string | null };

function clone(settings: Readonly<SlaSettings>): SlaSettings {
  return JSON.parse(JSON.stringify(settings));
}

/** Lê data/settings.json. Ausente = valores iniciais; qualquer desvio = LocalStoreReadError. */
export function readSettingsFile(file: string): StoredSettings {
  const raw = readJsonStore(file);
  if (raw === null) return { settings: clone(DEFAULT_SLA_SETTINGS), updatedAt: null, updatedBy: null };
  const data = raw as Record<string, unknown>;
  if (typeof raw !== 'object' || Array.isArray(raw) || data.version !== SETTINGS_FILE_VERSION) throw new LocalStoreReadError(file, 'corrompido');
  const checked = validateSlaSettings(data.settings);
  if (!checked.ok) throw new LocalStoreReadError(file, 'corrompido');
  const updatedAt = data.updatedAt;
  const updatedBy = data.updatedBy;
  if (typeof updatedAt !== 'string' || Number.isNaN(Date.parse(updatedAt)) || typeof updatedBy !== 'string' || !updatedBy) {
    throw new LocalStoreReadError(file, 'corrompido');
  }
  return { settings: checked.value, updatedAt, updatedBy };
}

/** Configurações em memória, isoladas por empresa. Empresa principal mantém settings.json. */
export class SettingsStore {
  private readonly current = new Map<string, StoredSettings>();
  constructor(readonly file: string) {
    // Valida o arquivo legado na partida: corrupção continua impedindo o servidor de subir.
    this.current.set(DEFAULT_COMPANY_ID, readSettingsFile(file));
  }
  private fileFor(companyId: string) {
    return companySettingsFile(path.dirname(this.file), companyId, path.basename(this.file));
  }
  get(companyId = DEFAULT_COMPANY_ID): StoredSettings {
    let value = this.current.get(companyId);
    if (!value) {
      value = readSettingsFile(this.fileFor(companyId));
      this.current.set(companyId, value);
    }
    return { settings: clone(value.settings), updatedAt: value.updatedAt, updatedBy: value.updatedBy };
  }
  /** Grava primeiro no disco; a memória só muda se a gravação der certo. */
  save(settings: SlaSettings, by: string, at: Date, companyId = DEFAULT_COMPANY_ID) {
    const next: StoredSettings = { settings: clone(settings), updatedAt: at.toISOString(), updatedBy: by };
    writeJsonAtomically(this.fileFor(companyId), { version: SETTINGS_FILE_VERSION, ...next });
    this.current.set(companyId, next);
  }
}

export function settingsRoutes({ store, audit, now = () => new Date() }: { store: SettingsStore; audit?: AuditLog; now?: () => Date }) {
  const router = express.Router();

  function ownerOnly(req: express.Request, res: express.Response, route: string) {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role === 'admin' && user.kind !== 'user') return user;
    if (user) auditDenied(audit, user, route, { type: 'settings', id: 'sla' });
    res.status(403).json({ error: 'Só o administrador geral altera o horário e os limites dos alertas.' });
    return null;
  }

  router.get('/api/admin/settings', (req, res) => {
    const user = ownerOnly(req, res, 'settings.view');
    if (!user) return;
    const companyId = companyScopeOf(user);
    return res.json({ ...store.get(companyId), defaults: DEFAULT_SLA_SETTINGS });
  });

  router.put('/api/admin/settings', (req, res) => {
    const user = ownerOnly(req, res, 'settings.update');
    if (!user) return;
    const checked = validateSlaSettings(req.body?.settings);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const companyId = companyScopeOf(user);
    const before = store.get(companyId);
    const changed = changedSections(before.settings, checked.value);
    if (changed.length === 0) return res.json({ ok: true, unchanged: true, ...before });
    const step = beginAudit(audit, res, user, { action: 'settings.update', target: { type: 'settings', id: `sla:${companyId}` } });
    if (!step) return;
    try {
      store.save(checked.value, user.id, now(), companyId);
    } catch {
      console.error('[CRM][settings] Falha ao gravar data/settings.json; nada foi alterado.');
      step.error('save_failed');
      return res.status(500).json({ error: 'Não foi possível salvar as configurações. Nada foi alterado.' });
    }
    step.ok({ changed });
    return res.json({ ok: true, unchanged: false, ...store.get(companyId) });
  });

  return router;
}
