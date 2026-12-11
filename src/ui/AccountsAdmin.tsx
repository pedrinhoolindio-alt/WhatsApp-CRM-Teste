// F1.8 (ADR-002, PR 6a): tela de contas do administrador geral, em Configurações.
// Cadastrar atendente, marcar caixas, redefinir senha, desativar/reativar, encerrar sessões e
// zerar a espera de tentativas, sem terminal. Tudo passa por /api/admin/users (auditado).
import { useEffect, useState } from 'react';
import {
  ACCOUNT_STATE_LABELS, ACTIONS_NEEDING_CONFIRMATION, accountRequest, accountState, successMessage, templateOf, togglePermission,
  type AccountAction, type AccountsCatalog, type AdminAccount
} from './accounts-admin';

type Pending = { action: AccountAction; account?: AdminAccount; name?: string; email?: string; permissions?: string[] };

const box: React.CSSProperties = { border: '1px solid #64748b55', borderRadius: 10, padding: 14, marginTop: 12 };
const input: React.CSSProperties = { width: '100%', padding: 9, borderRadius: 8, border: '1px solid #64748b', background: 'transparent', color: 'inherit' };
const row: React.CSSProperties = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 };

async function request(method: string, url: string, body?: unknown) {
  const response = await fetch(url, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data: any = {};
  try { data = await response.json(); } catch { data = {}; }
  if (response.status === 401 && !(body && typeof body === 'object' && 'confirmPassword' in (body as object))) window.dispatchEvent(new Event('crm:session-expired'));
  return { ok: response.ok, status: response.status, data };
}

function PermissionBoxes({ catalog, value, onChange, disabled }: { catalog: AccountsCatalog; value: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  return <div>
    <div style={row}>
      <small>Modelo:</small>
      {Object.entries(catalog.templates).map(([name, list]) => <button key={name} type="button" disabled={disabled} onClick={() => onChange([...list])} className="tag-add">{name === 'atendente' ? 'Atendente' : name === 'supervisor' ? 'Supervisor' : name}</button>)}
      <small>({templateOf(value, catalog.templates) === 'personalizado' ? 'personalizado' : 'modelo ' + templateOf(value, catalog.templates)})</small>
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 6, marginTop: 8 }}>
      {catalog.permissions.map(meta => <label key={meta.code} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" disabled={disabled} checked={value.includes(meta.code)} onChange={() => onChange(togglePermission(value, meta.code, catalog.permissions))} />
        <span>{meta.label}{meta.requires ? <small> (inclui “{catalog.permissions.find(p => p.code === meta.requires)?.label}”)</small> : null}</span>
      </label>)}
    </div>
  </div>;
}

type Distribution = { mode: 'manual' | 'auto'; maxConcurrent: number };
const DEFAULT_DIST: Distribution = { mode: 'manual', maxConcurrent: 5 };

/** Como o lead chega para o atendente: automático (com limite) ou manual (puxa da fila). */
function DistributionFields({ value, onChange, disabled, name }: { value: Distribution; onChange: (next: Distribution) => void; disabled?: boolean; name: string }) {
  return <fieldset className="distribution-box" disabled={disabled}>
    <legend>Como os leads chegam</legend>
    <label><input type="radio" name={name} checked={value.mode === 'manual'} onChange={() => onChange({ ...value, mode: 'manual' })}/>
      <span><b>Manual</b>: o atendente pega os leads na Caixa de entrada quando quiser.</span></label>
    <label><input type="radio" name={name} checked={value.mode === 'auto'} onChange={() => onChange({ ...value, mode: 'auto' })}/>
      <span><b>Automático</b>: o lead novo vai sozinho para quem tiver menos atendimentos abertos (só para quem está conectado ao CRM).</span></label>
    {value.mode === 'auto' && <label><span>Máximo de atendimentos ao mesmo tempo:</span>
      <input type="number" min={1} max={50} step={1} value={value.maxConcurrent} aria-label="Máximo de atendimentos ao mesmo tempo"
        onChange={e => onChange({ ...value, maxConcurrent: Math.max(1, Math.min(50, Math.round(Number(e.target.value) || 1))) })}/></label>}
  </fieldset>;
}

function distributionText(value: Distribution) {
  return value.mode === 'auto' ? `Leads: automático, até ${value.maxConcurrent} ao mesmo tempo` : 'Leads: manual (pega da fila)';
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
  const [editing, setEditing] = useState<{ id: string; name: string; permissions: string[] } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [temporary, setTemporary] = useState<{ name: string; email: string; password: string; hours: number } | null>(null);
  const [armedDeactivate, setArmedDeactivate] = useState('');
  const [distribution, setDistribution] = useState<Record<string, Distribution>>({});
  const [newDistribution, setNewDistribution] = useState<Distribution>(DEFAULT_DIST);
  const [editDistribution, setEditDistribution] = useState<Distribution>(DEFAULT_DIST);

  async function loadDistribution() {
    const result = await request('GET', '/api/admin/distribution');
    if (result.ok && result.data?.users && typeof result.data.users === 'object') setDistribution(result.data.users);
  }
  const distOf = (id: string): Distribution => distribution[id] ?? DEFAULT_DIST;

  /** Salva o modo de distribuição de uma conta (auditado no servidor). */
  async function saveDistribution(id: string, name: string, value: Distribution, quiet = false) {
    const result = await request('PUT', `/api/admin/distribution/${encodeURIComponent(id)}`, value);
    if (!result.ok) { setError(result.data.error || 'Não foi possível salvar a distribuição de leads.'); return false; }
    if (!quiet) setMessage(`Distribuição de leads de ${name} salva.`);
    await loadDistribution();
    return true;
  }

  async function load() {
    const result = await request('GET', '/api/admin/users');
    if (!result.ok) { setLoadError(result.data.error || 'Não foi possível carregar as contas.'); return; }
    setLoadError('');
    setCatalog(result.data as AccountsCatalog);
    setNewPermissions(current => current.length ? current : [...((result.data as AccountsCatalog).templates.atendente ?? [])]);
  }

  useEffect(() => {
    load();
    loadDistribution();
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
      const req = accountRequest(next.action, { id: next.account?.id, email: next.email, name: next.name, permissions: next.permissions }, confirm);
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
      if (next.action === 'create') {
        const createdId = result.data.user?.id;
        if (createdId && newDistribution.mode === 'auto' && (next.permissions ?? []).includes('queue.claim')) await saveDistribution(createdId, name, newDistribution, true);
        setNewName(''); setNewEmail(''); setNewPermissions([...(catalog?.templates.atendente ?? [])]); setNewDistribution(DEFAULT_DIST);
      }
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
  return <div data-testid="accounts-admin">
    {message && <p role="status" style={{ color: '#16a34a' }}>{message}</p>}
    {error && <p role="alert" style={{ color: '#dc2626' }}>{error}</p>}

    {temporary && <div style={{ ...box, borderColor: '#f59e0b' }} data-testid="temporary-password">
      <b>Senha temporária de {temporary.name}</b>
      <p>Login: {temporary.email}. Esta senha aparece só agora, vale {temporary.hours} h e precisa ser trocada no primeiro acesso.</p>
      <div style={row}>
        <code style={{ fontSize: 16, padding: '6px 10px', border: '1px dashed #f59e0b', borderRadius: 6 }}>{temporary.password}</code>
        <button type="button" className="tag-add" onClick={() => navigator.clipboard?.writeText(temporary.password).then(() => setMessage('Senha copiada.')).catch(() => setError('Não foi possível copiar; selecione e copie manualmente.'))}>Copiar</button>
        <button type="button" className="tag-add" onClick={() => setTemporary(null)}>Já entreguei, ocultar</button>
      </div>
    </div>}

    {pending && <form style={{ ...box, borderColor: '#3b82f6' }} data-testid="confirm-panel" onSubmit={event => { event.preventDefault(); run(pending, { password: confirmPassword, code: confirmCode }); }}>
      <b>Confirme que é você</b>
      <p>Para {pending.action === 'create' ? 'criar a conta' : pending.action === 'permissions' ? 'mudar as permissões' : pending.action === 'reactivate' ? 'reativar a conta' : pending.action === 'reset_password' ? 'gerar nova senha' : 'zerar a espera'}{pending.account ? ` de ${pending.account.name}` : pending.name ? ` de ${pending.name}` : ''}, digite a sua senha de administrador{codeRequired ? ' e o código do autenticador' : ''}.</p>
      <div style={row}>
        <input style={{ ...input, maxWidth: 260 }} type="password" autoComplete="current-password" placeholder="Sua senha" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required />
        {codeRequired && <input style={{ ...input, maxWidth: 160 }} inputMode="numeric" autoComplete="one-time-code" placeholder="Código" value={confirmCode} onChange={e => setConfirmCode(e.target.value)} required />}
        <button type="submit" className="tag-add" disabled={busy}>Confirmar</button>
        <button type="button" className="tag-add" disabled={busy} onClick={() => { setPending(null); setConfirmPassword(''); setConfirmCode(''); setError(''); }}>Cancelar</button>
      </div>
    </form>}

    <form style={box} onSubmit={event => { event.preventDefault(); start({ action: 'create', name: newName.trim(), email: newEmail.trim(), permissions: newPermissions }); }}>
      <b>Cadastrar atendente</b> <small>({catalog.users.length} de {catalog.limit} contas)</small>
      <div style={{ ...row, flexWrap: 'nowrap' }}>
        <input style={input} placeholder="Nome" value={newName} onChange={e => setNewName(e.target.value)} required maxLength={100} />
        <input style={input} type="email" placeholder="E-mail (login)" value={newEmail} onChange={e => setNewEmail(e.target.value)} required maxLength={254} />
      </div>
      <PermissionBoxes catalog={catalog} value={newPermissions} onChange={setNewPermissions} disabled={busy} />
      {newPermissions.includes('queue.claim') && <DistributionFields name="new-distribution" value={newDistribution} onChange={setNewDistribution} disabled={busy} />}
      <div style={row}><button type="submit" className="tag-add" disabled={busy || catalog.users.length >= catalog.limit}>Cadastrar e gerar senha temporária</button></div>
    </form>

    <div style={{ marginTop: 16 }}>
      <b>Contas cadastradas</b>
      {catalog.users.length === 0 && <p>Nenhum atendente cadastrado ainda.</p>}
      {catalog.users.map(account => {
        const state = accountState(account, now);
        const isEditing = editing?.id === account.id;
        return <div key={account.id} style={box} data-testid="account-row">
          <div style={{ ...row, marginTop: 0, justifyContent: 'space-between' }}>
            <span><b>{account.name}</b> <small>{account.email}</small></span>
            <strong>{ACCOUNT_STATE_LABELS[state]}</strong>
          </div>
          <small>{account.permissions.length ? account.permissions.map(code => catalog.permissions.find(p => p.code === code)?.label ?? code).join(' · ') : 'Nenhuma caixa marcada'}</small>
          {account.permissions.includes('queue.claim') && <div><small><b>{distributionText(distOf(account.id))}</b></small></div>}
          {isEditing ? <div>
            <div style={row}><input style={{ ...input, maxWidth: 320 }} value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} maxLength={100} />
              <button type="button" className="tag-add" disabled={busy || !editing.name.trim() || editing.name.trim() === account.name} onClick={() => start({ action: 'rename', account, name: editing.name.trim() })}>Salvar nome</button></div>
            <PermissionBoxes catalog={catalog} value={editing.permissions} onChange={permissions => setEditing({ ...editing, permissions })} disabled={busy} />
            {account.permissions.includes('queue.claim') && <><DistributionFields name={'distribution-' + account.id} value={editDistribution} onChange={setEditDistribution} disabled={busy} />
              <div style={row}><button type="button" className="tag-add" disabled={busy || (editDistribution.mode === distOf(account.id).mode && editDistribution.maxConcurrent === distOf(account.id).maxConcurrent)} onClick={async () => { setBusy(true); setMessage(''); setError(''); try { await saveDistribution(account.id, account.name, editDistribution); } catch { setError('Sem conexão com o servidor. Tente de novo.'); } finally { setBusy(false); } }}>Salvar distribuição de leads</button></div></>}
            <div style={row}>
              <button type="button" className="tag-add" disabled={busy} onClick={() => start({ action: 'permissions', account, permissions: editing.permissions })}>Salvar permissões</button>
              <button type="button" className="tag-add" disabled={busy} onClick={() => setEditing(null)}>Fechar</button>
            </div>
          </div> : <div style={row}>
            <button type="button" className="tag-add" disabled={busy} onClick={() => { setEditing({ id: account.id, name: account.name, permissions: [...account.permissions] }); setEditDistribution(distOf(account.id)); }}>Editar</button>
            {account.active && <button type="button" className="tag-add" disabled={busy} onClick={() => start({ action: 'reset_password', account })}>Gerar nova senha</button>}
            {account.active && <button type="button" className="tag-add" disabled={busy} onClick={() => start({ action: 'revoke_sessions', account })}>Encerrar sessões</button>}
            {account.active && <button type="button" className="tag-add" disabled={busy} onClick={() => start({ action: 'unlock', account })}>Zerar espera de tentativas</button>}
            {account.active
              ? (armedDeactivate === account.id
                ? <><button type="button" className="tag-add" style={{ borderColor: '#dc2626', color: '#dc2626' }} disabled={busy} onClick={() => start({ action: 'deactivate', account })}>Confirmar desativação</button><button type="button" className="tag-add" onClick={() => setArmedDeactivate('')}>Cancelar</button></>
                : <button type="button" className="tag-add" disabled={busy} onClick={() => setArmedDeactivate(account.id)}>Desativar</button>)
              : <button type="button" className="tag-add" disabled={busy} onClick={() => start({ action: 'reactivate', account })}>Reativar</button>}
          </div>}
        </div>;
      })}
    </div>
  </div>;
}
