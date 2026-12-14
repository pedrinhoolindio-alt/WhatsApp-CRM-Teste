// Negócios (leads) do funil comercial do Senac: PR 2 do plano do novo layout (10/12/2026).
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
import { companyScopeOf, currentUser, type CrmUser } from '../../auth.js';
import { DEFAULT_COMPANY_ID } from '../../accounts/companies-store.js';
import { canCreateDeal, canEditDeal, canSetDealOwner, canViewDeal } from '../../domain/access-contract.js';
import {
  changedDealFields, dealCompany, DEAL_ORIGINS, DEAL_STAGES, isDealStage, isStoredDeal, validateDealPatch, validateNewDeal, validateSaleInput,
  type Deal, type DealStage
} from '../../domain/deals.js';
import type { AuditLog } from '../../ops/audit-log.js';
import { actorOf } from '../access.js';
import { auditDenied, beginAudit } from '../audited.js';
import { LocalStoreReadError, readJsonStore, writeJsonAtomically } from '../stores.js';

export const DEALS_FILE_VERSION = 1;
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
  return data.deals as Deal[];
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

export function dealRoutes({ store, audit, ownerExists, now = () => new Date() }: {
  store: DealsStore;
  audit?: AuditLog;
  /** Conta ativa ou o administrador geral (lido na hora). Com empresa: só conta dessa empresa. */
  ownerExists: (id: string, companyId?: string) => boolean;
  now?: () => Date;
}) {
  const router = express.Router();

  /** Negócio visível para o usuário, ou 404 (com auditoria se existe e está fora do alcance). */
  function visibleDeal(req: express.Request, res: express.Response, user: CrmUser, route: string): Deal | null {
    const id = String(req.params.id ?? '');
    const found = store.get(id);
    // Multiempresa: negócio de outra empresa não existe para quem está nesta.
    const deal = found && dealCompany(found) === companyScopeOf(user) ? found : undefined;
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
    const user = currentUser(req);
    const actor = actorOf(user);
    const scope = companyScopeOf(user);
    const deals = store.list().filter(deal => dealCompany(deal) === scope && canViewDeal(actor, deal));
    return res.json({ deals, stages: DEAL_STAGES, origins: DEAL_ORIGINS });
  });

  router.post('/api/deals', (req, res) => {
    const user = currentUser(req);
    const actor = actorOf(user);
    if (!canCreateDeal(actor)) return res.status(403).json({ error: 'Sua conta não cadastra negócios.' });
    const checked = validateNewDeal(req.body);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const stage: DealStage = req.body?.stage === undefined ? 'lead_recebido' : req.body.stage;
    if (!isDealStage(stage)) return res.status(400).json({ error: 'Etapa desconhecida.' });
    // Responsável: quem cria, salvo quem distribui (deals.manage), que escolhe outra conta ou ninguém.
    const requested = req.body?.ownerId === undefined ? user.id : req.body.ownerId;
    if (requested !== null && typeof requested !== 'string') return res.status(400).json({ error: 'Responsável inválido.' });
    if (!canSetDealOwner(actor, user.id, requested)) return res.status(403).json({ error: 'Sua conta não distribui negócios para outras pessoas.' });
    if (requested !== null && requested !== user.id && !ownerExists(requested, companyScopeOf(user))) return res.status(400).json({ error: 'Responsável não é uma conta ativa.' });
    if (store.size() >= MAX_DEALS) return res.status(507).json({ error: 'Limite de negócios do arquivo atingido. Fale com o administrador.' });
    const at = now().toISOString();
    const deal: Deal = {
      ...checked.value, id: newDealId(), stage, ownerId: requested, version: 1,
      createdAt: at, createdBy: user.id, updatedAt: at, stageHistory: [{ stage, at, by: user.id }],
      // Multiempresa: negócio da empresa de quem cria (empresa 1 fica sem o campo, como sempre).
      ...(companyScopeOf(user) !== DEFAULT_COMPANY_ID ? { companyId: companyScopeOf(user) } : {})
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
      if (to !== null && to !== deal.ownerId && !ownerExists(to, dealCompany(deal))) return res.status(400).json({ error: 'Responsável não é uma conta ativa.' });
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
    if (!isDealStage(stage)) return res.status(400).json({ error: 'Etapa desconhecida.' });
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

  // Venda: vincula produto e preço ao negócio do atendimento (entra no faturamento) e leva o
  // negócio à última etapa (Matrícula confirmada). Registrar de novo corrige a venda anterior.
  router.post('/api/deals/:id/sale', (req, res) => {
    const user = currentUser(req);
    const deal = visibleDeal(req, res, user, 'deals.sale');
    if (!deal) return;
    if (!canEditDeal(actorOf(user), deal)) return res.status(403).json({ error: 'Sua conta só vê este negócio; registrar a venda pede outra permissão.' });
    const checked = validateSaleInput(req.body);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const expected = versionOf(req.body?.expectedVersion);
    if (expected === null) return res.status(400).json({ error: 'Informe expectedVersion.' });
    if (expected !== deal.version) return res.status(409).json({ error: 'O negócio mudou desde que você abriu. Confira e tente de novo.', code: 'stale_version', deal });
    const at = now().toISOString();
    const stage: DealStage = DEAL_STAGES[DEAL_STAGES.length - 1].id;
    const next: Deal = {
      ...deal, stage, version: deal.version + 1, updatedAt: at,
      sale: { product: checked.value.product, priceCents: checked.value.priceCents, at, by: user.id },
      stageHistory: deal.stage === stage ? deal.stageHistory : [...deal.stageHistory, { stage, at, by: user.id }]
    };
    const step = beginAudit(audit, res, user, { action: 'deals.sale', target: { type: 'deal', id: deal.id } });
    if (!step) return;
    if (!save(res, next, step, { stageBefore: deal.stage, stageAfter: stage, corrected: Boolean(deal.sale) })) return;
    return res.json({ ok: true, deal: next });
  });

  return router;
}
