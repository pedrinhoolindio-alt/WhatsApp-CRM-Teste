// Multiempresa (etapa 2): textos da tela de empresas, sem React, para testar.
export type AdminCompany = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  /** Quantas contas e números de WhatsApp a empresa tem. */
  users: number;
  lines: number;
};

/** Estado em texto (nunca só pela cor). */
export function companyStatusLabel(company: Pick<AdminCompany, 'active'>): string {
  return company.active ? 'Ativa' : 'Suspensa';
}

/** Empresas que podem receber contas e números novos. */
export function activeCompanies<T extends { active: boolean }>(companies: readonly T[]): T[] {
  return companies.filter(company => company.active);
}
