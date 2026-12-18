// Empresas do CRM (multiempresa, etapa 2), gravadas em data/companies.json.
//
// - Sem o arquivo existe uma empresa só, "empresa-1": é a dona de tudo o que o CRM já tinha
//   (contas, números de WhatsApp, atendimentos). Nada muda para quem usa uma empresa só.
// - Só o administrador geral (o proprietário) cria, renomeia, suspende e reativa empresas.
// - Suspender uma empresa corta o acesso das contas dela (login recusado e sessões encerradas);
//   os dados ficam guardados e voltam ao reativar. A empresa 1 não pode ser suspensa: é a do
//   próprio administrador geral.
// - Falha fechada: arquivo ilegível ou fora do formato impede o CRM de subir.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { writeJsonAtomically } from '../crm/stores.js';

export const DEFAULT_COMPANY_ID = 'empresa-1';
export const DEFAULT_COMPANY_NAME = 'Empresa principal';
export const MAX_COMPANIES = 50;
export const MAX_COMPANY_NAME = 60;
export const COMPANIES_FILE_VERSION = 1;
/** Logo: imagem PNG, JPEG ou WebP em data URL, até ~200 KB. */
export const MAX_LOGO_CHARS = 280_000;
const LOGO_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export type Company = {
  id: string;
  name: string;
  /** Suspensa: ninguém da empresa entra; os dados continuam guardados. */
  active: boolean;
  /** Logo da empresa (data URL) mostrado no topo do CRM dela. Sem logo: null. */
  logo: string | null;
  createdAt: string;
  updatedAt: string;
};

export class CompanyError extends Error {
  constructor(readonly code: 'invalid' | 'duplicate' | 'limit' | 'not_found' | 'protected', message: string) {
    super(message);
    this.name = 'CompanyError';
  }
}

/** empresa-1 (a de sempre) ou c-<10 hex> (criadas depois). */
export const COMPANY_ID_PATTERN = /^(empresa-1|c-[0-9a-f]{10})$/;

export function isCompanyId(value: unknown): value is string {
  return typeof value === 'string' && COMPANY_ID_PATTERN.test(value);
}

export function cleanCompanyName(value: unknown): string {
  if (typeof value !== 'string') throw new CompanyError('invalid', 'Informe o nome da empresa.');
  const name = value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > MAX_COMPANY_NAME) throw new CompanyError('invalid', `Informe um nome com até ${MAX_COMPANY_NAME} caracteres.`);
  return name;
}

export function cleanCompanyLogo(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_LOGO_CHARS || !LOGO_PATTERN.test(value)) {
    throw new CompanyError('invalid', 'Envie o logo em PNG, JPEG ou WebP com até 200 KB.');
  }
  return value;
}

export function defaultCompanies(): Company[] {
  const epoch = new Date(0).toISOString();
  return [{ id: DEFAULT_COMPANY_ID, name: DEFAULT_COMPANY_NAME, active: true, logo: null, createdAt: epoch, updatedAt: epoch }];
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

export function parseCompaniesFile(raw: unknown): Company[] {
  const data = raw as { version?: unknown; companies?: unknown };
  if (!data || typeof data !== 'object' || data.version !== COMPANIES_FILE_VERSION || !Array.isArray(data.companies)) {
    throw new Error('data/companies.json está fora do formato esperado.');
  }
  if (data.companies.length === 0 || data.companies.length > MAX_COMPANIES) throw new Error('data/companies.json está fora do formato esperado.');
  const ids = new Set<string>();
  const list: Company[] = [];
  for (const item of data.companies as any[]) {
    if (!item || typeof item !== 'object' || !isCompanyId(item.id) || ids.has(item.id)) throw new Error('data/companies.json tem empresas inválidas ou repetidas.');
    let name: string;
    try { name = cleanCompanyName(item.name); } catch { throw new Error('data/companies.json tem empresas inválidas ou repetidas.'); }
    if (typeof item.active !== 'boolean' || !isIsoDate(item.createdAt) || !isIsoDate(item.updatedAt)) throw new Error('data/companies.json tem empresas inválidas ou repetidas.');
    let logo: string | null;
    try { logo = item.logo === undefined ? null : cleanCompanyLogo(item.logo); } catch { throw new Error('data/companies.json tem empresas inválidas ou repetidas.'); }
    ids.add(item.id);
    list.push({ id: item.id, name, active: item.active, logo, createdAt: item.createdAt, updatedAt: item.updatedAt });
  }
  // A empresa 1 sempre existe e sempre está ativa.
  const first = list.find(company => company.id === DEFAULT_COMPANY_ID);
  if (!first || !first.active) throw new Error('data/companies.json precisa ter a empresa 1 ativa.');
  return list;
}

export class CompaniesStore {
  private companies: Company[];

  constructor(private readonly file: string, private readonly now: () => Date = () => new Date()) {
    this.companies = fs.existsSync(file) ? parseCompaniesFile(JSON.parse(fs.readFileSync(file, 'utf8'))) : defaultCompanies();
  }

  private save(next: Company[]) {
    writeJsonAtomically(this.file, { version: COMPANIES_FILE_VERSION, companies: next });
    this.companies = next;
  }

  list(): Company[] { return this.companies.map(company => ({ ...company })); }

  get(id: string): Company | undefined {
    const company = this.companies.find(item => item.id === id);
    return company ? { ...company } : undefined;
  }

  /** Empresa existe e está ativa (para o login e para novas contas/números). */
  isActive(id: string | null | undefined): boolean {
    return !!id && this.companies.some(company => company.id === id && company.active);
  }

  nameOf(id: string): string {
    return this.companies.find(company => company.id === id)?.name ?? 'Empresa removida';
  }

  add(nameInput: unknown): Company {
    const name = cleanCompanyName(nameInput);
    if (this.companies.length >= MAX_COMPANIES) throw new CompanyError('limit', `O limite é de ${MAX_COMPANIES} empresas.`);
    if (this.companies.some(company => company.name.toLowerCase() === name.toLowerCase())) throw new CompanyError('duplicate', 'Já existe uma empresa com esse nome.');
    let id: string;
    do id = 'c-' + randomBytes(5).toString('hex'); while (this.companies.some(company => company.id === id));
    const stamp = this.now().toISOString();
    const company: Company = { id, name, active: true, logo: null, createdAt: stamp, updatedAt: stamp };
    this.save([...this.companies, company]);
    return { ...company };
  }

  rename(id: string, nameInput: unknown): Company {
    const name = cleanCompanyName(nameInput);
    const current = this.companies.find(company => company.id === id);
    if (!current) throw new CompanyError('not_found', 'Empresa não encontrada.');
    if (this.companies.some(company => company.id !== id && company.name.toLowerCase() === name.toLowerCase())) throw new CompanyError('duplicate', 'Já existe uma empresa com esse nome.');
    const updated = { ...current, name, updatedAt: this.now().toISOString() };
    this.save(this.companies.map(company => company.id === id ? updated : company));
    return { ...updated };
  }

  /** Cara da empresa: nome e logo (undefined = não muda). */
  setBrand(id: string, input: { name?: unknown; logo?: unknown }): Company {
    const current = this.companies.find(company => company.id === id);
    if (!current) throw new CompanyError('not_found', 'Empresa não encontrada.');
    const name = input.name === undefined ? current.name : cleanCompanyName(input.name);
    const logo = input.logo === undefined ? current.logo : cleanCompanyLogo(input.logo);
    if (this.companies.some(company => company.id !== id && company.name.toLowerCase() === name.toLowerCase())) throw new CompanyError('duplicate', 'Já existe uma empresa com esse nome.');
    const updated = { ...current, name, logo, updatedAt: this.now().toISOString() };
    this.save(this.companies.map(company => company.id === id ? updated : company));
    return { ...updated };
  }

  setActive(id: string, active: boolean): Company {
    const current = this.companies.find(company => company.id === id);
    if (!current) throw new CompanyError('not_found', 'Empresa não encontrada.');
    if (id === DEFAULT_COMPANY_ID && !active) throw new CompanyError('protected', 'A empresa principal não pode ser suspensa.');
    const updated = { ...current, active, updatedAt: this.now().toISOString() };
    this.save(this.companies.map(company => company.id === id ? updated : company));
    return { ...updated };
  }
}
