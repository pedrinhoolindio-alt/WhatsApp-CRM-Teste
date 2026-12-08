// F1.6: backup e restauração da pasta de dados do CRM (data/), sem a sessão do WhatsApp.
//
// O backup é uma pasta comum com uma cópia dos arquivos e um manifest.json (tamanho e SHA-256
// de cada arquivo). Ficam de fora:
// - a sessão do Baileys (WHATSAPP_AUTH_DIR, qualquer pasta .baileys_auth e qualquer pasta com
//   creds.json): ela dá acesso ao WhatsApp e se restaura pareando de novo, não por backup comum;
// - temporários e travas (.tmp, .part, .lock), que só fazem sentido no processo que os criou.
//
// Pode rodar com o servidor ligado: as gravações do CRM são atômicas (cada arquivo copiado é
// a versão antiga ou a nova, nunca metade) e os índices JSON são copiados ANTES dos anexos,
// então um anexo novo no meio da cópia vira no máximo arquivo sem índice, nunca índice sem
// arquivo. A restauração nunca sobrescreve: só grava numa pasta de dados vazia ou inexistente,
// confere todos os hashes antes e troca o nome da pasta no fim (tudo ou nada).
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

export const BACKUP_FORMAT = 1;
export const MANIFEST_NAME = 'manifest.json';

export type BackupFile = { path: string; size: number; sha256: string };
export type BackupManifest = {
  format: number;
  createdAt: string;
  files: BackupFile[];
  excluded: { whatsappSession: number; temporary: number };
};

export class BackupError extends Error {
  constructor(message: string) { super(message); this.name = 'BackupError'; }
}

const TEMPORARY = /\.(tmp|part|lock)$/i;

function isInside(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Pasta com cara de sessão do WhatsApp: o nome padrão ou o arquivo de credenciais do Baileys. */
function isWhatsAppSessionDir(dir: string, authDir?: string) {
  if (authDir && path.resolve(dir) === path.resolve(authDir)) return true;
  if (path.basename(dir) === '.baileys_auth') return true;
  return fs.existsSync(path.join(dir, 'creds.json'));
}

type Listed = { relative: string; full: string };

function listDataFiles(dataDir: string, authDir: string | undefined, excluded: BackupManifest['excluded']) {
  const files: Listed[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new BackupError(`Link simbólico na pasta de dados não é copiado: ${path.relative(dataDir, full)}. Remova-o ou troque pelo arquivo.`);
      if (entry.isDirectory()) {
        if (isWhatsAppSessionDir(full, authDir)) { excluded.whatsappSession++; continue; }
        walk(full);
      } else if (entry.isFile()) {
        if (TEMPORARY.test(entry.name)) { excluded.temporary++; continue; }
        files.push({ relative: path.relative(dataDir, full).split(path.sep).join('/'), full });
      }
    }
  };
  walk(dataDir);
  // Índices e estados (JSON da raiz) primeiro; anexos depois. Ver comentário do topo.
  const rank = (file: Listed) => (file.relative.includes('/') ? 1 : 0);
  return files.sort((a, b) => rank(a) - rank(b) || a.relative.localeCompare(b.relative));
}

function writePrivate(file: string, content: Buffer | string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const descriptor = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, content);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function requireEmptyOrMissing(dir: string, what: string) {
  if (!fs.existsSync(dir)) return;
  if (!fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length) {
    throw new BackupError(`${what} já existe e não está vazia: ${dir}. Nada foi alterado.`);
  }
}

/** Copia a pasta de dados para `target` (que não pode existir com conteúdo). */
export function createBackup({ dataDir, target, authDir, now = new Date() }: { dataDir: string; target: string; authDir?: string; now?: Date }): BackupManifest {
  if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) throw new BackupError(`Pasta de dados não encontrada: ${dataDir}.`);
  if (isInside(path.resolve(dataDir), path.resolve(target))) throw new BackupError('O backup não pode ficar dentro da pasta de dados.');
  requireEmptyOrMissing(target, 'A pasta do backup');
  const excluded = { whatsappSession: 0, temporary: 0 };
  const listed = listDataFiles(dataDir, authDir, excluded);
  const files: BackupFile[] = [];
  for (const file of listed) {
    // Lê uma vez: o hash é do mesmo conteúdo que foi gravado no backup.
    let content: Buffer;
    try {
      content = fs.readFileSync(file.full);
    } catch (error) {
      // Arquivo apagado pelo servidor durante a cópia (ex.: anexo desfeito): fica de fora.
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw error;
    }
    writePrivate(path.join(target, ...file.relative.split('/')), content);
    files.push({ path: file.relative, size: content.length, sha256: createHash('sha256').update(content).digest('hex') });
  }
  const manifest: BackupManifest = { format: BACKUP_FORMAT, createdAt: now.toISOString(), files, excluded };
  writePrivate(path.join(target, MANIFEST_NAME), JSON.stringify(manifest, null, 2));
  return manifest;
}

function readManifest(backupDir: string): BackupManifest {
  let manifest: any;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(backupDir, MANIFEST_NAME), 'utf8'));
  } catch {
    throw new BackupError('Backup sem manifest.json legível.');
  }
  if (manifest?.format !== BACKUP_FORMAT || !Array.isArray(manifest.files)) throw new BackupError('manifest.json com formato desconhecido.');
  for (const file of manifest.files) {
    const valid = typeof file?.path === 'string' && file.path && !file.path.split('/').some((part: string) => !part || part === '.' || part === '..')
      && !path.isAbsolute(file.path) && Number.isSafeInteger(file.size) && file.size >= 0 && /^[0-9a-f]{64}$/.test(file.sha256);
    if (!valid) throw new BackupError('manifest.json com registro inválido.');
  }
  return manifest as BackupManifest;
}

export type BackupProblem = { path: string; problem: 'missing' | 'size' | 'hash' | 'extra' | 'whatsapp_session' };

/** Confere o backup contra o manifest: arquivos ausentes, alterados, sobrando ou sessão do WhatsApp. */
export function verifyBackup(backupDir: string): { manifest: BackupManifest; problems: BackupProblem[] } {
  const manifest = readManifest(backupDir);
  const problems: BackupProblem[] = [];
  const expected = new Set(manifest.files.map(file => file.path));
  for (const file of manifest.files) {
    const full = path.join(backupDir, ...file.path.split('/'));
    let stat: fs.Stats;
    try { stat = fs.lstatSync(full); } catch { problems.push({ path: file.path, problem: 'missing' }); continue; }
    if (!stat.isFile()) { problems.push({ path: file.path, problem: 'missing' }); continue; }
    if (stat.size !== file.size) { problems.push({ path: file.path, problem: 'size' }); continue; }
    if (createHash('sha256').update(fs.readFileSync(full)).digest('hex') !== file.sha256) problems.push({ path: file.path, problem: 'hash' });
  }
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(backupDir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (isWhatsAppSessionDir(full)) { problems.push({ path: relative, problem: 'whatsapp_session' }); continue; }
        walk(full);
      } else if (relative !== MANIFEST_NAME && !expected.has(relative)) {
        problems.push({ path: relative, problem: 'extra' });
      }
    }
  };
  walk(backupDir);
  return { manifest, problems };
}

/**
 * Restaura o backup em `dataDir`, que precisa estar vazia ou não existir (nunca sobrescreve).
 * Confere tudo antes; monta numa pasta ao lado e troca o nome no fim.
 */
export function restoreBackup({ backupDir, dataDir }: { backupDir: string; dataDir: string }): BackupManifest {
  requireEmptyOrMissing(dataDir, 'A pasta de dados de destino');
  const { manifest, problems } = verifyBackup(backupDir);
  if (problems.length) {
    throw new BackupError(`Backup não confere (${problems.length} problema(s): ${problems.slice(0, 5).map(p => `${p.path} ${p.problem}`).join(', ')}). Nada foi restaurado.`);
  }
  const staging = `${path.resolve(dataDir)}.restaurando-${process.pid}`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    for (const file of manifest.files) {
      const content = fs.readFileSync(path.join(backupDir, ...file.path.split('/')));
      // Confere de novo o que foi lido, para não restaurar algo trocado depois da verificação.
      if (createHash('sha256').update(content).digest('hex') !== file.sha256) throw new BackupError(`Arquivo mudou durante a restauração: ${file.path}. Nada foi restaurado.`);
      writePrivate(path.join(staging, ...file.path.split('/')), content);
    }
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    if (fs.existsSync(dataDir)) fs.rmdirSync(dataDir); // vazia (conferido acima)
    fs.renameSync(staging, dataDir);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  return manifest;
}
