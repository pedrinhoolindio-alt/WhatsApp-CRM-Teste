// Regras do ambiente de homologação local (docs/ambiente/homologacao-local-cloudflare.md).
// Funções puras, sem efeito colateral, para poderem ser testadas.
import path from 'node:path';
import { parseEnv } from 'node:util';

export const HOMOLOG_ENV_FILE = '.env.homolog';

/** Prefixos das variáveis do CRM: as que não estiverem no .env.homolog não passam do terminal para o servidor. */
const CRM_PREFIXES = ['CRM_', 'WHATSAPP_', 'GEMINI_', 'M365_', 'COPILOT_'];

export function parseHomologEnv(text) {
  return parseEnv(text);
}

/**
 * Monta o ambiente do servidor: parte do ambiente do terminal, remove qualquer variável do CRM
 * herdada (ex.: segredos de produção exportados por engano) e aplica só o que está no arquivo.
 * O token do túnel fica só com o cloudflared, nunca no processo do CRM.
 */
export function buildHomologEnv(baseEnv, fileVars) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (CRM_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
    if (key === 'NODE_ENV' || key === 'PORT') continue;
    env[key] = value;
  }
  const { CLOUDFLARE_TUNNEL_TOKEN: _token, ...serverVars } = fileVars;
  return { ...env, ...serverVars };
}

function samePath(a, b, base) {
  const norm = value => path.resolve(base, value).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

/**
 * Confere se a configuração é segura para homologação. Devolve { errors, warnings };
 * com qualquer erro o servidor não deve subir.
 */
export function checkHomologEnv(vars, { repoRoot }) {
  const errors = [];
  const warnings = [];
  const value = key => (vars[key] ?? '').trim();

  if (value('CRM_DEV_AUTH_BYPASS') === 'true') {
    errors.push('CRM_DEV_AUTH_BYPASS=true não é permitido: o CRM ficaria aberto na internet sem login.');
  }
  if (!value('CRM_OWNER_EMAIL')) errors.push('Preencha CRM_OWNER_EMAIL (e-mail de login da homologação).');
  if (!value('CRM_OWNER_PASSWORD_HASH').startsWith('scrypt:')) {
    errors.push('Preencha CRM_OWNER_PASSWORD_HASH com o valor gerado por "npm run owner:hash".');
  }
  if (!value('CRM_OWNER_TOTP_SECRET')) {
    errors.push('Preencha CRM_OWNER_TOTP_SECRET com o segredo gerado por "npm run homolog:totp".');
  }

  const productionDefaults = {
    CRM_DATA_DIR: path.join(repoRoot, 'data'),
    CRM_MEDIA_DIR: path.join(repoRoot, 'data', 'media'),
    WHATSAPP_AUTH_DIR: path.join(repoRoot, '.baileys_auth')
  };
  for (const [key, defaultPath] of Object.entries(productionDefaults)) {
    const dir = value(key);
    if (!dir) {
      errors.push(`Preencha ${key}: a homologação precisa de uma pasta própria, separada da produção.`);
    } else if (samePath(dir, defaultPath, repoRoot)) {
      errors.push(`${key} aponta para a pasta padrão (${defaultPath}). Use uma pasta só da homologação, como ./homolog/...`);
    }
  }
  const dirs = ['CRM_DATA_DIR', 'WHATSAPP_AUTH_DIR'].map(value);
  if (dirs[0] && dirs[1] && samePath(dirs[0], dirs[1], repoRoot)) {
    errors.push('CRM_DATA_DIR e WHATSAPP_AUTH_DIR precisam ser pastas diferentes.');
  }

  const backend = value('CRM_STORAGE_BACKEND') || 'legacy';
  if (backend !== 'legacy') {
    errors.push('Use CRM_STORAGE_BACKEND=legacy: a homologação não pode copiar dados para as planilhas do OneDrive.');
  }
  if (value('CRM_POWER_AUTOMATE_URL')) {
    errors.push('Deixe CRM_POWER_AUTOMATE_URL vazio na homologação.');
  }
  if (value('CRM_AI_GEMINI_ENABLED') === 'true') {
    errors.push('Deixe CRM_AI_GEMINI_ENABLED=false na homologação (nenhum dado vai para serviço externo).');
  }

  const homologationMode = value('CRM_HOMOLOGATION_MODE') === 'true';
  if (!homologationMode && value('CRM_AI_DEMO_MODE') === 'true') {
    errors.push('Com o WhatsApp de teste ligado (CRM_HOMOLOGATION_MODE=false), use também CRM_AI_DEMO_MODE=false e CRM_AI_ENABLED=false.');
  }
  if (!homologationMode) {
    warnings.push('WhatsApp liberado: conecte SOMENTE o número de teste, nunca o número oficial.');
  }

  const trust = value('CRM_TRUST_PROXY');
  if (trust !== '1') {
    warnings.push('Use CRM_TRUST_PROXY=1 com o Cloudflare Tunnel: sem isso todas as tentativas de login parecem vir do mesmo endereço.');
  }

  const port = Number(value('PORT') || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT precisa ser um número de porta válido.');

  return { errors, warnings };
}
