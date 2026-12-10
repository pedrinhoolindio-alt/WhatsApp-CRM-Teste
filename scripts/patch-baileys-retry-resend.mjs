import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(
  projectRoot,
  'node_modules',
  '@whiskeysockets',
  'baileys',
  'lib',
  'Socket',
  'messages-send.js'
);

const patchMarker = 'CRM_BAILEYS_RETRY_SINGLE_ENCRYPTION_PATCH';

let source;
try {
  source = await fs.readFile(target, 'utf8');
} catch (error) {
  throw new Error(
    `Não foi possível localizar o arquivo de retry do Baileys: ${target}. Reinstale as dependências antes de iniciar o CRM.`,
    { cause: error }
  );
}

if (source.includes(patchMarker)) {
  console.log('[Baileys][patch] Correção de retry 1:1/grupo já aplicada.');
  process.exit(0);
}

// Baileys 7.0.0-rc14 adiciona o participante do retry ao fan-out normal.
// O bloco dedicado de retry também o criptografa, causando duas criptografias
// e a rejeição smax-invalid (479). Removemos o fan-out duplicado.
const participantBlock =
  /if \(participant\) \{\s*if \(!isGroup && !isStatus\) \{\s*additionalAttributes = \{ \.\.\.additionalAttributes, device_fanout: 'false' \};?\s*\}\s*const \{ user, device \} = jidDecode\(participant\.jid\);?\s*devices\.push\(\{\s*user,\s*device,\s*jid: participant\.jid\s*\}\);?\s*\}/g;
const participantMatches = [...source.matchAll(participantBlock)];

if (participantMatches.length !== 1) {
  throw new Error(
    `Patch de retry do Baileys não aplicado: esperava 1 bloco de participante, encontrei ${participantMatches.length}. A versão instalada pode ter mudado; interrompendo para evitar patch incorreto.`
  );
}

source = source.replace(
  participantBlock,
  `/* ${patchMarker}: retry participant is encrypted only by the dedicated retry path */
if (participant && !isGroup && !isStatus) {
  additionalAttributes = { ...additionalAttributes, device_fanout: 'false' };
}`
);

// A validação de sessão antes existia implicitamente no fan-out removido.
// Reintroduzimos a validação imediatamente antes da criptografia dedicada.
const retryEncryptCall =
  /(const \{ type, ciphertext: encryptedContent \} = await signalRepository\.encryptMessage\(\{)/g;
const encryptMatches = [...source.matchAll(retryEncryptCall)];

if (encryptMatches.length !== 1) {
  throw new Error(
    `Patch de retry do Baileys não aplicado: esperava 1 chamada de criptografia dedicada, encontrei ${encryptMatches.length}. A versão instalada pode ter mudado; interrompendo para evitar patch incorreto.`
  );
}

source = source.replace(
  retryEncryptCall,
  'await assertSessions([participant.jid]);\n\t\t\t\t$1'
);

await fs.writeFile(target, source, 'utf8');
console.log('[Baileys][patch] Correção de retry 1:1 e grupos aplicada.');
