// Multiempresa (etapa 2): cadastro de empresas pelo administrador geral, em Configurações.
// Cada empresa tem as suas contas e os seus números de WhatsApp. Suspender corta o acesso das
// contas dela na hora; reativar pede a senha (e o código) do administrador.
import { useEffect, useRef, useState } from 'react';
import { Building2, CheckCircle2, PauseCircle, Plus } from 'lucide-react';
import { companyStatusLabel, type AdminCompany } from './companies-admin';

async function request(method: string, url: string, body?: unknown) {
  const response = await fetch(url, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data: any = {};
  try { data = await response.json(); } catch { data = {}; }
  if (response.status === 401 && !(body && typeof body === 'object' && 'confirmPassword' in (body as object))) window.dispatchEvent(new Event('crm:session-expired'));
  return { ok: response.ok, status: response.status, data };
}

export function CompaniesAdmin() {
  const [companies, setCompanies] = useState<AdminCompany[] | null>(null);
  const [limit, setLimit] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [armed, setArmed] = useState('');
  const [reactivating, setReactivating] = useState<AdminCompany | null>(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [codeRequired, setCodeRequired] = useState(false);
  const confirmInput = useRef<HTMLInputElement>(null);

  async function load() {
    const result = await request('GET', '/api/admin/companies');
    if (!result.ok) { setLoadError(result.data.error || 'Não foi possível carregar as empresas.'); return; }
    setLoadError('');
    setCompanies(result.data.companies as AdminCompany[]);
    setLimit(Number(result.data.limit) || 0);
  }

  useEffect(() => {
    void load();
    fetch('/api/auth/options', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(options => setCodeRequired(Boolean(options?.totp))).catch(() => setCodeRequired(false));
  }, []);

  useEffect(() => { if (reactivating) confirmInput.current?.focus(); }, [reactivating]);

  async function act(method: string, url: string, body: unknown, done: (company: AdminCompany) => string) {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await request(method, url, body);
      if (!result.ok) { setError(result.data.error || 'Não foi possível concluir. Tente de novo.'); return false; }
      setMessage(done(result.data.company as AdminCompany));
      await load();
      return true;
    } catch {
      setError('Sem conexão com o servidor. Tente de novo.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <p role="alert">{loadError}</p>;
  if (!companies) return <p>Carregando empresas...</p>;

  return <div data-testid="companies-admin" className="cfg-stack">
    {message && <p role="status" className="cfg-status ok">{message}</p>}
    {error && <p role="alert" className="cfg-status err">{error}</p>}

    {reactivating && <form className="cfg-card cfg-attention" data-testid="company-confirm" onSubmit={async event => {
      event.preventDefault();
      const ok = await act('POST', `/api/admin/companies/${encodeURIComponent(reactivating.id)}/reactivate`,
        { confirmPassword, ...(confirmCode.trim() ? { confirmCode: confirmCode.trim() } : {}) },
        company => `${company.name} reativada. As contas dela já podem entrar de novo.`);
      if (ok) { setReactivating(null); setConfirmPassword(''); setConfirmCode(''); }
    }}>
      <div className="cfg-card-head"><h3>Confirme que é você</h3>
        <p>Para reativar {reactivating.name}, digite a sua senha de administrador{codeRequired ? ' e o código do autenticador' : ''}.</p></div>
      <div className="cfg-row">
        <label className="cfg-field"><span>Sua senha</span><input ref={confirmInput} type="password" autoComplete="current-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required/></label>
        {codeRequired && <label className="cfg-field"><span>Código</span><input inputMode="numeric" autoComplete="one-time-code" value={confirmCode} onChange={e => setConfirmCode(e.target.value)} required/></label>}
      </div>
      <div className="cfg-actions">
        <button type="submit" disabled={busy}>Confirmar</button>
        <button type="button" className="cfg-secondary" disabled={busy} onClick={() => { setReactivating(null); setConfirmPassword(''); setConfirmCode(''); setError(''); }}>Cancelar</button>
      </div>
    </form>}

    <section className="cfg-card" aria-labelledby="cfg-companies-title">
      <div className="cfg-card-head"><h3 id="cfg-companies-title">Empresas cadastradas ({companies.length} de {limit})</h3>
        <p>Cada empresa tem os próprios atendentes e números de WhatsApp. Os atendentes de uma empresa entram só nela.</p></div>
      {companies.map(company => {
        const isEditing = editing?.id === company.id;
        return <div key={company.id} className={'cfg-account' + (company.active ? '' : ' inactive')} data-testid="company-row">
          <div className="cfg-account-head">
            <span><Building2 size={18} aria-hidden/> <b>{company.name}</b>{company.id === 'empresa-1' && <small> (principal)</small>}</span>
            <strong className="cfg-badge">{company.active ? <CheckCircle2 size={16} aria-hidden/> : <PauseCircle size={16} aria-hidden/>} {companyStatusLabel(company)}</strong>
          </div>
          <small>{company.users === 1 ? '1 atendente' : `${company.users} atendentes`} · {company.lines === 1 ? '1 número de WhatsApp' : `${company.lines} números de WhatsApp`}</small>
          {isEditing ? <div className="cfg-row">
            <label className="cfg-field"><span>Nome da empresa</span><input value={editing.name} maxLength={60} onChange={e => setEditing({ ...editing, name: e.target.value })}/></label>
            <button type="button" disabled={busy || !editing.name.trim() || editing.name.trim() === company.name}
              onClick={async () => { if (await act('PUT', `/api/admin/companies/${encodeURIComponent(company.id)}/name`, { name: editing.name.trim() }, c => `Nome atualizado para ${c.name}.`)) setEditing(null); }}>Salvar nome</button>
            <button type="button" className="cfg-secondary" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button>
          </div> : <div className="cfg-row">
            <button type="button" className="cfg-secondary" disabled={busy} onClick={() => setEditing({ id: company.id, name: company.name })}>Renomear</button>
            {company.id !== 'empresa-1' && (company.active
              ? (armed === company.id
                ? <><button type="button" className="cfg-danger" disabled={busy} onClick={async () => { await act('POST', `/api/admin/companies/${encodeURIComponent(company.id)}/deactivate`, {}, c => `${c.name} suspensa. Os atendentes dela saíram e não entram até você reativar. Nada foi apagado.`); setArmed(''); }}>Confirmar suspensão</button>
                  <button type="button" className="cfg-secondary" onClick={() => setArmed('')}>Cancelar</button></>
                : <button type="button" className="cfg-danger" disabled={busy} onClick={() => setArmed(company.id)}>Suspender acesso</button>)
              : <button type="button" disabled={busy} onClick={() => { setMessage(''); setError(''); setReactivating(company); }}>Reativar</button>)}
          </div>}
          {armed === company.id && <p className="cfg-status err" role="alert">Suspender tira na hora o acesso de todos os atendentes de {company.name}. Os dados ficam guardados.</p>}
        </div>;
      })}
    </section>

    <form className="cfg-card" aria-labelledby="cfg-new-company-title" onSubmit={async event => {
      event.preventDefault();
      if (await act('POST', '/api/admin/companies', { name: newName.trim() }, c => `${c.name} cadastrada. Agora cadastre os atendentes dela em Equipe e acessos e os números em WhatsApp.`)) setNewName('');
    }}>
      <div className="cfg-card-head"><h3 id="cfg-new-company-title">Cadastrar empresa</h3>
        <p>Depois de cadastrar, escolha esta empresa ao criar atendentes e números de WhatsApp.</p></div>
      <div className="cfg-row cfg-grow">
        <label className="cfg-field"><span>Nome da empresa</span><input value={newName} maxLength={60} required onChange={e => setNewName(e.target.value)} placeholder="Ex.: Clínica Bem Estar"/></label>
      </div>
      <div className="cfg-actions"><button type="submit" disabled={busy || !newName.trim() || companies.length >= limit}><Plus size={18} aria-hidden/> Cadastrar empresa</button></div>
    </form>
  </div>;
}
