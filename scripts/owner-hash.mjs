// Gera o valor de CRM_OWNER_PASSWORD_HASH a partir da senha do proprietário.
// A senha é lida do teclado (sem eco) ou da entrada padrão; nunca de argumento de
// linha de comando, para não ficar no histórico do terminal. Nada é gravado em disco.
//
// Uso: npm run owner:hash
import readline from 'node:readline';
import { hashOwnerPassword, MIN_OWNER_PASSWORD_LENGTH } from '../src/owner-credentials.ts';

async function readHidden(prompt) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (text) => { if (text.includes(prompt)) process.stdout.write(prompt); };
  const answer = await new Promise(resolve => rl.question(prompt, resolve));
  rl.close();
  process.stdout.write('\n');
  return answer;
}

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, '');
}

let password;
if (process.stdin.isTTY) {
  password = await readHidden(`Senha do proprietário (mín. ${MIN_OWNER_PASSWORD_LENGTH} caracteres): `);
  const again = await readHidden('Repita a senha: ');
  if (password !== again) { console.error('As senhas não conferem.'); process.exit(1); }
} else {
  password = await readStdin();
}

try {
  const hash = hashOwnerPassword(password);
  console.log('\nCole este valor no segredo CRM_OWNER_PASSWORD_HASH (Codespaces ou hospedagem):\n');
  console.log(hash);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
