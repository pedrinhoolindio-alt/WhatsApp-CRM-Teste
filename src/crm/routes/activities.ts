// Notas e atividades do Cliente (PR 5 do novo layout, issue #128).
//
// - Dados em data/activities.json, com as regras dos outros stores: falha fechada, schema
//   versionado, gravação atômica com fsync, 0600. Entra no backup e na restauração de data/.
//   Separado de deals.json e das atribuições de conversa.
// - Ligadas ao cliente (clientKey); o negócio é opcional e precisa ser do mesmo cliente.
// - Acesso no servidor: quem já vê o cliente (contato/conversa visível, ou um negócio visível
//   do mesmo telefone) vê e registra notas e atividades dele; o administrador geral vê tudo.
//   Fora do alcance = 404 (sem revelar que existe), com `access.denied` quando há algo ali.
// - Quem muda o quê: nota = autor ou administrador edita/exclui; tarefa = responsável (ou
//   autor/administrador) conclui e reabre; autor ou administrador edita título, texto, prazo e
//   responsável. Responsável precisa ser conta ativa.
// - "Atrasada" não é gravada: a resposta traz `overdue`, calculado pelo prazo.
// - Concorrência: PUT e DELETE exigem expectedVersion; versão velha = 409 com a atual.
// - Auditoria fail-closed (intenção antes; sem auditoria = 503 sem efeito): activities.create,
//   activities.update, activities.delete e activities.cadence. Nunca grava título nem texto.
// - Nada é enviado ao cliente (handoff, seção 11).
import { randomBytes } from 'node:crypto';
import express from 'express';
import { companyScopeOf, currentUser, type CrmUser } from '../../auth.js';
import { DEFAULT_COMPANY_ID } from '../../accounts/companies-store.js';
import { dealCompany } from '../../domain/deals.js';
import { canViewDeal } from '../../domain/access-contract.js';
import {
  activityCompany, ACTIVITY_KINDS, CADENCE, cadenceTasks, changedActivityFields, isActivityKind, isClientKey, isOverdue, isStoredActivity,
  sameClient, validateActivityPatch, validateNewActivity, type Activity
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
  write(put: Activity[], remove: string[] = []) {
    const next = new Map(this.items);
    for (const item of put) next.set(item.id, clone(item));
    for (const id of remove) next.delete(id);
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

/** Ordem da lista: tarefas pendentes por prazo (sem prazo no fim), depois o resto do mais novo ao mais velho. */
function byAgenda(a: Activity, b: Activity): number {
  const openA = a.kind === 'task' && !a.doneAt;
  const openB = b.kind === 'task' && !b.doneAt;
  if (openA !== openB) return openA ? -1 : 1;
  if (openA) return (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.createdAt.localeCompare(b.createdAt);
  return b.createdAt.localeCompare(a.createdAt);
}

type Step = { ok(d?: Record<string, unknown>): void; error(code: string): void };

export function activityRoutes({ store, deals, audit, clientVisible, accountActive, now = () => new Date() }: {
  store: ActivitiesStore;
  deals: DealsStore;
  audit?: AuditLog;
  /** O usuário já vê este cliente pelo contato ou por uma conversa (regras de /api/contacts). */
  clientVisible: (user: CrmUser, clientKey: string) => boolean;
  /** Conta ativa ou o administrador geral (lido na hora). Com empresa: só conta dessa empresa. */
  accountActive: (id: string, companyId?: string) => boolean;
  now?: () => Date;
}) {
  const router = express.Router();
  const isAdmin = (user: CrmUser) => actorOf(user).kind === 'admin';

  function canSeeClient(user: CrmUser, key: string): boolean {
    if (isAdmin(user)) return true;
    if (clientVisible(user, key)) return true;
    const actor = actorOf(user);
    const scope = companyScopeOf(user);
    return deals.list().some(deal => dealCompany(deal) === scope && sameClient(key, deal.phone) && canViewDeal(actor, deal));
  }
  /** Multiempresa: nota/tarefa de outra empresa não existe para quem está nesta. */
  const inScope = (user: CrmUser, item: Activity) => activityCompany(item) === companyScopeOf(user);
  /** Carimbo da empresa (empresa 1 fica sem o campo, como os dados antigos). */
  const stamp = (user: CrmUser) => companyScopeOf(user) !== DEFAULT_COMPANY_ID ? { companyId: companyScopeOf(user) } : {};

  /** Há algo deste cliente no CRM? (só então a recusa vira linha de auditoria) */
  function clientExists(key: string): boolean {
    return store.list().some(item => item.clientKey === key) || deals.list().some(deal => sameClient(key, deal.phone));
  }

  function denyClient(res: express.Response, user: CrmUser, key: string, route: string) {
    if (clientExists(key)) auditDenied(audit, user, route, { type: 'contact', id: key });
    res.status(404).json({ error: 'Cliente não encontrado.' });
  }

  const view = (item: Activity) => ({ ...item, overdue: isOverdue(item, now()) });

  function save(res: express.Response, step: Step, details: Record<string, unknown>, put: Activity[], remove: string[] = []) {
    try {
      store.write(put, remove);
    } catch {
      console.error('[CRM][activities] Falha ao gravar data/activities.json; nada foi alterado.');
      step.error('save_failed');
      res.status(500).json({ error: 'Não foi possível salvar. Nada foi alterado.' });
      return false;
    }
    step.ok(details);
    return true;
  }

  /** Negócio opcional: precisa existir, ser visível e ser do mesmo cliente. */
  function linkedDeal(raw: unknown, key: string, user: CrmUser, res: express.Response, route: string): { ok: true; deal: Deal | null } | { ok: false } {
    if (raw === undefined || raw === null || raw === '') return { ok: true, deal: null };
    if (typeof raw !== 'string') { res.status(400).json({ error: 'Negócio inválido.' }); return { ok: false }; }
    const found = deals.get(raw);
    const deal = found && dealCompany(found) === companyScopeOf(user) ? found : undefined;
    if (!deal || !canViewDeal(actorOf(user), deal)) {
      if (deal) auditDenied(audit, user, route, { type: 'deal', id: raw });
      res.status(404).json({ error: 'Negócio não encontrado.' });
      return { ok: false };
    }
    if (!sameClient(key, deal.phone)) { res.status(400).json({ error: 'Este negócio não é deste cliente.' }); return { ok: false }; }
    return { ok: true, deal };
  }

  /** Responsável da tarefa: quem cria por padrão; outra pessoa só se for conta ativa. */
  function assigneeOf(raw: unknown, user: CrmUser, res: express.Response): { ok: true; id: string } | { ok: false } {
    if (raw === undefined) return { ok: true, id: user.id };
    if (raw === null) { res.status(400).json({ error: 'Tarefa precisa de um responsável.' }); return { ok: false }; }
    if (typeof raw !== 'string' || !raw) { res.status(400).json({ error: 'Responsável inválido.' }); return { ok: false }; }
    if (raw !== user.id && !accountActive(raw, companyScopeOf(user))) { res.status(400).json({ error: 'Responsável não é uma conta ativa.' }); return { ok: false }; }
    return { ok: true, id: raw };
  }

  router.get('/api/activities', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    const client = typeof req.query.client === 'string' ? req.query.client : '';
    if (client && (!isClientKey(client) || !canSeeClient(user, client))) return denyClient(res, user, client, 'activities.list');
    const seen = new Map<string, boolean>();
    const visible = (key: string) => { if (!seen.has(key)) seen.set(key, canSeeClient(user, key)); return seen.get(key)!; };
    const activities = store.list().filter(item => inScope(user, item) && (client ? item.clientKey === client : visible(item.clientKey))).sort(byAgenda).map(view);
    return res.json({ activities, cadence: CADENCE, kinds: ACTIVITY_KINDS });
  });

  router.post('/api/clients/:key/activities', (req, res) => {
    const user = currentUser(req);
    const key = String(req.params.key ?? '');
    if (!isClientKey(key) || !canSeeClient(user, key)) return denyClient(res, user, key, 'activities.create');
    const kind = req.body?.kind;
    if (!isActivityKind(kind)) return res.status(400).json({ error: 'Tipo de atividade desconhecido.' });
    const checked = validateNewActivity(req.body, kind);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const link = linkedDeal(req.body?.dealId, key, user, res, 'activities.create');
    if (!link.ok) return;
    let assigneeId: string | null = null;
    if (kind === 'task') {
      const assignee = assigneeOf(req.body?.assigneeId, user, res);
      if (!assignee.ok) return;
      assigneeId = assignee.id;
    } else if (req.body?.assigneeId !== undefined && req.body?.assigneeId !== null) {
      return res.status(400).json({ error: 'Nota não tem responsável.' });
    }
    if (store.size() >= MAX_ACTIVITIES) return res.status(507).json({ error: 'Limite de atividades do arquivo atingido. Fale com o administrador.' });
    const at = now().toISOString();
    const activity: Activity = {
      ...checked.value, id: newActivityId(), clientKey: key, dealId: link.deal?.id ?? null, assigneeId, kind, cadenceStep: null,
      doneAt: null, doneBy: null, version: 1, createdAt: at, createdBy: user.id, updatedAt: at, ...stamp(user)
    };
    const step = beginAudit(audit, res, user, { action: 'activities.create', target: { type: 'activity', id: activity.id } });
    if (!step) return;
    if (!save(res, step, { kind }, [activity])) return;
    return res.status(201).json({ activity: view(activity) });
  });

  router.post('/api/clients/:key/cadence', (req, res) => {
    const user = currentUser(req);
    const key = String(req.params.key ?? '');
    if (!isClientKey(key) || !canSeeClient(user, key)) return denyClient(res, user, key, 'activities.cadence');
    const link = linkedDeal(req.body?.dealId, key, user, res, 'activities.cadence');
    if (!link.ok) return;
    const assignee = assigneeOf(req.body?.assigneeId, user, res);
    if (!assignee.ok) return;
    const rawStart = req.body?.start;
    let start = now();
    if (rawStart !== undefined && rawStart !== null && rawStart !== '') {
      if (typeof rawStart !== 'string' || Number.isNaN(Date.parse(rawStart)) || !/(Z|[+-]\d{2}:\d{2})$/.test(rawStart)) return res.status(400).json({ error: 'Início da cadência inválido.' });
      start = new Date(rawStart);
    }
    const dealId = link.deal?.id ?? null;
    // Uma cadência em andamento por cliente e negócio: outra só depois de concluir a anterior.
    const open = store.list().filter(item => inScope(user, item) && item.clientKey === key && item.dealId === dealId && item.cadenceStep !== null && !item.doneAt);
    if (open.length) return res.status(409).json({ error: 'Já existe uma cadência em andamento para este cliente.', code: 'cadence_open', activities: open.sort(byAgenda).map(view) });
    if (store.size() + CADENCE.length > MAX_ACTIVITIES) return res.status(507).json({ error: 'Limite de atividades do arquivo atingido. Fale com o administrador.' });
    const at = now().toISOString();
    const created: Activity[] = cadenceTasks(start).map(task => ({
      ...task, id: newActivityId(), clientKey: key, dealId, assigneeId: assignee.id, kind: 'task', doneAt: null, doneBy: null,
      version: 1, createdAt: at, createdBy: user.id, updatedAt: at, ...stamp(user)
    }));
    const step = beginAudit(audit, res, user, { action: 'activities.cadence', target: { type: 'contact', id: key } });
    if (!step) return;
    if (!save(res, step, { kind: 'task' }, created)) return;
    return res.status(201).json({ activities: created.map(view) });
  });

  /** Atividade visível, ou 404 (com auditoria quando existe). */
  function visibleActivity(req: express.Request, res: express.Response, user: CrmUser, route: string): Activity | null {
    const id = String(req.params.id ?? '');
    const found = store.get(id);
    const activity = found && inScope(user, found) ? found : undefined;
    if (!activity || !canSeeClient(user, activity.clientKey)) {
      if (activity) auditDenied(audit, user, route, { type: 'activity', id });
      res.status(404).json({ error: 'Atividade não encontrada.' });
      return null;
    }
    return activity;
  }

  router.put('/api/activities/:id', (req, res) => {
    const user = currentUser(req);
    const activity = visibleActivity(req, res, user, 'activities.update');
    if (!activity) return;
    const expected = versionOf(req.body?.expectedVersion);
    if (expected === null) return res.status(400).json({ error: 'Informe expectedVersion.' });
    if (expected !== activity.version) return res.status(409).json({ error: 'A atividade mudou desde que você abriu. Confira e tente de novo.', code: 'stale_version', activity: view(activity) });
    const author = activity.createdBy === user.id || isAdmin(user);
    const checked = validateActivityPatch(req.body?.fields ?? {}, activity.kind);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const changed: string[] = changedActivityFields(activity, checked.value);
    let assigneeId = activity.assigneeId;
    if (req.body && 'assigneeId' in req.body) {
      if (activity.kind !== 'task') return res.status(400).json({ error: 'Nota não tem responsável.' });
      const assignee = assigneeOf(req.body.assigneeId, user, res);
      if (!assignee.ok) return;
      if (assignee.id !== activity.assigneeId) { assigneeId = assignee.id; changed.push('assigneeId'); }
    }
    if (changed.length && !author) return res.status(403).json({ error: 'Só quem criou (ou o administrador) edita os dados principais.' });
    let doneAt = activity.doneAt;
    let doneBy = activity.doneBy;
    const done = req.body?.done;
    if (done !== undefined) {
      if (typeof done !== 'boolean') return res.status(400).json({ error: 'done precisa ser verdadeiro ou falso.' });
      if (activity.kind !== 'task') return res.status(400).json({ error: 'Só tarefa pode ser concluída.' });
      if (done && !activity.doneAt) { doneAt = now().toISOString(); doneBy = user.id; }
      if (!done && activity.doneAt) { doneAt = null; doneBy = null; }
    }
    const doneChanged = doneAt !== activity.doneAt;
    if (doneChanged && !author && activity.assigneeId !== user.id) return res.status(403).json({ error: 'Só o responsável, quem criou ou o administrador conclui ou reabre esta tarefa.' });
    if (changed.length === 0 && !doneChanged) return res.json({ ok: true, unchanged: true, activity: view(activity) });
    const next: Activity = { ...activity, ...checked.value, assigneeId, doneAt, doneBy, version: activity.version + 1, updatedAt: now().toISOString() };
    const step = beginAudit(audit, res, user, { action: 'activities.update', target: { type: 'activity', id: activity.id } });
    if (!step) return;
    const details: Record<string, unknown> = { changed };
    if (doneChanged) details.done = doneAt !== null;
    if (!save(res, step, details, [next])) return;
    return res.json({ ok: true, unchanged: false, activity: view(next) });
  });

  router.delete('/api/activities/:id', (req, res) => {
    const user = currentUser(req);
    const activity = visibleActivity(req, res, user, 'activities.delete');
    if (!activity) return;
    if (activity.kind !== 'note') return res.status(400).json({ error: 'Tarefa não é excluída: conclua a tarefa.' });
    if (activity.createdBy !== user.id && !isAdmin(user)) return res.status(403).json({ error: 'Só quem escreveu a nota (ou o administrador) pode excluí-la.' });
    const expected = versionOf(req.body?.expectedVersion);
    if (expected === null) return res.status(400).json({ error: 'Informe expectedVersion.' });
    if (expected !== activity.version) return res.status(409).json({ error: 'A nota mudou desde que você abriu. Confira e tente de novo.', code: 'stale_version', activity: view(activity) });
    const step = beginAudit(audit, res, user, { action: 'activities.delete', target: { type: 'activity', id: activity.id } });
    if (!step) return;
    if (!save(res, step, { kind: 'note' }, [], [activity.id])) return;
    return res.json({ ok: true });
  });

  return router;
}
