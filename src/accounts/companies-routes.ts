// Multiempresa (etapa 2): cadastro de empresas pelo administrador geral, em /api/admin/companies.
//
// - Só o administrador geral (sessão do proprietário); qualquer outra sessão recebe 403 e a
//   recusa vai para a auditoria, como na gestão de contas.
// - Cadastrar, renomear e suspender não pedem confirmação (suspender precisa ser rápido para
//   cortar um acesso). Reativar pede a senha e o código do administrador, como reativar conta.
// - Suspender encerra na hora as sessões de todas as contas da empresa; o login delas passa a
//   ser recusado até a empresa voltar. Os dados ficam guardados.
// - Cada alteração grava a intenção na auditoria ANTES de executar; sem auditoria, nada muda.
import express from 'express';
import { currentUser, type ReauthResult } from '../auth.js';
import { CompanyError, MAX_COMPANIES, type Company, type CompaniesStore } from './companies-store.js';
import { MAX_USERS, type UsersStore } from './users-store.js';
import { AuditUnavailableError, type AuditAction, type AuditActor, type AuditLog } from '../ops/audit-log.js';

export type CompanyRoutesDeps = {
  companies: CompaniesStore;
  users: UsersStore;
  audit: AuditLog;
  reauth: (req: express.Request) => ReauthResult;
  /** Quantos números de WhatsApp a empresa tem (para a lista). */
  linesOf: (companyId: string) => number;
  /** Encerra as sessões de uma conta (src/auth.ts). */
  revokeSessions: (userId: string) => number;
};

const STATUS: Record<CompanyError['code'], number> = { invalid: 400, duplicate: 409, limit: 409, not_found: 404, protected: 409 };

export function companyRoutes({ companies, users, audit, reauth, linesOf, revokeSessions }: CompanyRoutesDeps) {
  const router = express.Router();

  function actorOf(req: express.Request): AuditActor {
    const user = currentUser(req);
    return { id: user?.id ?? 'anon', kind: user?.role === 'admin' ? 'admin' : 'user' };
  }

  router.use('/api/admin/companies', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (currentUser(req)?.role === 'admin') return next();
    audit.denied({ actor: actorOf(req), action: 'accounts.access', target: { type: 'company', id: '*' } });
    return res.status(403).json({ error: 'Somente o administrador geral gere as empresas.' });
  });

  function fail(res: express.Response, error: unknown) {
    if (error instanceof AuditUnavailableError) return res.status(503).json({ error: error.message });
    if (error instanceof CompanyError) return res.status(STATUS[error.code]).json({ error: error.message });
    console.error('[CRM][empresas] Falha ao alterar empresa.');
    return res.status(500).json({ error: 'Não foi possível salvar a empresa. Tente de novo.' });
  }

  function summary(company: Company) {
    let userCount = 0;
    try { userCount = users.count(company.id); } catch { userCount = 0; }
    return { ...company, users: userCount, lines: linesOf(company.id) };
  }

  function audited(req: express.Request, res: express.Response, action: AuditAction, targetId: string, status: number,
    work: () => { company: Company; details?: Record<string, unknown> }) {
    const actor = actorOf(req);
    let requestId: string;
    try {
      requestId = audit.intent({ actor, action, target: { type: 'company', id: targetId } });
    } catch (error) {
      return fail(res, error);
    }
    try {
      const { company, details } = work();
      audit.outcome(requestId, { actor, action, target: { type: 'company', id: company.id }, result: 'ok', details });
      return res.status(status).json({ company: summary(company) });
    } catch (error) {
      const code = error instanceof CompanyError ? error.code : 'error';
      audit.outcome(requestId, { actor, action, target: { type: 'company', id: targetId }, result: 'error', details: { code } });
      return fail(res, error);
    }
  }

  router.get('/api/admin/companies', (_req, res) => {
    return res.json({ companies: companies.list().map(summary), limit: MAX_COMPANIES, usersPerCompany: MAX_USERS });
  });

  router.post('/api/admin/companies', (req, res) => {
    return audited(req, res, 'companies.create', 'nova', 201, () => ({ company: companies.add(req.body?.name) }));
  });

  router.put('/api/admin/companies/:id/name', (req, res) => {
    return audited(req, res, 'companies.rename', req.params.id, 200, () => ({ company: companies.rename(req.params.id, req.body?.name) }));
  });

  router.post('/api/admin/companies/:id/deactivate', (req, res) => {
    return audited(req, res, 'companies.deactivate', req.params.id, 200, () => {
      const company = companies.setActive(req.params.id, false);
      for (const user of users.list(company.id)) revokeSessions(user.id);
      return { company, details: { active: false } };
    });
  });

  router.post('/api/admin/companies/:id/reactivate', (req, res) => {
    const result = reauth(req);
    if (!result.ok) {
      audit.denied({ actor: actorOf(req), action: 'accounts.reauth', target: { type: 'company', id: req.params.id }, details: { code: 'companies.reactivate' } });
      if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
      return res.status(result.status).json({ error: result.error });
    }
    return audited(req, res, 'companies.reactivate', req.params.id, 200, () => ({ company: companies.setActive(req.params.id, true), details: { active: true } }));
  });

  return router;
}
