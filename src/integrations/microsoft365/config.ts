// Leitura e validação da configuração Microsoft 365 (Entra ID + Graph + SharePoint).
//
// Este módulo NÃO conecta ao tenant, NÃO obtém tokens e NÃO simula sucesso. Ele só diz se
// a configuração está ausente, incompleta ou completa, sem nunca expor segredos.
// Não é usado pelo server.ts ainda: o backend atual continua sendo o legado (arquivos
// locais + cópia para planilhas). Variáveis documentadas em docs/arquitetura/microsoft365/variaveis-e-permissoes.md.

export type Microsoft365AuthMode = 'certificate' | 'client_secret' | 'managed_identity';

export type Microsoft365Config = {
  tenantId: string;
  clientId: string;
  authMode: Microsoft365AuthMode;
  /** Caminho do certificado no host (não o conteúdo). */
  certificatePath: string | null;
  hasClientSecret: boolean;
  sharePointSiteId: string;
  redirectUri: string;
};

export type Microsoft365ConfigResult =
  | { status: 'disabled' }
  | { status: 'invalid'; problems: string[] }
  | { status: 'ready'; config: Microsoft365Config };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Formato do id de site do Graph: "<hostname>,<siteCollectionGuid>,<webGuid>".
const SITE_ID = /^[a-z0-9.-]+\.sharepoint\.com,[0-9a-f-]{36},[0-9a-f-]{36}$/i;

import { readStorageConfig, type StorageConfig } from '../../storage/config.js';

type Env = Record<string, string | undefined>;
const read = (env: Env, name: string) => (env[name] ?? '').trim();

/**
 * Backend de armazenamento escolhido.
 * @deprecated Use readStorageConfig (src/storage/config.ts), a única validação de
 * CRM_STORAGE_BACKEND. O valor "microsoft365" (Graph com registro de app) foi substituído
 * por "planilhas" no ADR-001; esta função só repassa o resultado para não haver dois
 * validadores com valores diferentes.
 */
export function selectedStorageBackend(env: Env = process.env): StorageConfig['backend'] {
  return readStorageConfig(env).backend;
}

export function readMicrosoft365Config(env: Env = process.env): Microsoft365ConfigResult {
  const tenantId = read(env, 'M365_TENANT_ID');
  const clientId = read(env, 'M365_CLIENT_ID');
  const anySet = ['M365_TENANT_ID', 'M365_CLIENT_ID', 'M365_AUTH_MODE', 'M365_SHAREPOINT_SITE_ID'].some(name => read(env, name));
  if (!anySet) return { status: 'disabled' };

  const problems: string[] = [];
  if (!GUID.test(tenantId)) problems.push('M365_TENANT_ID ausente ou fora do formato GUID.');
  if (!GUID.test(clientId)) problems.push('M365_CLIENT_ID ausente ou fora do formato GUID.');

  const authMode = read(env, 'M365_AUTH_MODE') as Microsoft365AuthMode;
  const certificatePath = read(env, 'M365_CLIENT_CERT_PATH') || null;
  const hasClientSecret = Boolean(read(env, 'M365_CLIENT_SECRET'));
  if (!['certificate', 'client_secret', 'managed_identity'].includes(authMode)) {
    problems.push('M365_AUTH_MODE deve ser certificate, client_secret ou managed_identity.');
  } else if (authMode === 'certificate' && !certificatePath) {
    problems.push('M365_AUTH_MODE=certificate exige M365_CLIENT_CERT_PATH.');
  } else if (authMode === 'client_secret' && !hasClientSecret) {
    problems.push('M365_AUTH_MODE=client_secret exige M365_CLIENT_SECRET.');
  }
  if (authMode !== 'client_secret' && hasClientSecret) {
    problems.push('M365_CLIENT_SECRET definido sem M365_AUTH_MODE=client_secret: remova o segredo não usado.');
  }

  const sharePointSiteId = read(env, 'M365_SHAREPOINT_SITE_ID');
  if (!SITE_ID.test(sharePointSiteId)) problems.push('M365_SHAREPOINT_SITE_ID ausente ou fora do formato "<host>.sharepoint.com,<guid>,<guid>".');

  const redirectUri = read(env, 'M365_REDIRECT_URI');
  let redirectOk = false;
  try {
    const url = new URL(redirectUri);
    redirectOk = url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch { redirectOk = false; }
  if (!redirectOk) problems.push('M365_REDIRECT_URI deve ser uma URL https (http só em localhost).');

  if (problems.length) return { status: 'invalid', problems };
  return { status: 'ready', config: { tenantId, clientId, authMode, certificatePath, hasClientSecret, sharePointSiteId, redirectUri } };
}

/** Resumo seguro para log/diagnóstico: nunca inclui segredo nem caminho de certificado. */
export function describeMicrosoft365Config(result: Microsoft365ConfigResult): string {
  if (result.status === 'disabled') return 'Microsoft 365: não configurado.';
  if (result.status === 'invalid') return `Microsoft 365: configuração incompleta (${result.problems.length} problema(s)).`;
  const { tenantId, clientId, authMode } = result.config;
  const mask = (guid: string) => guid.slice(0, 8) + '-…';
  return `Microsoft 365: configuração completa (tenant ${mask(tenantId)}, app ${mask(clientId)}, autenticação ${authMode}). Conexão ainda não verificada.`;
}
