import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const mode = process.argv[2];
if (mode !== 'dev' && mode !== 'production') {
  console.error('Uso: node scripts/run-server.mjs dev|production');
  process.exit(2);
}
process.env.NODE_ENV = mode === 'production' ? 'production' : 'development';
if (process.env.CRM_DEV_AUTH_BYPASS === 'true' && process.env.NODE_ENV === 'production') {
  console.error('CRM_DEV_AUTH_BYPASS=true não é permitido em produção.');
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const child = spawn(process.execPath, [cli, 'server.ts'], { cwd: root, env: process.env, stdio: 'inherit' });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
