// Backup e restauração da pasta de dados do CRM, sem a sessão do WhatsApp (F1.6).
// Nada é enviado pela rede; nenhum arquivo existente é sobrescrito.
//
// Uso:
//   npm run data:backup -- <pasta-do-backup>          copia CRM_DATA_DIR (padrão ./data)
//   npm run data:verify -- <pasta-do-backup>          confere tamanhos e hashes
//   npm run data:restore -- <pasta-do-backup> <pasta-de-dados-vazia>
//
// A sessão do WhatsApp (WHATSAPP_AUTH_DIR, padrão ./.baileys_auth) nunca entra no backup:
// depois de restaurar, conecte o WhatsApp de novo pelo QR Code.
import path from 'node:path';
import { createBackup, verifyBackup, restoreBackup, BackupError } from '../src/ops/data-backup.ts';

const root = process.cwd();
const dataDir = path.resolve(process.env.CRM_DATA_DIR || path.join(root, 'data'));
const authDir = path.resolve(process.env.WHATSAPP_AUTH_DIR || path.join(root, '.baileys_auth'));
const mediaDir = path.resolve(process.env.CRM_MEDIA_DIR || path.join(dataDir, 'media'));
const [command, first, second] = process.argv.slice(2);

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

try {
  if (command === 'backup' && first) {
    const target = path.resolve(first);
    const manifest = createBackup({ dataDir, target, authDir });
    console.log(`Backup criado em ${target}: ${manifest.files.length} arquivo(s).`);
    console.log(`Fora do backup: ${manifest.excluded.whatsappSession} pasta(s) de sessão do WhatsApp, ${manifest.excluded.temporary} temporário(s).`);
    if (!mediaDir.startsWith(dataDir + path.sep)) console.warn(`Atenção: CRM_MEDIA_DIR (${mediaDir}) fica fora da pasta de dados e NÃO entrou neste backup.`);
  } else if (command === 'verify' && first) {
    const { manifest, problems } = verifyBackup(path.resolve(first));
    if (problems.length) fail(`Backup NÃO confere:\n${problems.map(p => `  ${p.path}: ${p.problem}`).join('\n')}`);
    console.log(`Backup confere: ${manifest.files.length} arquivo(s), criado em ${manifest.createdAt}.`);
  } else if (command === 'restore' && first && second) {
    const manifest = restoreBackup({ backupDir: path.resolve(first), dataDir: path.resolve(second) });
    console.log(`Restaurados ${manifest.files.length} arquivo(s) em ${path.resolve(second)}.`);
    console.log('Conecte o WhatsApp de novo pelo QR Code: a sessão não faz parte do backup.');
  } else {
    fail('Uso: data-backup.mjs backup <pasta> | verify <pasta> | restore <pasta-do-backup> <pasta-de-dados-vazia>');
  }
} catch (error) {
  if (error instanceof BackupError) fail(error.message);
  throw error;
}
