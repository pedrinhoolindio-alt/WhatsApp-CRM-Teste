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
  'Utils',
  'messages-media.js'
);

const patchMarker = "fetched.on('error', error => output.destroy(error))";

let source;
try {
  source = await fs.readFile(target, 'utf8');
} catch (error) {
  throw new Error(
    `Não foi possível localizar o arquivo do Baileys para aplicar a correção: ${target}. Reinstale as dependências antes de iniciar o CRM.`,
    { cause: error }
  );
}

if (source.includes(patchMarker)) {
  console.log('[Baileys][patch] Correção de erros no download de mídia já aplicada.');
  process.exit(0);
}

const targetStatement = /return fetched\\.pipe\\(output, \\{\\s*end:\\s*true\\s*\\}\\);?/g;
const matches = [...source.matchAll(targetStatement)];

if (matches.length !== 1) {
  throw new Error(
    `Não foi possível aplicar a correção do Baileys com segurança: esperava 1 ocorrência de fetched.pipe(output), encontrei ${matches.length}. Revise a versão instalada antes de continuar.`
  );
}

source = source.replace(
  targetStatement,
  `${patchMarker};\\n\\treturn fetched.pipe(output, { end: true });`
);

await fs.writeFile(target, source, 'utf8');
console.log('[Baileys][patch] Correção de propagação de erro do stream aplicada.');
