// Negócios e oportunidades do funil comercial genérico.
//
// - Dados em data/deals.json, com as regras de arquivo dos outros stores: falha fechada
//   (arquivo ilegível ou fora do schema impede a partida), schema versionado, gravação
//   atômica com fsync, 0600. Entra no backup e na restauração de data/.
// - Permissões no servidor (src/domain/access-contract.ts): cada conta ativa vê e edita os
//   negócios que estão com ela; deals.view_all vê todos; deals.manage edita e distribui os de
//   outros. Fora do alcance = 404 com uma linha `access.denied`.
// - Concorrência: PUT e mudança de etapa exigem expectedVersion; versão velha = 409 com o
//   negócio atual, e nada é gravado.
// - Auditoria: deals.create, deals.update (só os nomes dos campos) e deals.stage (etapa antes e
//   depois). Intenção gravada antes; sem auditoria disponível = 503 sem efeito.
// - Sem valores em reais, descontos ou mensagens automáticas (handoff, seções 3, 4 e 11).
import { randomBytes } from 'node:crypto';
import express from 'express';
import { currentUser, type CrmUser } from '../../auth.js';
import { canCreateDeal, canEditDeal, canSetDealOwner, canViewDeal } from '../../domain/access-contract.js';
import {
  changedDealFields, DEAL_ORIGINS, DEAL_STAGES, isDealStage, isStoredDeal, normalizeLegacyStage, validateDealPatch, validateNewDeal,
  type Deal, type DealStage
} from '../../domain/deals.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { actorOf } from '../access.js';
import { auditDenied, beginAudit } from '../audited.js';
import { LocalStoreReadError, readJsonStore, writeJsonAtomically } from '../stores.js';

export const DEALS_FILE_VERSION = 1;
export const PIPELINE_STAGES_FILE_VERSION = 1;
export type PipelineStage = { id: string; label: string; outcome: 'open' | 'won' | 'lost'; active: boolean };
export const DEFAULT_PIPELINE_STAGES: PipelineStage[] = DEAL_STAGES.map(stage => ({
  ...stage,
  outcome: stage.id === 'ganho' ? 'won' : stage.id === 'perdido' ? 'lost' : 'open',
  active: true
}));

export function validatePipelineStages(input: unknown): { ok: true; value: PipelineStage[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || input.length < 2 || input.length > 20) return { ok: false, error: 'O funil precisa ter entre 2 e 20 etapas ativas.' };
  const ids = new Set<string>();
  const labels = new Set<string>();
  const value: PipelineStage[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false, error: 'Etapa inválida.' };
    const stage = item as Record<string, unknown>;
    if (typeof stage.id !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(stage.id) || ids.has(stage.id)) return { ok: false, error: 'Identificador de etapa inválido ou repetido.' };
    if (typeof stage.label !== 'string' || !stage.label.trim() || stage.label.trim().length > 40) return { ok: false, error: 'O nome de cada etapa deve ter de 1 a 40 caracteres.' };
    const label = stage.label.trim();
    const normalized = label.toLocaleLowerCase('pt-BR');
    if (labels.has(normalized)) return { ok: false, error: 'Não pode haver etapas com nomes repetidos.' };
    const outcome = stage.id === 'ganho' ? 'won' : stage.id === 'perdido' ? 'lost' : 'open';
    if (stage.outcome !== undefined && stage.outcome !== outcome) return { ok: false, error: 'O tipo das etapas Ganho e Perdido não pode ser alterado.' };
    ids.add(stage.id); labels.add(normalized);
    value.push({ id: stage.id, label, outcome, active: true });
  }
  if (!ids.has('ganho') || !ids.has('perdido')) return { ok: false, error: 'As etapas Ganho e Perdido são obrigatórias e não podem ser arquivadas.' };
  return { ok: true, value };
}

/** Configuração do funil. Etapas arquivadas ficam guardadas para preservar referências históricas. */
export class PipelineStagesStore {
  private stages: PipelineStage[];
  constructor(readonly file: string) {
    const raw = readJsonStore(file);
    if (raw === null) { this.stages = clone(DEFAULT_PIPELINE_STAGES); return; }
    const data = raw as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || data.version !== PIPELINE_STAGES_FILE_VERSION || !Array.isArray(data.stages)) {
      throw new LocalStoreReadError(file, 'corrompido');
    }
    const all = data.stages as PipelineStage[];
    const ids = new Set<string>();
    const validAll = all.every(stage => {
      if (!stage || typeof stage.id !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(stage.id)
        || typeof stage.label !== 'string' || !stage.label.trim() || stage.label.length > 40
        || !['open','won','lost'].includes(stage.outcome) || typeof stage.active !== 'boolean'
        || ids.has(stage.id)) return false;
      ids.add(stage.id);
      if (stage.id === 'ganho' && stage.outcome !== 'won') return false;
      if (stage.id === 'perdido' && stage.outcome !== 'lost') return false;
      if (!['ganho','perdido'].includes(stage.id) && stage.outcome !== 'open') return false;
      return true;
    });
    const active = all.filter(stage => stage.active === true);
    const checked = validatePipelineStages(active);
    if (!validAll || !checked.ok) throw new LocalStoreReadError(file, 'corrompido');
    this.stages = clone(all);
  }
  list(): PipelineStage[] { return clone(this.stages.filter(stage => stage.active)); }
  all(): PipelineStage[] { return clone(this.stages); }
  save(active: PipelineStage[]) {
    const checked = validatePipelineStages(active);
    if (!checked.ok) throw new Error(checked.error);
    const next = checked.value.map(stage => ({ ...stage, active: true }));
    const activeIds = new Set(next.map(stage => stage.id));
    for (const old of this.stages) if (!activeIds.has(old.id)) next.push({ ...old, active: false });
    writeJsonAtomically(this.file, { version: PIPELINE_STAGES_FILE_VERSION, stages: next });
    this.stages = next;
  }
}
/** Teto defensivo do arquivo (lista inteira em memória). Acima disso, cadastro novo = 507. */
export const MAX_DEALS = 20_000;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

/** Lê data/deals.json. Ausente = lista vazia; qualquer desvio = LocalStoreReadError. */
export function readDealsFile(file: string): Deal[] {
  const raw = readJsonStore(file);
  if (raw === null) return [];
  const data = raw as Record<string, unknown>;
  if (typeof raw !== 'object' || Array.isArray(raw) || data.version !== DEALS_FILE_VERSION || !Array.isArray(data.deals)) {
    throw new LocalStoreReadError(file, 'corrompido');
  }
  const ids = new Set<string>();
  for (const deal of data.deals) {
    if (!isStoredDeal(deal) || ids.has(deal.id)) throw new LocalStoreReadError(file, 'corrompido');
    ids.add(deal.id);
  }
  return (data.deals as Deal[]).map(deal => {
    const stage = normalizeLegacyStage(deal.stage);
    const stageHistory = deal.stageHistory.map(item => ({ ...item, stage: normalizeLegacyStage(item.stage) }));
    return { ...deal, stage, stageHistory } as Deal;
  });
}

/** Negócios em memória, lidos na partida (falha fechada) e gravados só por aqui. */
export class DealsStore {
  private deals = new Map<string, Deal>();
  constructor(readonly file: string) {
    for (const deal of readDealsFile(file)) this.deals.set(deal.id, deal);
  }
  list(): Deal[] {
    return [...this.deals.values()].map(clone);
  }
  get(id: string): Deal | undefined {
    const deal = this.deals.get(id);
    return deal ? clone(deal) : undefined;
  }
  size(): number {
    return this.deals.size;
  }
  /** Grava primeiro no disco; a memória só muda se a gravação der certo. */
  put(deal: Deal) {
    const next = new Map(this.deals);
    next.set(deal.id, clone(deal));
    writeJsonAtomically(this.file, { version: DEALS_FILE_VERSION, deals: [...next.values()] });
    this.deals = next;
  }
}

function newDealId(): string {
  return 'd_' + randomBytes(12).toString('base64url');
}

function versionOf(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 1 ? (value as number) : null;
}

export function dealRoutes({ store, pipelineStages, audit, ownerExists, now = () => new Date() }: {
  store: DealsStore;
  pipelineStages: PipelineStagesStore;
  audit?: AuditLog;
  /** Conta ativa ou o administrador geral (lido na hora, como na transferência de conversas). */
  ownerExists: (id: string) => boolean;
  now?: () => Date;
}) {
  const router = express.Router();

  /** Negócio visível para o usuário, ou 404 (com auditoria se existe e está fora do alcance). */
  function visibleDeal(req: express.Request, res: express.Response, user: CrmUser, route: string): Deal | null {
    const id = String(req.params.id ?? '');
    const deal = store.get(id);
    if (!deal || !canViewDeal(actorOf(user), deal)) {
      if (deal) auditDenied(audit, user, route, { type: 'deal', id });
      res.status(404).json({ error: 'Negócio não encontrado.' });
      return null;
    }
    return deal;
  }

  function save(res: express.Response, deal: Deal, step: { ok(d?: Record<string, unknown>): void; error(code: string): void }, details: Record<string, unknown>) {
    try {
      store.put(deal);
    } catch {
      console.error('[CRM][deals] Falha ao gravar data/deals.json; nada foi alterado.');
      step.error('save_failed');
      res.status(500).json({ error: 'Não foi possível salvar o negócio. Nada foi alterado.' });
      return false;
    }
    step.ok(details);
    return true;
  }

  router.get('/api/deals', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = actorOf(currentUser(req));
    const deals = store.list().filter(deal => canViewDeal(actor, deal));
    return res.json({ deals, stages: pipelineStages.list(), origins: DEAL_ORIGINS, canManageStages: currentUser(req).role === 'admin' });
  });

  router.post('/api/deals', (req, res) => {
    const user = currentUser(req);
    const actor = actorOf(user);
    if (!canCreateDeal(actor)) return res.status(403).json({ error: 'Sua conta não cadastra negócios.' });
    const checked = validateNewDeal(req.body);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const stage: DealStage = req.body?.stage === undefined ? 'novo_lead' : req.body.stage;
    if (!isDealStage(stage) || !pipelineStages.list().some(item => item.id === stage)) return res.status(400).json({ error: 'Etapa desconhecida ou arquivada.' });
    // Responsável: quem cria, salvo quem distribui (deals.manage), que escolhe outra conta ou ninguém.
    const requested = req.body?.ownerId === undefined ? user.id : req.body.ownerId;
    if (requested !== null && typeof requested !== 'string') return res.status(400).json({ error: 'Responsável inválido.' });
    if (!canSetDealOwner(actor, user.id, requested)) return res.status(403).json({ error: 'Sua conta não distribui negócios para outras pessoas.' });
    if (requested !== null && requested !== user.id && !ownerExists(requested)) return res.status(400).json({ error: 'Responsável não é uma conta ativa.' });
    if (store.size() >= MAX_DEALS) return res.status(507).json({ error: 'Limite de negócios do arquivo atingido. Fale com o administrador.' });
    const at = now().toISOString();
    const deal: Deal = {
      ...checked.value, id: newDealId(), stage, ownerId: requested, version: 1,
      createdAt: at, createdBy: user.id, updatedAt: at, stageHistory: [{ stage, at, by: user.id }]
    };
    const step = beginAudit(audit, res, user, { action: 'deals.create', target: { type: 'deal', id: deal.id } });
    if (!step) return;
    if (!save(res, deal, step, { stageAfter: stage, ownerAfter: requested })) return;
    return res.status(201).json({ deal });
  });

  router.put('/api/deals/:id', (req, res) => {
    const user = currentUser(req);
    const deal = visibleDeal(req, res, user, 'deals.update');
    if (!deal) return;
    const actor = actorOf(user);
    if (!canEditDeal(actor, deal)) return res.status(403).json({ error: 'Sua conta só vê este negócio; editar pede outra permissão.' });
    const expected = versionOf(req.body?.expectedVersion);
    if (expected === null) return res.status(400).json({ error: 'Informe expectedVersion.' });
    if (expected !== deal.version) return res.status(409).json({ error: 'O negócio mudou desde que você abriu. Confira e tente de novo.', code: 'stale_version', deal });
    const checked = validateDealPatch(req.body?.fields ?? {});
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const changed: string[] = changedDealFields(deal, checked.value);
    let ownerId = deal.ownerId;
    if (req.body && 'ownerId' in req.body) {
      const to = req.body.ownerId;
      if (to !== null && typeof to !== 'string') return res.status(400).json({ error: 'Responsável inválido.' });
      if (!canSetDealOwner(actor, deal.ownerId, to)) return res.status(403).json({ error: 'Sua conta não distribui negócios.' });
      if (to !== null && to !== deal.ownerId && !ownerExists(to)) return res.status(400).json({ error: 'Responsável não é uma conta ativa.' });
      ownerId = to;
    }
    if (changed.length === 0 && ownerId === deal.ownerId) return res.json({ ok: true, unchanged: true, deal });
    const next: Deal = { ...deal, ...checked.value, ownerId, version: deal.version + 1, updatedAt: now().toISOString() };
    const step = beginAudit(audit, res, user, { action: 'deals.update', target: { type: 'deal', id: deal.id } });
    if (!step) return;
    const details: Record<string, unknown> = { changed };
    if (ownerId !== deal.ownerId) Object.assign(details, { ownerBefore: deal.ownerId, ownerAfter: ownerId });
    if (!save(res, next, step, details)) return;
    return res.json({ ok: true, unchanged: false, deal: next });
  });

  router.post('/api/deals/:id/stage', (req, res) => {
    const user = currentUser(req);
    const deal = visibleDeal(req, res, user, 'deals.stage');
    if (!deal) return;
    if (!canEditDeal(actorOf(user), deal)) return res.status(403).json({ error: 'Sua conta só vê este negócio; mover de etapa pede outra permissão.' });
    const stage = req.body?.stage;
    if (!isDealStage(stage) || !pipelineStages.list().some(item => item.id === stage)) return res.status(400).json({ error: 'Etapa desconhecida ou arquivada.' });
    const expected = versionOf(req.body?.expectedVersion);
    if (expected === null) return res.status(400).json({ error: 'Informe expectedVersion.' });
    if (expected !== deal.version) return res.status(409).json({ error: 'O negócio mudou desde que você abriu. Confira e tente de novo.', code: 'stale_version', deal });
    if (stage === deal.stage) return res.json({ ok: true, unchanged: true, deal });
    const at = now().toISOString();
    // Qualquer etapa pode ir para qualquer outra (voltar inclusive): o histórico guarda o caminho.
    const next: Deal = { ...deal, stage, version: deal.version + 1, updatedAt: at, stageHistory: [...deal.stageHistory, { stage, at, by: user.id }] };
    const step = beginAudit(audit, res, user, { action: 'deals.stage', target: { type: 'deal', id: deal.id } });
    if (!step) return;
    if (!save(res, next, step, { stageBefore: deal.stage, stageAfter: stage })) return;
    return res.json({ ok: true, unchanged: false, deal: next });
  });


  router.put('/api/admin/pipeline-stages', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role !== 'admin') {
      if (user) auditDenied(audit, user, 'pipeline_stages.update', { type: 'settings', id: 'pipeline-stages' });
      return res.status(403).json({ error: 'Só o administrador geral pode configurar as etapas do funil.' });
    }
    const checked = validatePipelineStages(req.body?.stages);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const activeBefore = new Set(pipelineStages.list().map(stage => stage.id));
    const archivedIds = new Set(pipelineStages.all().filter(stage => !stage.active).map(stage => stage.id));
    if (checked.value.some(stage => archivedIds.has(stage.id) && !activeBefore.has(stage.id))) {
      return res.status(400).json({ error: 'Uma etapa arquivada não pode ter seu identificador reutilizado. Escolha outro nome para a nova etapa.' });
    }
    const nextIds = new Set(checked.value.map(stage => stage.id));
    const occupied = store.list().filter(deal => !nextIds.has(deal.stage));
    if (occupied.length) {
      const ids = [...new Set(occupied.map(deal => deal.stage))];
      return res.status(409).json({ error: 'Não é possível arquivar uma etapa que ainda contém negócios. Mova os negócios antes de arquivá-la.', occupiedStages: ids });
    }
    const before = pipelineStages.list();
    if (JSON.stringify(before.map(({id,label,outcome})=>({id,label,outcome}))) === JSON.stringify(checked.value.map(({id,label,outcome})=>({id,label,outcome})))) {
      return res.json({ ok: true, unchanged: true, stages: before });
    }
    const step = beginAudit(audit, res, user, { action: 'pipeline_stages.update', target: { type: 'settings', id: 'pipeline-stages' } });
    if (!step) return;
    try { pipelineStages.save(checked.value); }
    catch {
      console.error('[CRM][pipeline] Falha ao gravar data/pipeline-stages.json; nada foi alterado.');
      step.error('save_failed');
      return res.status(500).json({ error: 'Não foi possível salvar as etapas. Nada foi alterado.' });
    }
    step.ok({ stageIdsBefore: before.map(stage => stage.id), stageIdsAfter: checked.value.map(stage => stage.id) });
    return res.json({ ok: true, unchanged: false, stages: pipelineStages.list() });
  });

  return router;
}
