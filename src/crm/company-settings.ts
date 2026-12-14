// Multiempresa (etapa 3c): configurações que cada empresa tem as suas (boas-vindas, menu de
// atendimento, base de conhecimento/produtos, espera pelo cliente).
//
// - Empresa 1: o arquivo de sempre (data/welcome.json etc.). Nada muda para quem já usa.
// - Outras empresas: data/empresas/<empresa>/<arquivo>. Empresa nova começa com o padrão
//   (vazio/desligado), nunca com o conteúdo de outra empresa.
// - Arquivo ilegível: usa o padrão e avisa no log (como antes, para a empresa 1).
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_COMPANY_ID, isCompanyId } from '../accounts/companies-store.js';
import { writeJsonAtomically } from './stores.js';

export function companySettingsFile(dataDir: string, companyId: string, fileName: string): string {
  if (companyId === DEFAULT_COMPANY_ID) return path.join(dataDir, fileName);
  if (!isCompanyId(companyId)) throw new Error('Empresa inválida.');
  return path.join(dataDir, 'empresas', companyId, fileName);
}

export type CompanySetting<T> = {
  get(companyId: string): T;
  /** Grava primeiro no disco; a memória só muda se a gravação der certo. */
  set(companyId: string, value: T): T;
};

export function companySetting<T>(input: {
  dataDir: string;
  fileName: string;
  /** Converte o conteúdo do arquivo; lançar = arquivo inválido (usa o padrão). */
  read: (raw: unknown) => T;
  fallback: () => T;
  label: string;
}): CompanySetting<T> {
  const cache = new Map<string, T>();
  return {
    get(companyId) {
      const cached = cache.get(companyId);
      if (cached !== undefined) return cached;
      let value = input.fallback();
      try {
        const file = companySettingsFile(input.dataDir, companyId, input.fileName);
        if (fs.existsSync(file)) value = input.read(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch {
        console.error(`[CRM][${input.label}] Arquivo ilegível; usando o padrão.`);
        value = input.fallback();
      }
      cache.set(companyId, value);
      return value;
    },
    set(companyId, value) {
      const file = companySettingsFile(input.dataDir, companyId, input.fileName);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJsonAtomically(file, value);
      cache.set(companyId, value);
      return value;
    }
  };
}
