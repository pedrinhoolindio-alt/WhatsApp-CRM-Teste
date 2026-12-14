// Multiempresa (etapa 3): de que empresa é cada conversa e cada contato.
//
// A empresa vai DENTRO do id, para que nada de uma empresa encontre por acaso um registro de
// outra (o mesmo cliente pode falar com duas empresas: são duas conversas diferentes).
// - Empresa 1: o id é o de sempre (o JID do WhatsApp ou o telefone). Dados antigos não mudam.
// - Outras empresas: "<id de sempre>#<empresa>". O WhatsApp nunca usa "#" num JID.
// Para falar com o WhatsApp, use sempre jidOf(id): ele tira a parte da empresa.
import { DEFAULT_COMPANY_ID, isCompanyId } from '../accounts/companies-store.js';

const SEP = '#';

/** Id de conversa ou contato dentro da empresa. */
export function scopedId(baseId: string, companyId: string | null | undefined): string {
  const base = jidOf(baseId);
  if (!base || !companyId || companyId === DEFAULT_COMPANY_ID) return base;
  return base + SEP + companyId;
}

/** O id que o WhatsApp entende (sem a empresa). */
export function jidOf(id: string): string {
  const at = id.indexOf(SEP);
  return at < 0 ? id : id.slice(0, at);
}

/** Empresa dona do registro, pelo id. Sem marca = empresa 1. Marca inválida = nenhuma (fechado). */
export function companyOfId(id: string): string {
  const at = id.indexOf(SEP);
  if (at < 0) return DEFAULT_COMPANY_ID;
  const company = id.slice(at + 1);
  return isCompanyId(company) ? company : '';
}

/** O registro é desta empresa? */
export function inCompany(id: string, companyId: string): boolean {
  return companyOfId(id) === companyId;
}
