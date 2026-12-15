import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const mode = process.argv[2];
if (mode !== 'dev' && mode !== 'production') {
  console.error('Uso: node scripts/run-server.mjs dev|production');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Carrega .env local sem sobrescrever variáveis já fornecidas pelo ambiente.
// Node.js 22+ oferece loadEnvFile nativamente; ausência do arquivo é permitida.
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.error(`[CRM] Não foi possível carregar .env: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
    process.exit(1);
  }
}

process.env.NODE_ENV = mode === 'production' ? 'production' : 'development';
if (process.env.CRM_DEV_AUTH_BYPASS === 'true' && process.env.NODE_ENV === 'production') {
  console.error('CRM_DEV_AUTH_BYPASS=true não é permitido em produção.');
  process.exit(1);
}
const cli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const child = spawn(process.execPath, [cli, 'server.ts'], { cwd: root, env: process.env, stdio: 'inherit' });
let shuttingDown = false;

child.on('exit', (code, signal) => {
  if (signal) {
    const signalExitCode = 128 + ({ SIGINT: 2, SIGTERM: 15 }[signal] ?? 1);
    process.exit(signalExitCode);
  }
  process.exit(code ?? 1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    child.kill(signal);
  });
}
