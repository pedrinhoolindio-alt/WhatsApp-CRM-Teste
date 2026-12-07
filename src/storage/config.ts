// Escolha do armazenamento do servidor, lida das variáveis de ambiente.
//
// - `legacy` (padrão): tudo continua como hoje (arquivos em data/, Firestore para usuários).
// - `planilhas`: além de gravar como hoje, o servidor copia contatos, conversas, mensagens
//   e anexos para a planilha e a pasta do OneDrive pelo fluxo "CRM - Armazenamento".
//
// Nada aqui imprime a URL do fluxo: ela tem assinatura e funciona como senha.
type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? '').trim();

const ORGANIZATION_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;

export type StorageConfig =
  | { backend: 'legacy' }
  | { backend: 'planilhas'; flowUrl: string; organizationId: string; syncIntervalMs: number };

export class StorageConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super('Configuração de armazenamento inválida: ' + problems.join(' '));
    this.name = 'StorageConfigError';
  }
}

/**
 * Lê CRM_STORAGE_BACKEND, CRM_POWER_AUTOMATE_URL, CRM_ORGANIZATION_ID e
 * CRM_PLANILHAS_INTERVALO_SEGUNDOS. Configuração incompleta lança erro em vez de
 * seguir sem gravar: o servidor não finge que está copiando os dados.
 */
export function readStorageConfig(env: Env = process.env): StorageConfig {
  const backend = read(env, 'CRM_STORAGE_BACKEND') || 'legacy';
  if (backend === 'legacy') return { backend };
  if (backend !== 'planilhas') {
    throw new StorageConfigError([`CRM_STORAGE_BACKEND="${backend}" não é suportado; use "legacy" ou "planilhas".`]);
  }

  const problems: string[] = [];
  const flowUrl = read(env, 'CRM_POWER_AUTOMATE_URL');
  let parsed: URL | null = null;
  try { parsed = new URL(flowUrl); } catch { /* tratado abaixo */ }
  if (!parsed) problems.push('CRM_POWER_AUTOMATE_URL ausente ou inválida.');
  else if (parsed.protocol !== 'https:') problems.push('CRM_POWER_AUTOMATE_URL precisa ser https.');

  const organizationId = read(env, 'CRM_ORGANIZATION_ID');
  if (!ORGANIZATION_ID.test(organizationId)) {
    problems.push('CRM_ORGANIZATION_ID ausente ou inválido (use letras minúsculas, números e hífen, ex.: senac-ce).');
  }

  const seconds = Number(read(env, 'CRM_PLANILHAS_INTERVALO_SEGUNDOS') || '15');
  if (!Number.isFinite(seconds) || seconds < 5 || seconds > 3600) {
    problems.push('CRM_PLANILHAS_INTERVALO_SEGUNDOS deve ficar entre 5 e 3600.');
  }

  if (problems.length) throw new StorageConfigError(problems);
  return { backend: 'planilhas', flowUrl, organizationId, syncIntervalMs: seconds * 1000 };
}

/** Descrição segura para log: nunca inclui a URL do fluxo. */
export function describeStorageConfig(config: StorageConfig): string {
  if (config.backend === 'legacy') return 'Armazenamento: atual (arquivos locais), sem cópia para planilhas.';
  return `Armazenamento: atual + cópia para planilhas do OneDrive (organização ${config.organizationId}, a cada ${config.syncIntervalMs / 1000}s). Conexão ainda não verificada.`;
}
