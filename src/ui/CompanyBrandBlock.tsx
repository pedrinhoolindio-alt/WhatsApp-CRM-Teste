// Bloco com o logo e o nome da empresa no menu lateral: a equipe de cada empresa vê a cara dela.
import { useEffect, useState } from 'react';
import { showCompanyBrand, type CompanyBrand } from './company-brand';

export function useCompanyBrand(enabled: boolean): CompanyBrand | null {
  const [brand, setBrand] = useState<CompanyBrand | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const load = () => fetch('/api/company', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data?.company) setBrand(data.company as CompanyBrand); })
      .catch(() => undefined);
    void load();
    window.addEventListener('crm:company-brand', load);
    return () => window.removeEventListener('crm:company-brand', load);
  }, [enabled]);
  return brand;
}

export function CompanyBrandBlock({ brand }: { brand: CompanyBrand | null }) {
  if (!brand || !showCompanyBrand(brand)) return null;
  return <div className="company-brand" data-testid="company-brand" title={brand.name}>
    {brand.logo ? <img src={brand.logo} alt={`Logo de ${brand.name}`}/> : <span className="company-brand-initial" aria-hidden>{brand.name.slice(0, 1).toUpperCase()}</span>}
    <b>{brand.name}</b>
  </div>;
}
