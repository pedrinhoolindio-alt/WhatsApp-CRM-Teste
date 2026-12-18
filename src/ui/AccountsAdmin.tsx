// F1.8 (ADR-002, PR 6a): tela de contas do administrador geral, em Configurações.
// Cadastrar atendente, marcar caixas, redefinir senha, desativar/reativar, encerrar sessões e
// zerar a espera de tentativas, sem terminal. Tudo passa por /api/admin/users (auditado).
import { useEffect, useRef, useState } from 'react';
import {
  ACCOUNT_STATE_LABELS, ACTIONS_NEEDING_CONFIRMATION, accountCompanyName, canManageAccount, accountRequest, accountState, successMessage, templateOf, togglePermission,
  type AccountAction, type AccountsCatalog, type AdminAccount
} from './accounts-admin';

type Pending = { action: AccountAction; account?: AdminAccount; name?: string; email?: string; permissions?: string[]; companyId?: string; companyAdmin?: boolean };


async function request(method: string, url: string, body?: unknown) {
  const response = await fetch(url, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data: any = {};
  try { data = await response.json(); } catch { data = {}; }
  if (response.status === 401 && !(body && typeof body === 'object' && 'confirmPassword' in (body as object))) window.dispatchEvent(new Event('crm:session-expired'));
  return { ok: response.ok, status: response.status, data };
}

function PermissionBoxes({ catalog, value, onChange, disabled }: { catalog: AccountsCatalog; value: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  const current = templateOf(value, catalog.templates);
  return <fieldset className="cfg-fieldset">
    <legend>O que pode fazer</legend>
    <div className="cfg-row">
      <span>Começar por um modelo:</span>
      {Object.entries(catalog.templates).map(([name, list]) => <button key={name} type="button" className="cfg-secondary" disabled={disabled} onClick={() => onChange([...list])}>{name === 'atendente' ? 'Atendente' : name === 'supervisor' ? 'Supervisor' : name}</button>)}
      <small>Marcado agora: {current === 'personalizado' ? 'personalizado' : 'modelo ' + current}</small>
    </div>
    <div className="cfg-checks">
      {catalog.permissions.map(meta => <label key={meta.code} className="cfg-check">
        <input type="checkbox" disabled={disabled} checked={value.includes(meta.code)} onChange={() => onChange(togglePermission(value, meta.code, catalog.permissions))} />
        <span>{meta.label}{meta.requires ? <small> (inclui “{catalog.permissions.find(p => p.code === meta.requires)?.label}”)</small> : null}</span>
      </label>)}
    </div>
  </fieldset>;
}

export function AccountsAdmin() {
  const [catalog, setCatalog] = useState<AccountsCatalog | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [codeRequired, setCodeRequired] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPermissions, setNewPermissions] = useState<string[]>([]);
  const [newCompany, setNewCompany] = useState('');
  const [newCompanyAdmin, setNewCompanyAdmin] = useState(false);
  const [companyFilter, setCompanyFilter] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string; permissions: string[] } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [temporary, setTemporary] = useState<{ name: string; email: string; password: string; hours: number } | null>(null);
  const [armedDeactivate, setArmedDeactivate] = useState('');
  const confirmPanel = useRef<HTMLFormElement>(null);
  const confirmInput = useRef<HTMLInputElement>(null);

  // O painel de confirmação fica no topo da tela de contas; quem clicou em "Cadastrar" lá embaixo
  // não o via e achava que nada tinha acontecido. Ao abrir, rola até ele e foca a senha.
  useEffect(() => {
    if (!pending) return;
    confirmPanel.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    confirmInput.current?.focus({ preventScroll: true });
  }, [pending]);

  async function load() {
    const result = await request('GET', '/api/admin/users');
    if (!result.ok) { setLoadError(result.data.error || 'Não foi possível carregar as contas.'); return; }
    setLoadError('');
    setCatalog(result.data as AccountsCatalog);
    setNewPermissions(current => current.length ? current : [...((result.data as AccountsCatalog).templates.atendente ?? [])]);
  }

  useEffect(() => {
    load();
    fetch('/api/auth/options', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(options => setCodeRequired(Boolean(options?.totp))).catch(() => setCodeRequired(false));
  }, []);

  function start(next: Pending) {
    setMessage(''); setError('');
    if (ACTIONS_NEEDING_CONFIRMATION.has(next.action)) { setPending(next); return; }
    run(next);
  }

  async function run(next: Pending, confirm?: { password: string; code: string }) {
    setBusy(true); setError('');
    try {
      const req = accountRequest(next.action, { id: next.account?.id, email: next.email, name: next.name, permissions: next.permissions, companyId: next.companyId, companyAdmin: next.companyAdmin }, confirm);
      const result = await request(req.method, req.url, req.body);
      if (!result.ok) {
        // Senha de confirmação errada: o painel continua aberto para tentar de novo.
        setError(result.data.error || 'Não foi possível concluir. Tente de novo.');
        return;
      }
      const name = result.data.user?.name ?? next.account?.name ?? next.name ?? '';
      setMessage(successMessage(next.action, name));
      if (typeof result.data.temporaryPassword === 'string') {
        setTemporary({ name, email: result.data.user?.email ?? '', password: result.data.temporaryPassword, hours: catalog?.temporaryPasswordHours ?? 24 });
      }
      if (next.action === 'create') { setNewCompanyAdmin(false); setNewName(''); setNewEmail(''); setNewPermissions([...(catalog?.templates.atendente ?? [])]); }
      if (next.action === 'permissions' || next.action === 'rename') setEditing(null);
      setPending(null); setConfirmPassword(''); setConfirmCode(''); setArmedDeactivate('');
      await load();
    } catch {
      setError('Sem conexão com o servidor. Tente de novo.');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <p role="alert">{loadError}</p>;
  if (!catalog) return <p>Carregando contas...</p>;

  const now = Date.now();
  const general = catalog.manager !== 'company';
  // Administrador da empresa confirma só com a própria senha (o código é do administrador geral).
  const askCode = general && codeRequired;
  const companies = catalog.companies ?? [];
  const manyCompanies = companies.length > 1;
  const activeCompanies = companies.filter(company => company.active);
  const chosenCompany = newCompany || activeCompanies[0]?.id || '';
  const shown = companyFilter ? catalog.users.filter(account => (account.companyId ?? 'empresa-1') === companyFilter) : catalog.users;
  const inChosen = catalog.users.filter(account => (account.companyId ?? 'empresa-1') === chosenCompany).length;
  return <div data-testid="accounts-admin" className="cfg-stack">
    {message && <p role="status" className="cfg-status ok">{message}</p>}
    {error && <p role="alert" className="cfg-status err">{error}</p>}

    {temporary && <section className="cfg-card cfg-attention" data-testid="temporary-password">
      <div className="cfg-card-head"><h3>Senha temporária de {temporary.name}</h3>
        <p>Login: {temporary.email}. Esta senha aparece só agora, vale {temporary.hours} h e precisa ser trocada no primeiro acesso.</p></div>
      <div className="cfg-row">
        <code className="cfg-password">{temporary.password}</code>
        <button type="button" onClick={() => navigator.clipboard?.writeText(temporary.password).then(() => setMessage('Senha copiada.')).catch(() => setError('Não foi possível copiar; selecione e copie manualmente.'))}>Copiar</button>
        <button type="button" className="cfg-secondary" onClick={() => setTemporary(null)}>Já entreguei, ocultar</button>
      </div>
    </section>}

    {pending && <form ref={confirmPanel} className="cfg-card cfg-attention" data-testid="confirm-panel" onSubmit={event => { event.preventDefault(); run(pending, { password: confirmPassword, code: confirmCode }); }}>
      <div className="cfg-card-head"><h3>Confirme que é você</h3>
        <p>Para {pending.action === 'create' ? 'criar a conta' : pending.action === 'permissions' ? 'mudar as permissões' : pending.action === 'reactivate' ? 'reativar a conta' : pending.action === 'reset_password' ? 'gerar nova senha' : pending.action === 'company_admin' ? 'mudar o acesso de administrador da empresa' : 'zerar a espera'}{pending.account ? ` de ${pending.account.name}` : pending.name ? ` de ${pending.name}` : ''}, digite a sua senha de administrador{askCode ? ' e o código do autenticador' : ''}.</p></div>
      <div className="cfg-row">
        <label className="cfg-field"><span>Sua senha</span><input ref={confirmInput} type="password" autoComplete="current-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required /></label>
        {askCode && <label className="cfg-field"><span>Código</span><input inputMode="numeric" autoComplete="one-time-code" value={confirmCode} onChange={e => setConfirmCode(e.target.value)} required /></label>}
      </div>
      <div className="cfg-actions">
        <button type="submit" disabled={busy}>Confirmar</button>
        <button type="button" className="cfg-secondary" disabled={busy} onClick={() => { setPending(null); setConfirmPassword(''); setConfirmCode(''); setError(''); }}>Cancelar</button>
      </div>
    </form>}

    <section className="cfg-card" aria-labelledby="cfg-accounts-title">
      <div className="cfg-card-head"><h3 id="cfg-accounts-title">{manyCompanies ? `Atendentes cadastrados (${catalog.users.length}; até ${catalog.limit} por empresa)` : `Atendentes cadastrados (${catalog.users.length} de ${catalog.limit})`}</h3></div>
      {manyCompanies && <label className="cfg-field cfg-filter"><span>Mostrar atendentes da empresa</span>
        <select value={companyFilter} onChange={e => setCompanyFilter(e.target.value)} data-testid="accounts-company-filter">
          <option value="">Todas as empresas</option>
          {companies.map(company => <option key={company.id} value={company.id}>{company.name}{company.active ? '' : ' (suspensa)'}</option>)}
        </select></label>}
      {shown.length === 0 && <p>Nenhum atendente cadastrado ainda.</p>}
      {shown.map(account => {
        const state = accountState(account, now);
        const isEditing = editing?.id === account.id;
        return <div key={account.id} className={'cfg-account' + (account.active ? '' : ' inactive')} data-testid="account-row">
          <div className="cfg-account-head">
            <span><b>{account.name}</b> <small>{account.email}</small>{account.companyAdmin && <small className="cfg-admin-tag">Administrador da empresa</small>}{manyCompanies && <small className="cfg-company-tag"> · Empresa: {accountCompanyName(account, companies)}</small>}</span>
            <strong className="cfg-badge">{ACCOUNT_STATE_LABELS[state]}</strong>
          </div>
          <small><b>Pode:</b> {account.permissions.length ? account.permissions.map(code => catalog.permissions.find(p => p.code === code)?.label ?? code).join(' · ') : 'nenhuma caixa marcada'}</small>
          {!canManageAccount(account, catalog) ? <small>{account.id === catalog.selfId ? 'Esta é a sua conta.' : 'Só o administrador geral altera a conta de um administrador da empresa.'}</small> : isEditing ? <div className="cfg-stack">
            <div className="cfg-row"><label className="cfg-field"><span>Nome</span><input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} maxLength={100} /></label>
              <button type="button" className="cfg-secondary" disabled={busy || !editing.name.trim() || editing.name.trim() === account.name} onClick={() => start({ action: 'rename', account, name: editing.name.trim() })}>Salvar nome</button></div>
            <PermissionBoxes catalog={catalog} value={editing.permissions} onChange={permissions => setEditing({ ...editing, permissions })} disabled={busy} />
            <div className="cfg-actions">
              <button type="button" disabled={busy} onClick={() => start({ action: 'permissions', account, permissions: editing.permissions })}>Salvar permissões</button>
              <button type="button" className="cfg-secondary" disabled={busy} onClick={() => setEditing(null)}>Fechar</button>
            </div>
          </div> : <div className="cfg-row">
            <button type="button" className="cfg-secondary" disabled={busy} onClick={() => setEditing({ id: account.id, name: account.name, permissions: [...account.permissions] })}>Editar nome e permissões</button>
            {account.active && <button type="button" className="cfg-secondary" disabled={busy} onClick={() => start({ action: 'reset_password', account })}>Gerar nova senha</button>}
            {account.active && <button type="button" className="cfg-secondary" disabled={busy} onClick={() => start({ action: 'revoke_sessions', account })}>Encerrar sessões</button>}
            {account.active && <button type="button" className="cfg-secondary" disabled={busy} onClick={() => start({ action: 'unlock', account })}>Zerar espera de tentativas</button>}
            {general && account.active && <button type="button" className="cfg-secondary" disabled={busy} onClick={() => start({ action: 'company_admin', account, companyAdmin: !account.companyAdmin })}>{account.companyAdmin ? 'Tirar administrador da empresa' : 'Tornar administrador da empresa'}</button>}
            {account.active
              ? (armedDeactivate === account.id
                ? <><button type="button" className="cfg-danger" disabled={busy} onClick={() => start({ action: 'deactivate', account })}>Confirmar desativação</button><button type="button" className="cfg-secondary" onClick={() => setArmedDeactivate('')}>Cancelar</button></>
                : <button type="button" className="cfg-danger" disabled={busy} onClick={() => setArmedDeactivate(account.id)}>Desativar</button>)
              : <button type="button" disabled={busy} onClick={() => start({ action: 'reactivate', account })}>Reativar</button>}
          </div>}
        </div>;
      })}
    </section>

    <form className="cfg-card" aria-labelledby="cfg-new-account-title" onSubmit={event => { event.preventDefault(); start({ action: 'create', name: newName.trim(), email: newEmail.trim(), permissions: newPermissions, companyId: manyCompanies && general ? chosenCompany : undefined, companyAdmin: general && newCompanyAdmin }); }}>
      <div className="cfg-card-head"><h3 id="cfg-new-account-title">Cadastrar novo atendente</h3>
        <p>O CRM gera uma senha temporária para você entregar ao atendente.</p></div>
      <div className="cfg-row cfg-grow">
        <label className="cfg-field"><span>Nome</span><input value={newName} onChange={e => setNewName(e.target.value)} required maxLength={100} /></label>
        <label className="cfg-field"><span>E-mail (login)</span><input type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} required maxLength={254} /></label>
        {manyCompanies && <label className="cfg-field"><span>Empresa</span>
          <select value={chosenCompany} onChange={e => setNewCompany(e.target.value)} required data-testid="new-account-company">
            {activeCompanies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
          </select></label>}
      </div>
      {general && <label className="cfg-check">
        <input type="checkbox" checked={newCompanyAdmin} onChange={e => setNewCompanyAdmin(e.target.checked)} disabled={busy} data-testid="new-account-company-admin"/>
        <span>Administrador da empresa <small>(cadastra os atendentes e configura a empresa dele, sem ver as outras)</small></span>
      </label>}
      <PermissionBoxes catalog={catalog} value={newPermissions} onChange={setNewPermissions} disabled={busy} />
      <div className="cfg-actions"><button type="submit" disabled={busy || (manyCompanies ? inChosen : catalog.users.length) >= catalog.limit}>Cadastrar e gerar senha temporária</button></div>
    </form>
  </div>;
}
