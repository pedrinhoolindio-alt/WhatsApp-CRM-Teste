// F1.8 (ADR-002, PR 2b): gestão das contas pelo administrador geral, em /api/admin/users.
//
// - Só o administrador geral (sessão do proprietário) usa estas rotas; qualquer outra sessão
//   recebe 403 e a recusa vai para a auditoria.
// - Criar, mudar permissões, reativar e redefinir senha exigem que o proprietário confirme de
//   novo a senha e o código do autenticador (confirmPassword/confirmCode no corpo). Renomear e
//   desativar não pedem confirmação: desativar precisa ser rápido para cortar um acesso.
// - Cada alteração grava a intenção na auditoria ANTES de executar; sem auditoria, nada muda (503).
// - A senha temporária volta só na resposta da criação/redefinição (Cache-Control: no-store) e
//   nunca entra em log nem na auditoria.
// - PR 3: desativar, redefinir a senha e mudar permissões encerram na hora as sessões da conta
//   (além da credentialVersion, que já as invalida). O administrador também pode encerrar as
//   sessões de uma conta e zerar a espera do limite de tentativas dela.
// - PR 6a: a tela de Configurações (src/ui/AccountsAdmin.tsx) usa estas rotas; a lista de
//   destinos de transferência é GET /api/users (só id e nome).
import express from 'express';
import { currentUser, type ReauthResult } from '../auth.js';
import { InvalidPermissionsError, PERMISSIONS, PERMISSION_LABELS, PERMISSION_REQUIRES, PERMISSION_TEMPLATES } from '../domain/access-contract.js';
import { AccountError, MAX_USERS, TEMP_PASSWORD_TTL_MS, type UsersStore } from './users-store.js';
import type { CompaniesStore } from './companies-store.js';
import { AuditUnavailableError, type AuditAction, type AuditActor, type AuditLog } from '../ops/audit-log.js';

export type AccountRoutesDeps = {
  users: UsersStore;
  audit: AuditLog;
  reauth: (req: express.Request) => ReauthResult;
  /** Sessões de login (src/auth.ts): encerrar as de uma conta e zerar o limite de tentativas. */
  sessions: { revoke: (userId: string) => number; unlock: (email: string) => boolean };
  /** Multiempresa: a conta nova precisa ser de uma empresa cadastrada e ativa. */
  companies?: CompaniesStore;
};

const ACCOUNT_ERROR_STATUS: Record<AccountError['code'], number> = {
  invalid: 400,
  duplicate: 409,
  owner_email: 409,
  limit: 409,
  not_found: 404,
  busy: 503
};

export function accountRoutes({ users, audit, reauth, sessions, companies }: AccountRoutesDeps) {
  const router = express.Router();

  function actorOf(req: express.Request): AuditActor {
    const user = currentUser(req);
    return { id: user.id, kind: user.role === 'admin' ? 'admin' : 'user' };
  }

  // Só o administrador geral. Recusa registrada.
  router.use('/api/admin/users', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const user = currentUser(req);
    if (user?.role === 'admin') return next();
    audit.denied({ actor: actorOf(req), action: 'accounts.access', target: { type: 'account', id: '*' } });
    return res.status(403).json({ error: 'Somente o administrador geral gere contas.' });
  });

  function fail(res: express.Response, error: unknown) {
    if (error instanceof AuditUnavailableError) return res.status(503).json({ error: error.message });
    if (error instanceof AccountError) return res.status(ACCOUNT_ERROR_STATUS[error.code]).json({ error: error.message });
    if (error instanceof InvalidPermissionsError) return res.status(400).json({ error: error.message });
    if (error instanceof Error && error.name === 'LocalStoreReadError') {
      console.error('[CRM][contas] Arquivo de contas inválido.');
      return res.status(503).json({ error: 'O cadastro de contas está indisponível. Verifique o arquivo de contas no servidor.' });
    }
    console.error('[CRM][contas] Falha ao alterar conta.');
    return res.status(500).json({ error: 'Não foi possível salvar a conta. Tente de novo.' });
  }

  /** Confirma senha + código do proprietário; recusa vai para a auditoria. */
  function confirmed(req: express.Request, res: express.Response, action: AuditAction, targetId: string): boolean {
    const result = reauth(req);
    if (result.ok) return true;
    audit.denied({ actor: actorOf(req), action: 'accounts.reauth', target: { type: 'account', id: targetId }, details: { code: action } });
    if (result.retryAfter) res.setHeader('Retry-After', String(result.retryAfter));
    res.status(result.status).json({ error: result.error });
    return false;
  }

  /**
   * Executa uma alteração com intenção e resultado na auditoria. `work` devolve o corpo da
   * resposta e os detalhes do resultado (nunca a senha).
   */
  function audited(req: express.Request, res: express.Response, action: AuditAction, targetId: string, status: number,
    work: () => { body: unknown; details?: Record<string, unknown>; targetId?: string }) {
    const actor = actorOf(req);
    let requestId: string;
    try {
      requestId = audit.intent({ actor, action, target: { type: 'account', id: targetId } });
    } catch (error) {
      return fail(res, error);
    }
    try {
      const { body, details, targetId: finalId } = work();
      audit.outcome(requestId, { actor, action, target: { type: 'account', id: finalId ?? targetId }, result: 'ok', details });
      return res.status(status).json(body);
    } catch (error) {
      const code = error instanceof AccountError ? error.code : error instanceof InvalidPermissionsError ? 'invalid_permissions' : 'error';
      audit.outcome(requestId, { actor, action, target: { type: 'account', id: targetId }, result: 'error', details: { code } });
      return fail(res, error);
    }
  }

  router.get('/api/admin/users', (_req, res) => {
    try {
      return res.json({
        users: users.list(),
        limit: MAX_USERS,
        temporaryPasswordHours: TEMP_PASSWORD_TTL_MS / 3_600_000,
        permissions: PERMISSIONS.map(code => ({ code, label: PERMISSION_LABELS[code], requires: PERMISSION_REQUIRES[code] ?? null })),
        templates: { atendente: [...PERMISSION_TEMPLATES.atendente], supervisor: [...PERMISSION_TEMPLATES.supervisor] },
        companies: (companies?.list() ?? []).map(company => ({ id: company.id, name: company.name, active: company.active }))
      });
    } catch (error) {
      return fail(res, error);
    }
  });

  router.post('/api/admin/users', (req, res) => {
    if (!confirmed(req, res, 'accounts.create', 'nova')) return;
    return audited(req, res, 'accounts.create', 'nova', 201, () => {
      const companyId = req.body?.companyId || undefined;
      if (companies && companyId !== undefined && !companies.isActive(String(companyId))) {
        throw new AccountError('invalid', 'Escolha uma empresa cadastrada e ativa.');
      }
      const { user, temporaryPassword } = users.create({ email: req.body?.email, name: req.body?.name, permissions: req.body?.permissions, companyId });
      return { body: { user, temporaryPassword }, details: { permissionsAfter: user.permissions, companyId: user.companyId }, targetId: user.id };
    });
  });

  router.put('/api/admin/users/:id/name', (req, res) => {
    return audited(req, res, 'accounts.rename', req.params.id, 200, () => ({ body: { user: users.rename(req.params.id, req.body?.name) } }));
  });

  router.put('/api/admin/users/:id/permissions', (req, res) => {
    if (!confirmed(req, res, 'accounts.permissions', req.params.id)) return;
    return audited(req, res, 'accounts.permissions', req.params.id, 200, () => {
      const { user, before } = users.setPermissions(req.params.id, req.body?.permissions);
      sessions.revoke(user.id);
      return { body: { user }, details: { permissionsBefore: before, permissionsAfter: user.permissions, credentialVersion: user.credentialVersion } };
    });
  });

  router.post('/api/admin/users/:id/deactivate', (req, res) => {
    return audited(req, res, 'accounts.deactivate', req.params.id, 200, () => {
      const user = users.setActive(req.params.id, false);
      sessions.revoke(user.id);
      return { body: { user }, details: { active: false, credentialVersion: user.credentialVersion } };
    });
  });

  router.post('/api/admin/users/:id/reactivate', (req, res) => {
    if (!confirmed(req, res, 'accounts.reactivate', req.params.id)) return;
    return audited(req, res, 'accounts.reactivate', req.params.id, 200, () => {
      const user = users.setActive(req.params.id, true);
      return { body: { user }, details: { active: true, credentialVersion: user.credentialVersion } };
    });
  });

  router.post('/api/admin/users/:id/reset-password', (req, res) => {
    if (!confirmed(req, res, 'accounts.reset_password', req.params.id)) return;
    return audited(req, res, 'accounts.reset_password', req.params.id, 200, () => {
      const { user, temporaryPassword } = users.resetPassword(req.params.id);
      sessions.revoke(user.id);
      return { body: { user, temporaryPassword }, details: { credentialVersion: user.credentialVersion } };
    });
  });

  // Encerrar sessões corta acesso: sem confirmação, como desativar.
  router.post('/api/admin/users/:id/revoke-sessions', (req, res) => {
    return audited(req, res, 'accounts.revoke_sessions', req.params.id, 200, () => {
      const user = users.get(req.params.id);
      if (!user) throw new AccountError('not_found', 'Conta não encontrada.');
      return { body: { user, revoked: sessions.revoke(user.id) } };
    });
  });

  // Zerar a espera devolve tentativas de senha: pede confirmação, como reativar.
  router.post('/api/admin/users/:id/unlock', (req, res) => {
    if (!confirmed(req, res, 'accounts.unlock', req.params.id)) return;
    return audited(req, res, 'accounts.unlock', req.params.id, 200, () => {
      const user = users.get(req.params.id);
      if (!user) throw new AccountError('not_found', 'Conta não encontrada.');
      return { body: { user, unlocked: sessions.unlock(user.email) } };
    });
  });

  return router;
}
