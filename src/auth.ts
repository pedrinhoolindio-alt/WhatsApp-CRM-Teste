import type { Request, Response, NextFunction } from 'express';

/**
 * Autenticação local do CRM removida.
 * A proteção de acesso deve ser aplicada na camada de infraestrutura (Cloud Run/IAM).
 * Esta identidade fixa mantém compatibilidade com as rotinas legadas de atribuição,
 * sem criar usuários, senhas, cookies ou sessões locais.
 */
export type CrmRole = 'admin' | 'supervisor' | 'agent';
export type CrmUser = { id: string; name: string; email: string; role: CrmRole; active: boolean };
const operator: CrmUser = {
  id: 'local-operator',
  name: 'Operador',
  email: '',
  role: 'admin',
  active: true
};

export function authenticateRequest(_req: Request, _res: Response, next: NextFunction) {
  ( _req as Request & { crmUser: CrmUser }).crmUser = operator;
  next();
}
export function authenticateSocket(_cookieHeader?: string): CrmUser { return operator; }
export function currentUser(_req: Request): CrmUser { return operator; }
export function activeUserById(_id: string): CrmUser | null { return null; }
export function login(_req: Request, res: Response) {
  return res.status(410).json({ error: 'O login local foi desativado.' });
}
export function logout(_req: Request, res: Response) {
  return res.status(410).json({ error: 'O logout local foi desativado.' });
}
export function whoAmI(_req: Request, res: Response) { return res.json({ user: operator }); }
export function listUsers(_req: Request, res: Response) { return res.json({ users: [] }); }
export function createUser(_req: Request, res: Response) {
  return res.status(410).json({ error: 'O cadastro de usuários locais foi desativado.' });
}
