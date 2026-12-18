// Configurações > Sua empresa: o administrador (o geral, na empresa em uso, ou o da empresa)
// muda o nome e o logo que a equipe vê no menu. Tudo passa por PUT /api/admin/company (auditado).
import { useEffect, useRef, useState } from 'react';
import { logoProblem, type CompanyBrand } from './company-brand';

export function BrandSettings() {
  const [brand, setBrand] = useState<CompanyBrand | null>(null);
  const [name, setName] = useState('');
  const [logo, setLogo] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch('/api/company', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(data => {
      if (!data?.company) { setError('Não foi possível carregar a empresa.'); return; }
      setBrand(data.company); setName(data.company.name); setLogo(data.company.logo);
    }).catch(() => setError('Sem conexão com o servidor.'));
  }, []);

  function pick(file: File | undefined) {
    setMessage(''); setError('');
    if (!file) return;
    const problem = logoProblem(file);
    if (problem) { setError(problem); return; }
    const reader = new FileReader();
    reader.onload = () => setLogo(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => setError('Não foi possível ler a imagem.');
    reader.readAsDataURL(file);
  }

  async function save() {
    setBusy(true); setMessage(''); setError('');
    try {
      const response = await fetch('/api/admin/company', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim(), logo }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setError(data.error || 'Não foi possível salvar.'); return; }
      setBrand({ id: data.company.id, name: data.company.name, logo });
      setMessage('Nome e logo salvos. A equipe já vê no menu.');
      window.dispatchEvent(new Event('crm:company-brand'));
    } catch {
      setError('Sem conexão com o servidor.');
    } finally { setBusy(false); }
  }

  if (!brand) return error ? <p role="alert" className="cfg-status err">{error}</p> : <p>Carregando...</p>;
  const changed = name.trim() !== brand.name || logo !== brand.logo;
  return <form className="cfg-card cfg-stack" data-testid="brand-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
    {message && <p role="status" className="cfg-status ok">{message}</p>}
    {error && <p role="alert" className="cfg-status err">{error}</p>}
    <label className="cfg-field"><span>Nome da empresa</span><input value={name} onChange={e => setName(e.target.value)} required maxLength={60}/></label>
    <div className="cfg-field">
      <span>Logo</span>
      <div className="brand-logo-row">
        <div className="brand-logo-preview">{logo ? <img src={logo} alt="Prévia do logo"/> : <small>Sem logo</small>}</div>
        <div className="cfg-row">
          <button type="button" className="cfg-secondary" onClick={() => fileInput.current?.click()} disabled={busy}>Escolher imagem</button>
          {logo && <button type="button" className="cfg-secondary" onClick={() => setLogo(null)} disabled={busy}>Tirar logo</button>}
        </div>
      </div>
      <small>PNG, JPEG ou WebP, até 200 KB. Fica melhor uma imagem quadrada.</small>
      <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }}/>
    </div>
    <div className="cfg-actions"><button type="submit" disabled={busy || !changed || !name.trim()}>Salvar</button></div>
  </form>;
}
