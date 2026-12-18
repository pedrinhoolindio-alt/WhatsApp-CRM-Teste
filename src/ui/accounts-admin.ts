// F1.8 (ADR-002, PR 6a): regras da tela de contas do administrador geral, sem React, para
// poder testar. Quem decide de fato é o servidor (/api/admin/users); a tela só monta pedidos
// e mostra o estado.

export type AdminAccount = {
  id: string;
  email: string;
  name: string;
  /** Empresa da conta (multiempresa). */
  companyId?: string;
  /** Administrador da empresa: gere a equipe e as configurações só da própria empresa. */
  companyAdmin?: boolean;
  permissions: string[];
  active: boolean;
  mustChangePassword: boolean;
  tempPasswordExpiresAt: string | null;
  credentialVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type PermissionMeta = { code: string; label: string; requires: string | null };

export type AccountsCatalog = {
  users: AdminAccount[];
  limit: number;
  temporaryPasswordHours: number;
  permissions: PermissionMeta[];
  templates: Record<string, string[]>;
  /** Empresas cadastradas (multiempresa). Com uma só, a tela nem mostra a escolha. */
  companies?: { id: string; name: string; active: boolean }[];
  /** general = administrador geral; company = administrador da empresa (só a equipe dele). */
  manager?: 'general' | 'company';
  /** Conta de quem está vendo (administrador da empresa), para não oferecer ações nela. */
  selfId?: string | null;
};

/**
 * O administrador da empresa não mexe na própria conta nem na de outro administrador da empresa:
 * isso é com o administrador geral (o servidor também recusa).
 */
export function canManageAccount(account: Pick<AdminAccount, 'id' | 'companyAdmin'>, catalog: Pick<AccountsCatalog, 'manager' | 'selfId'>): boolean {
  if (catalog.manager !== 'company') return true;
  return !account.companyAdmin && account.id !== catalog.selfId;
}

/** Nome da empresa da conta, para a lista (vazio se o CRM tem uma empresa só). */
export function accountCompanyName(account: Pick<AdminAccount, 'companyId'>, companies: readonly { id: string; name: string }[] = []): string {
  if (companies.length < 2) return '';
  return companies.find(company => company.id === (account.companyId ?? 'empresa-1'))?.name ?? 'Empresa removida';
}

/**
 * Marca ou desmarca uma caixa respeitando as dependências do contrato: marcar uma caixa marca a
 * que ela exige; desmarcar uma caixa desmarca as que dependem dela. Ordem = a do catálogo.
 */
export function togglePermission(current: readonly string[], code: string, catalog: readonly PermissionMeta[]): string[] {
  const selected = new Set(current);
  if (selected.has(code)) {
    selected.delete(code);
    for (const meta of catalog) if (meta.requires === code) selected.delete(meta.code);
  } else {
    selected.add(code);
    const required = catalog.find(meta => meta.code === code)?.requires;
    if (required) selected.add(required);
  }
  return catalog.map(meta => meta.code).filter(item => selected.has(item));
}

/** Modelo que corresponde exatamente às caixas marcadas, ou "personalizado". */
export function templateOf(permissions: readonly string[], templates: Record<string, readonly string[]>): string {
  const key = [...permissions].sort().join(',');
  for (const [name, list] of Object.entries(templates)) if ([...list].sort().join(',') === key) return name;
  return 'personalizado';
}

export type AccountState = 'inativa' | 'senha_temporaria' | 'senha_temporaria_vencida' | 'ativa';

export function accountState(account: AdminAccount, now: number = Date.now()): AccountState {
  if (!account.active) return 'inativa';
  if (account.mustChangePassword) {
    const expires = account.tempPasswordExpiresAt ? Date.parse(account.tempPasswordExpiresAt) : NaN;
    return Number.isFinite(expires) && expires <= now ? 'senha_temporaria_vencida' : 'senha_temporaria';
  }
  return 'ativa';
}

export const ACCOUNT_STATE_LABELS: Readonly<Record<AccountState, string>> = Object.freeze({
  inativa: 'Desativada',
  senha_temporaria: 'Aguardando primeiro acesso',
  senha_temporaria_vencida: 'Senha temporária vencida',
  ativa: 'Ativa'
});

export type AccountAction = 'create' | 'rename' | 'permissions' | 'deactivate' | 'reactivate' | 'reset_password' | 'revoke_sessions' | 'unlock' | 'company_admin';

/**
 * Ações que o servidor só aceita com a senha (e o código, se houver) do administrador. Desativar,
 * encerrar sessões e renomear não pedem: cortar acesso precisa ser rápido.
 */
export const ACTIONS_NEEDING_CONFIRMATION: ReadonlySet<AccountAction> = new Set(['create', 'permissions', 'reactivate', 'reset_password', 'unlock', 'company_admin']);

export type Confirmation = { password: string; code: string };

export type AccountRequest = { method: 'POST' | 'PUT'; url: string; body: Record<string, unknown> };

/** Monta o pedido de cada ação. A confirmação só vai nas ações que a exigem. */
export function accountRequest(action: AccountAction, input: { id?: string; email?: string; name?: string; permissions?: string[]; companyId?: string; companyAdmin?: boolean }, confirm?: Confirmation): AccountRequest {
  const id = encodeURIComponent(input.id ?? '');
  const base = `/api/admin/users/${id}`;
  let request: AccountRequest;
  switch (action) {
    case 'create': request = { method: 'POST', url: '/api/admin/users', body: { email: input.email ?? '', name: input.name ?? '', permissions: input.permissions ?? [], ...(input.companyId ? { companyId: input.companyId } : {}), ...(input.companyAdmin ? { companyAdmin: true } : {}) } }; break;
    case 'rename': request = { method: 'PUT', url: `${base}/name`, body: { name: input.name ?? '' } }; break;
    case 'permissions': request = { method: 'PUT', url: `${base}/permissions`, body: { permissions: input.permissions ?? [] } }; break;
    case 'deactivate': request = { method: 'POST', url: `${base}/deactivate`, body: {} }; break;
    case 'reactivate': request = { method: 'POST', url: `${base}/reactivate`, body: {} }; break;
    case 'reset_password': request = { method: 'POST', url: `${base}/reset-password`, body: {} }; break;
    case 'revoke_sessions': request = { method: 'POST', url: `${base}/revoke-sessions`, body: {} }; break;
    case 'unlock': request = { method: 'POST', url: `${base}/unlock`, body: {} }; break;
    case 'company_admin': request = { method: 'PUT', url: `${base}/company-admin`, body: { companyAdmin: input.companyAdmin === true } }; break;
  }
  if (ACTIONS_NEEDING_CONFIRMATION.has(action) && confirm) {
    request.body.confirmPassword = confirm.password;
    if (confirm.code.trim()) request.body.confirmCode = confirm.code.trim();
  }
  return request;
}

/** Mensagem de sucesso mostrada depois de cada ação. */
export function successMessage(action: AccountAction, name: string): string {
  switch (action) {
    case 'create': return `Conta de ${name} criada. Entregue a senha temporária por um canal seguro.`;
    case 'rename': return `Nome atualizado para ${name}.`;
    case 'permissions': return `Permissões de ${name} salvas. As sessões abertas dessa conta foram encerradas.`;
    case 'deactivate': return `Conta de ${name} desativada. O acesso foi cortado na hora.`;
    case 'reactivate': return `Conta de ${name} reativada.`;
    case 'reset_password': return `Nova senha temporária gerada para ${name}. As sessões abertas foram encerradas.`;
    case 'revoke_sessions': return `Sessões de ${name} encerradas.`;
    case 'unlock': return `Espera por tentativas erradas de ${name} zerada.`;
    case 'company_admin': return `Acesso de administrador da empresa de ${name} alterado. As sessões abertas dessa conta foram encerradas.`;
  }
}
