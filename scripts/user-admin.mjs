// F1.8 (ADR-002): gestão das contas de atendente pelo terminal do servidor. Só quem tem
// acesso ao servidor (o administrador geral) roda isto. Grava em CRM_DATA_DIR/users.json
// (padrão ./data) com a mesma trava e as mesmas regras do servidor; pode rodar com o CRM
// ligado. As contas ainda NÃO entram no CRM: o login de atendentes vem no PR seguinte.
//
// Uso:
//   npm run user:add -- --email pessoa@exemplo.com --name "Nome" --modelo atendente
//   npm run user:add -- --email ... --name ... --permissoes queue.view,queue.claim,reports.view
//   npm run user:admin -- listar
//   npm run user:admin -- redefinir-senha <id>
//   npm run user:admin -- desativar <id>
//   npm run user:admin -- reativar <id>
//
// A senha temporária aparece uma única vez neste terminal, vale 24 horas e precisa ser
// trocada no primeiro acesso. Ela não é gravada em lugar nenhum.
import path from 'node:path';
import { UsersStore, AccountError } from '../src/accounts/users-store.ts';
import { PERMISSION_TEMPLATES, PERMISSION_LABELS, InvalidPermissionsError } from '../src/domain/access-contract.ts';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const dataDir = path.resolve(process.env.CRM_DATA_DIR || path.join(root, 'data'));
const ownerEmail = (process.env.CRM_OWNER_EMAIL || '').trim().toLowerCase();

function fail(message) {
  console.error(message);
  process.exit(1);
}

function option(args, name) {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : undefined;
}

function show(user) {
  const state = user.active ? 'ativa' : 'DESATIVADA';
  const temp = user.mustChangePassword ? `, senha temporária até ${user.tempPasswordExpiresAt}` : '';
  console.log(`${user.id}  ${user.email}  ${user.name}  (${state}${temp})`);
  for (const p of user.permissions) console.log(`    [x] ${PERMISSION_LABELS[p]} (${p})`);
}

if (!ownerEmail) fail('Defina CRM_OWNER_EMAIL (o e-mail do administrador geral) antes de gerir contas.');

const [command, ...args] = process.argv.slice(2);
try {
  const store = new UsersStore(path.join(dataDir, 'users.json'), { ownerEmail });
  switch (command) {
    case 'adicionar': {
      const modelo = option(args, 'modelo');
      const lista = option(args, 'permissoes');
      if (!!modelo === !!lista) fail('Informe --modelo (atendente ou supervisor) ou --permissoes (lista separada por vírgula).');
      let permissions;
      if (modelo) {
        permissions = PERMISSION_TEMPLATES[modelo];
        if (!permissions) fail('Modelo desconhecido. Use atendente ou supervisor.');
      } else permissions = lista.split(',').map(s => s.trim()).filter(Boolean);
      const { user, temporaryPassword } = store.create({ email: option(args, 'email'), name: option(args, 'name') ?? option(args, 'nome'), permissions: [...permissions] });
      console.log('Conta criada:');
      show(user);
      console.log(`\nSenha temporária (mostrada só agora, vale 24 horas): ${temporaryPassword}`);
      console.log('Entregue pessoalmente ou por um canal seguro. No primeiro acesso a pessoa troca a senha.');
      break;
    }
    case 'listar': {
      const users = store.list();
      if (!users.length) console.log('Nenhuma conta cadastrada.');
      for (const user of users) show(user);
      console.log(`\n${users.length} de 20 contas.`);
      break;
    }
    case 'redefinir-senha': {
      const { user, temporaryPassword } = store.resetPassword(args[0]);
      show(user);
      console.log(`\nNova senha temporária (mostrada só agora, vale 24 horas): ${temporaryPassword}`);
      break;
    }
    case 'desativar':
    case 'reativar': {
      show(store.setActive(args[0], command === 'reativar'));
      break;
    }
    default:
      fail('Comandos: adicionar, listar, redefinir-senha <id>, desativar <id>, reativar <id>.');
  }
} catch (error) {
  if (error instanceof AccountError || error instanceof InvalidPermissionsError) fail(error.message);
  if (error && error.name === 'LocalStoreReadError') fail(error.message);
  throw error;
}
