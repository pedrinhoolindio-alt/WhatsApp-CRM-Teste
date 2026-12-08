// Sobe o server.ts real em uma porta livre, com diretórios de dados temporários
// e sem sessão do WhatsApp. Nenhuma credencial é usada; nenhuma mensagem é enviada.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// `workDir`: pasta de trabalho do teste (para simular reinício com os mesmos dados); quem
// passa a pasta cuida de apagá-la. Sem ela, cada servidor usa uma pasta nova e temporária.

/** Algum processo do grupo ainda vivo? Zumbis (já mortos, esperando o pai) não contam. */
function groupAlive(pgid) {
  try { process.kill(-pgid, 0); } catch { return false; }
  let entries;
  try { entries = readdirSync('/proc'); } catch { return true; } // sem /proc: fica com o kill
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(fields[2]) === pgid && fields[0] !== 'Z' && fields[0] !== 'X') return true;
    } catch { /* processo sumiu no meio da leitura */ }
  }
  return false;
}

export async function startServer({ env = {}, workDir: givenWorkDir } = {}) {
  const port = await freePort();
  const workDir = givenWorkDir ?? mkdtempSync(path.join(tmpdir(), 'crm-test-'));
  const removeWorkDir = () => { if (!givenWorkDir) rmSync(workDir, { recursive: true, force: true }); };
  // Pasta nova + TOTP: simula uma partida anterior que já gravou o registro do último código
  // aceito; sem isso o servidor recusa a janela atual (proteção contra reuso após perda de dados).
  if (!givenWorkDir && env.CRM_OWNER_TOTP_SECRET) {
    mkdirSync(path.join(workDir, 'data'), { recursive: true });
    writeFileSync(path.join(workDir, 'data', 'owner-totp.json'), JSON.stringify({ lastStep: Math.floor(Date.now() / 30_000) - 10 }));
  }
  const dataDir = path.join(workDir, 'data');
  const authDir = path.join(workDir, 'baileys');
  const childEnv = {
    ...process.env,
    PORT: String(port),
    CRM_DATA_DIR: dataDir,
    WHATSAPP_AUTH_DIR: authDir,
    // Nunca herda a credencial do proprietário da máquina: cada teste define a sua.
    CRM_OWNER_EMAIL: '',
    CRM_OWNER_NAME: '',
    CRM_OWNER_PASSWORD_HASH: '',
    CRM_OWNER_TOTP_SECRET: '',
    ...env
  };
  if (!('NODE_ENV' in env)) delete childEnv.NODE_ENV;

  const child = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'server.ts'], {
    cwd: ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Grupo de processos próprio: o tsx sobe o servidor num processo filho, e crash()
    // precisa derrubar os dois de uma vez, como uma queda real.
    detached: true
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  let ready = false;
  while (!ready && Date.now() < deadline) {
    if (child.exitCode !== null) {
      removeWorkDir();
      throw new Error('Servidor encerrou ao iniciar:\n' + output);
    }
    try {
      const response = await fetch(base + '/api/health');
      ready = response.ok;
    } catch { /* ainda subindo */ }
    if (!ready) await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (!ready) {
    child.kill('SIGKILL');
    removeWorkDir();
    throw new Error('Servidor não ficou pronto em 60 segundos:\n' + output);
  }

  return {
    base,
    dataDir,
    get output() { return output; },
    get alive() { return child.exitCode === null; },
    get exitCode() { return child.exitCode; },
    /** Espera o processo terminar sozinho (ex.: falha na partida depois de pronto). */
    async waitExit(ms = 10_000) {
      if (child.exitCode !== null) return child.exitCode;
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(null), ms);
        child.once('exit', code => { clearTimeout(timer); resolve(code); });
      });
    },
    /** Derruba o processo sem desligamento limpo (simula queda/kill -9). Não apaga a pasta. */
    async crash() {
      if (child.exitCode === null) {
        const exited = new Promise(resolve => child.once('exit', resolve));
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        await exited;
      }
      // O tsx sobe o servidor num processo filho: o pai pode sair antes de o servidor morrer de
      // fato. Espera o grupo inteiro sumir (até 5 s), para o teste não ver o servidor "caído" ainda vivo.
      for (const deadline = Date.now() + 5000; Date.now() < deadline && groupAlive(child.pid);) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    },
    /** Pausa e retoma o grupo do servidor (SIGSTOP/SIGCONT), como um processo suspenso. */
    pause() { process.kill(-child.pid, 'SIGSTOP'); },
    resume() { process.kill(-child.pid, 'SIGCONT'); },
    async stop() {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 5000);
          child.once('exit', () => { clearTimeout(timer); resolve(); });
        });
      }
      removeWorkDir();
    }
  };
}

export async function json(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return text; }
}
