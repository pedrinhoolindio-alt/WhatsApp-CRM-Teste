// Multiempresa (etapa 3d): o administrador geral escolhe a empresa em uso no topo da tela.
// Tudo o que ele vê (atendimentos, negócios, configurações) passa a ser dessa empresa. Só
// aparece com mais de uma empresa cadastrada. Ao trocar, a tela recarrega com os dados novos.
import { useEffect, useState } from 'react';
import { Building2 } from 'lucide-react';

type Company = { id: string; name: string; active: boolean };

export function CompanySwitcher({ current }: { current?: string }) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/admin/companies', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (Array.isArray(data?.companies)) setCompanies(data.companies); })
      .catch(() => undefined);
  }, []);

  if (companies.length < 2) return null;
  const value = current || 'empresa-1';

  async function change(companyId: string) {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/auth/company', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ companyId }) });
      if (!response.ok) { setError('Não foi possível trocar de empresa.'); return; }
      window.location.reload();
    } catch {
      setError('Sem conexão com o servidor.');
    } finally { setBusy(false); }
  }

  return <label className="top-company" title="Empresa em uso: tudo o que aparece na tela é desta empresa">
    <Building2 size={18} aria-hidden/>
    <span className="sr-only">Empresa em uso</span>
    <select aria-label="Empresa em uso" value={value} disabled={busy} onChange={e => void change(e.target.value)} data-testid="company-switcher">
      {companies.map(company => <option key={company.id} value={company.id}>{company.name}{company.active ? '' : ' (suspensa)'}</option>)}
    </select>
    {error && <span role="alert" className="top-company-error">{error}</span>}
  </label>;
}
