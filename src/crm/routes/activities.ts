// Atividades do funil (PR 5 do novo layout): tarefas de follow-up e notas de cada negócio.
//
// - Dados em data/activities.json, com as regras dos outros stores: falha fechada, schema
//   versionado, gravação atômica com fsync, 0600. Entra no backup de data/.
// - Sem permissão nova: quem vê o negócio vê as atividades dele (canViewDeal); quem edita o
//   negócio cria e muda as atividades (canEditDeal). Negócio fora do alcance = 404 auditado.
// - Concorrência: PUT exige expectedVersion; versão velha = 409 com a atividade atual.
// - Auditoria: activities.create, activities.update (nomes dos campos e "feita"),
//   activities.cadence. Nunca grava o texto da nota nem o título.
// - Nada é enviado ao cliente: a tarefa só lembra o atendente (handoff, seção 11).
// - Não há exclusão: a tarefa é marcada como feita e a nota fica como registro.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { currentUser, type CrmUser } from '../../auth.js';
import { canEditDeal, canViewDeal } from '../../domain/access-contract.js';
import {
  ACTIVITY_KINDS, CADENCE, cadenceTasks, changedActivityFields, isActivityKind, isStoredActivity,
  validateActivityPatch, validateNewActivity, type Activity
} from '../../domain/activities.js';
import type { Deal } from '../../domain/deals.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { actorOf } from '../access.js';
import { auditDenied, beginAudit } from '../audited.js';
import { LocalStoreReadError, readJsonStore, writeJsonAtomically } from '../stores.js';
import type { DealsStore } from './deals.js';

export const ACTIVITIES_FILE_VERSION = 1;
/** Teto defensivo do arquivo (lista inteira em memória). Acima disso, cadastro novo = 507. */
export const MAX_ACTIVITIES = 100_000;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/** Lê data/activities.json. Ausente = lista vazia; qualquer desvio = LocalStoreReadError. */
export function readActivitiesFile(file: string): Activity[] {
  const raw = readJsonStore(file);
  if (raw === null) return [];
  const data = raw as Record<string, unknown>;
  if (typeof raw !== 'object' || Array.isArray(raw) || data.version !== ACTIVITIES_FILE_VERSION || !Array.isArray(data.activities)) {
    throw new LocalStoreReadError(file, 'corrompido');
  }
  const ids = new Set<string>();
  for (const item of data.activities) {
    if (!isStoredActivity(item) || ids.has(item.id)) throw new LocalStoreReadError(file, 'corrompido');
    ids.add(item.id);
  }
  return data.activities as Activity[];
}

export class ActivitiesStore {
  private items = new Map<string, Activity>();
  constructor(readonly file: string) {
    for (const item of readActivitiesFile(file)) this.items.set(item.id, item);
  }
  list(): Activity[] {
    return [...this.items.values()].map(clone);
  }
  get(id: string): Activity | undefined {
    const item = this.items.get(id);
    return item ? clone(item) : undefined;
  }
  size(): number {
    return this.items.size;
  }
  /** Grava primeiro no disco (uma gravação para o lote); a memória só muda se der certo. */
  putAll(list: Activity[]) {
    const next = new Map(this.items);
    for (const item of list) next.set(item.id, clone(item));
    writeJsonAtomically(this.file, { version: ACTIVITIES_FILE_VERSION, activities: [...next.values()] });
    this.items = next;
  }
}

function newActivityId(): string {
  return 'a_' + randomBytes(12).toString('base64url');
}

function versionOf(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 1 ? (value as number) : null;
}

/** Ordem da lista: tarefas abertas por prazo (sem prazo no fim), depois o resto do mais novo ao mais velho. */
function byAgenda(a: Activity, b: Activity): number {
  const openA = a.kind === 'task' && !a.doneAt;
  const openB = b.kind === 'task' && !b.doneAt;
  if (openA !== openB) return openA ? -1 : 1;
  if (openA) return (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.createdAt.localeCompare(b.createdAt);
  return b.createdAt.localeCompare(a.createdAt);
}

export function activityRoutes({ store, deals, audit, now = () => new Date() }: {
  store: ActivitiesStore;
  deals: DealsStore;
  audit?: AuditLog;
  now?: () => Date;
}) {
  const router = express.Router();

  /** Negócio visível, ou 404 (com auditoria se existe e está fora do alcance). */
  function visibleDeal(id: string, res: express.Response, user: CrmUser, route: string): Deal | null {
    const deal = deals.get(id);
    if (!deal || !canViewDeal(actorOf(user), deal)) {
      if (deal) auditDenied(audit, user, route, { type: 'deal', id });
      res.status(404).json({ error: 'Negócio não encontrado.' });
      return null;
    }
    return deal;
  }

  function save(res: express.Response, list: Activity[], step: { ok(d?: Record<string, unknown>): void; error(code: string): void }, details: Record<string, unknown>) {
    try {
      store.putAll(list);
    } catch {
      console.error('[CRM][activities] Falha ao gravar data/activities.json; nada foi alterado.');
      step.error('save_failed');
      res.status(500).json({ error: 'Não foi possível salvar a atividade. Nada foi alterado.' });
      return false;
    }
    step.ok(details);
    return true;
  }

  router.get('/api/activities', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    const actor = actorOf(user);
    const dealId = typeof req.query.dealId === 'string' ? req.query.dealId : '';
    if (dealId && !visibleDeal(dealId, res, user, 'activities.list')) return;
    const visible = new Map(deals.list().filter(deal => canViewDeal(actor, deal)).map(deal => [deal.id, deal]));
    const activities = store.list().filter(item => visible.has(item.dealId) && (!dealId || item.dealId === dealId)).sort(byAgenda);
    return res.json({ activities, cadence: CADENCE, kinds: ACTIVITY_KINDS });
  });

  router.post('/api/deals/:id/activities', (req, res) => {
    const user = currentUser(req);
    const deal = visibleDeal(String(req.params.id ?? ''), res, user, 'activities.create');
    if (!deal) return;
    if (!canEditDeal(actorOf(user), deal)) return res.status(403).json({ error: 'Sua conta só vê este negócio; registrar atividade pede outra permissão.' });
    const kind = req.body?.kind;
    if (!isActivityKind(kind)) return res.status(400).json({ error: 'Tipo de atividade desconhecido.' });
    const checked = validateNewActivity(req.body, kind);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    if (store.size() >= MAX_ACTIVITIES) return res.status(507).json({ error: 'Limite de atividades do arquivo atingido. Fale com o administrador.' });
    const at = now().toISOString();
    const activity: Activity = {
      ...checked.value, id: newActivityId(), dealId: deal.id, kind, cadenceStep: null, doneAt: null, doneBy: null,
      version: 1, createdAt: at, createdBy: user.id, updatedAt: at
    };
    const step = beginAudit(audit, res, user, { action: 'activities.create', target: { type: 'activity', id: activity.id } });
    if (!step) return;
    if (!save(res, [activity], step, { kind })) return;
    return res.status(201).json({ activity });
  });

  router.post('/api/deals/:id/cadence', (req, res) => {
    const user = currentUser(req);
    const deal = visibleDeal(String(req.params.id ?? ''), res, user, 'activities.cadence');
    if (!deal) return;
    if (!canEditDeal(actorOf(user), deal)) return res.status(403).json({ error: 'Sua conta só vê este negócio; criar a cadência pede outra permissão.' });
    const rawStart = req.body?.start;
    let start = now();
    if (rawStart !== undefined && rawStart !== null && rawStart !== '') {
      if (typeof rawStart !== 'string' || Number.isNaN(Date.parse(rawStart)) || !/(Z|[+-]\d{2}:\d{2})$/.test(rawStart)) return res.status(400).json({ error: 'Início da cadência inválido.' });
      start = new Date(rawStart);
    }
    // Uma cadência aberta por negócio: só cria outra depois que todas as tarefas da anterior foram feitas.
    const open = store.list().filter(item => item.dealId === deal.id && item.cadenceStep !== null && !item.doneAt);
    if (open.length) return res.status(409).json({ error: 'Este negócio já tem uma cadência em andamento.', code: 'cadence_open', activities: open.sort(byAgenda) });
    if (store.size() + CADENCE.length > MAX_ACTIVITIES) return res.status(507).json({ error: 'Limite de atividades do arquivo atingido. Fale com o administrador.' });
    const at = now().toISOString();
    const created: Activity[] = cadenceTasks(start).map(task => ({
      ...task, id: newActivityId(), dealId: deal.id, kind: 'task', doneAt: null, doneBy: null,
      version: 1, createdAt: at, createdBy: user.id, updatedAt: at
    }));
    const step = beginAudit(audit, res, user, { action: 'activities.cadence', target: { type: 'deal', id: deal.id } });
    if (!step) return;
    if (!save(res, created, step, { kind: 'task' })) return;
    return res.status(201).json({ activities: created });
  });

  router.put('/api/activities/:id', (req, res) => {
    const user = currentUser(req);
    const id = String(req.params.id ?? '');
    const activity = store.get(id);
    const deal = activity ? deals.get(activity.dealId) : undefined;
    const actor = actorOf(user);
    if (!activity || !deal || !canViewDeal(actor, deal)) {
      if (activity) auditDenied(audit, user, 'activities.update', { type: 'activity', id });
      return res.status(404).json({ error: 'Atividade não encontrada.' });
    }
    if (!canEditDeal(actor, deal)) return res.status(403).json({ error: 'Sua conta só vê este negócio; mudar a atividade pede outra permissão.' });
    const expected = versionOf(req.body?.expectedVersion);
    if (expected === null) return res.status(400).json({ error: 'Informe expectedVersion.' });
    if (expected !== activity.version) return res.status(409).json({ error: 'A atividade mudou desde que você abriu. Confira e tente de novo.', code: 'stale_version', activity });
    const checked = validateActivityPatch(req.body?.fields ?? {}, activity.kind);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const changed: string[] = changedActivityFields(activity, checked.value);
    let doneAt = activity.doneAt;
    let doneBy = activity.doneBy;
    const done = req.body?.done;
    if (done !== undefined) {
      if (typeof done !== 'boolean') return res.status(400).json({ error: 'done precisa ser verdadeiro ou falso.' });
      if (activity.kind !== 'task') return res.status(400).json({ error: 'Só tarefa pode ser marcada como feita.' });
      if (done && !activity.doneAt) { doneAt = now().toISOString(); doneBy = user.id; }
      if (!done && activity.doneAt) { doneAt = null; doneBy = null; }
    }
    const doneChanged = doneAt !== activity.doneAt;
    if (changed.length === 0 && !doneChanged) return res.json({ ok: true, unchanged: true, activity });
    const next: Activity = { ...activity, ...checked.value, doneAt, doneBy, version: activity.version + 1, updatedAt: now().toISOString() };
    const step = beginAudit(audit, res, user, { action: 'activities.update', target: { type: 'activity', id } });
    if (!step) return;
    const details: Record<string, unknown> = { changed };
    if (doneChanged) details.done = doneAt !== null;
    if (!save(res, [next], step, details)) return;
    return res.json({ ok: true, unchanged: false, activity: next });
  });

  return router;
}
