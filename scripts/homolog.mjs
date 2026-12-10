// Ambiente de homologação local exposto pelo Cloudflare Tunnel.
// Passo a passo: docs/ambiente/homologacao-local-cloudflare.md
//
// Uso (sempre na pasta do projeto):
//   npm run homolog:verificar          confere o .env.homolog sem subir nada
//   npm run homolog:iniciar            compila e inicia o CRM em modo produção com o .env.homolog
//   npm run homolog:tunel              abre um túnel rápido (endereço *.trycloudflare.com), ou o
//                                      túnel nomeado se CLOUDFLARE_TUNNEL_TOKEN estiver preenchido
//   npm run homolog:tunel -- rapido    força o túnel rápido mesmo com token preenchido
//   npm run homolog:totp               gera o segredo da verificação em duas etapas
//   npm run homolog:usuario -- ...     cria/gerencia contas de atendente na pasta da homologação
//
// Só lê o arquivo .env.homolog. Variáveis do CRM que estejam no terminal e não estejam no
// arquivo são descartadas, para que segredos de produção não entrem na homologação por engano.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HOMOLOG_ENV_FILE, parseHomologEnv, buildHomologEnv, checkHomologEnv } from './homolog-config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, HOMOLOG_ENV_FILE);
const [command, ...args] = process.argv.slice(2);

function fail(message) {
  console.error(`\n[homologação] ${message}\n`);
  process.exit(1);
}

function loadVars() {
  if (!fs.existsSync(envFile)) {
    fail(`Arquivo ${HOMOLOG_ENV_FILE} não encontrado. Copie ".env.homolog.example" para "${HOMOLOG_ENV_FILE}" e preencha (passo 3 do guia).`);
  }
  return parseHomologEnv(fs.readFileSync(envFile, 'utf8'));
}

function check(vars, { quiet = false } = {}) {
  const { errors, warnings } = checkHomologEnv(vars, { repoRoot: root });
  for (const warning of warnings) console.warn(`[homologação] Atenção: ${warning}`);
  if (errors.length) {
    console.error('\n[homologação] O .env.homolog precisa de ajustes:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  if (!quiet) {
    console.log('\n[homologação] Configuração OK.');
    console.log(`  Dados:     ${path.resolve(root, vars.CRM_DATA_DIR)}`);
    console.log(`  Anexos:    ${path.resolve(root, vars.CRM_MEDIA_DIR)}`);
    console.log(`  WhatsApp:  ${vars.CRM_HOMOLOGATION_MODE === 'true' ? 'bloqueado (CRM_HOMOLOGATION_MODE=true)' : 'liberado para o número de TESTE'} — sessão em ${path.resolve(root, vars.WHATSAPP_AUTH_DIR)}`);
    console.log(`  Endereço local: http://localhost:${vars.PORT || 3000}`);
  }
}

function run(file, fileArgs, env) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [file, ...fileArgs], { cwd: root, env, stdio: 'inherit' });
    child.on('exit', code => resolve(code ?? 1));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  });
}

const tsx = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
if (!fs.existsSync(tsx)) fail('Dependências não instaladas. Rode "npm ci" primeiro (passo 2 do guia).');

switch (command) {
  case 'verificar': {
    check(loadVars());
    break;
  }
  case 'iniciar': {
    const vars = loadVars();
    check(vars);
    const env = buildHomologEnv(process.env, vars);
    console.log('\n[homologação] Compilando a versão atual do código (leva 1 a 2 minutos)...');
    const tscCode = await run(path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), ['-b'], env);
    if (tscCode !== 0) fail('A compilação (tsc) falhou. Veja as mensagens acima.');
    const viteCode = await run(path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), ['build'], env);
    if (viteCode !== 0) fail('A compilação (vite) falhou. Veja as mensagens acima.');
    console.log(`\n[homologação] Iniciando o CRM. Deixe esta janela aberta; para parar, aperte Ctrl+C.\n`);
    process.exit(await run(path.join(root, 'scripts', 'run-server.mjs'), ['production'], env));
  }
  case 'tunel': {
    const vars = loadVars();
    const port = vars.PORT || 3000;
    const token = (vars.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
    const named = token && args[0] !== 'rapido';
    // 127.0.0.1 e não "localhost": no Windows "localhost" pode ir para o IPv6 (::1), onde o CRM não escuta.
    const tunnelArgs = named ? ['tunnel', 'run'] : ['tunnel', '--url', `http://127.0.0.1:${port}`];
    const tunnelEnv = named ? { ...process.env, TUNNEL_TOKEN: token } : process.env;
    if (named) {
      console.log('[homologação] Ligando o túnel nomeado (endereço fixo configurado no painel do Cloudflare). Ctrl+C fecha o túnel.\n');
    } else {
      console.log(`[homologação] Abrindo um túnel rápido para http://127.0.0.1:${port}. Deixe esta janela aberta; Ctrl+C fecha o túnel.`);
      console.log('[homologação] Procure abaixo a linha com o endereço https://....trycloudflare.com\n');
    }
    const child = spawn('cloudflared', tunnelArgs, { stdio: 'inherit', env: tunnelEnv });
    child.on('error', () => fail('Não encontrei o programa "cloudflared". Instale com: winget install --id Cloudflare.cloudflared  (passo 6 do guia) e abra um terminal novo.'));
    child.on('exit', code => process.exit(code ?? 0));
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
    break;
  }
  case 'totp': {
    const env = buildHomologEnv(process.env, loadVars());
    process.exit(await run(tsx, [path.join(root, 'scripts', 'owner-totp.mjs')], env));
  }
  case 'usuario': {
    const vars = loadVars();
    check(vars, { quiet: true });
    process.exit(await run(tsx, [path.join(root, 'scripts', 'user-admin.mjs'), ...args], buildHomologEnv(process.env, vars)));
  }
  default:
    fail('Uso: node scripts/homolog.mjs verificar|iniciar|tunel [rapido]|totp|usuario ...');
}
