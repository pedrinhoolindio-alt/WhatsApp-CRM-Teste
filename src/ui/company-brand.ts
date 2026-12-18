// Cara da empresa (nome e logo) no CRM: regras sem React, para poder testar.
export type CompanyBrand = { id: string; name: string; logo: string | null };

export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
/** Mesmo limite do servidor (src/accounts/companies-store.ts, MAX_LOGO_CHARS). */
export const MAX_LOGO_BYTES = 200 * 1024;

/** Mostra o bloco da empresa no menu? Só quando há algo dela: logo ou nome diferente do padrão. */
export function showCompanyBrand(brand: CompanyBrand | null): boolean {
  if (!brand) return false;
  return !!brand.logo || brand.name !== 'Empresa principal';
}

/** Recusa arquivo de tipo ou tamanho que o servidor não aceita, com a mensagem da tela. */
export function logoProblem(file: { type: string; size: number }): string | null {
  if (!(LOGO_TYPES as readonly string[]).includes(file.type)) return 'Use uma imagem PNG, JPEG ou WebP.';
  if (file.size > MAX_LOGO_BYTES) return 'A imagem passa de 200 KB. Diminua o tamanho e tente de novo.';
  return null;
}
