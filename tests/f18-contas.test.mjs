// F1.8 — PR 2a do plano do ADR-002: contas em data/users.json (store + CLI). As contas ainda
// não entram no CRM; aqui se testa o arquivo, as regras e a trava. Dados fictícios.
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { UsersStore, AccountError, MAX_USERS, MAX_USERS_TOTAL, TEMP_PASSWORD_TTL_MS, generateTemporaryPassword, normalizeEmail } from '../src/accounts/users-store.ts';
import { assertStrongPassword, WeakPasswordError } from '../src/accounts/password-policy.ts';
import { dataDirFromScriptUrl } from '../src/accounts/cli-paths.ts';
import { PERMISSION_TEMPLATES, InvalidPermissionsError } from '../src/domain/access-contract.ts';

const OWNER = 'dono@exemplo.com';
let dir, file;
const open = (opts = {}) => new UsersStore(file, { ownerEmail: OWNER, ...opts });
const atendente = () => [...PERMISSION_TEMPLATES.atendente];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-f18-contas-'));
  file = path.join(dir, 'users.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('política de senha', () => {
  test('aceita senha forte', () => {
    assert.equal(assertStrongPassword('Cavalo-Bateria-Grampo-7'), 'Cavalo-Bateria-Grampo-7');
  });

  test('recusa curta, comum, sequência, repetição e pouca variedade', () => {
    for (const bad of ['curta123', 'senha1234567', 'Password1234', 'qwertyuiop12', '123456789012', 'abcdefghijkl', 'abcabcabcabc', 'aaaaaaaaaaaa', 'ababab121212', '  espaco-forte-9']) {
      assert.throws(() => assertStrongPassword(bad), WeakPasswordError, bad);
    }
    assert.throws(() => assertStrongPassword(undefined), WeakPasswordError);
    assert.throws(() => assertStrongPassword('x'.repeat(300)), WeakPasswordError);
  });

  test('recusa senha com o e-mail ou o nome da pessoa', () => {
    assert.throws(() => assertStrongPassword('Mariana-Forte-2026', { name: 'Mariana Souza' }), /nome/);
    assert.throws(() => assertStrongPassword('xx-joaosilva-77Q', { email: 'joaosilva@exemplo.com' }), /e-mail/);
  });

  test('senha temporária passa na política e tem 16 caracteres sem ambíguos', () => {
    for (let i = 0; i < 50; i++) {
      const temp = generateTemporaryPassword();
      assert.equal(temp.length, 16);
      assert.doesNotMatch(temp, /[0O1lI]/);
      assertStrongPassword(temp);
    }
  });
});

describe('cadastro', () => {
  test('arquivo ausente = nenhuma conta; criar grava 0600 sem a senha', () => {
    const store = open();
    assert.deepEqual(store.list(), []);
    const { user, temporaryPassword } = store.create({ email: ' Ana@Exemplo.com ', name: '  Ana   Lima ', permissions: atendente() });
    assert.match(user.id, /^u_[0-9a-f]{16}$/);
    assert.equal(user.email, 'ana@exemplo.com');
    assert.equal(user.name, 'Ana Lima');
    assert.deepEqual(user.permissions, ['queue.view', 'queue.claim']);
    assert.equal(user.active, true);
    assert.equal(user.mustChangePassword, true);
    assert.equal(user.credentialVersion, 1);
    assert.equal('passwordHash' in user, false, 'hash nunca sai do store');
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes(temporaryPassword), 'senha temporária não é gravada');
    assert.match(JSON.parse(raw).users[0].passwordHash, /^scrypt:/);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(!fs.existsSync(file + '.lock'), 'trava liberada');
  });

  test('senha temporária vale 24 h e confere; senha errada não', () => {
    const now = new Date('2026-12-08T20:00:00.000Z');
    const store = open({ now: () => now });
    const { user, temporaryPassword } = store.create({ email: 'b@exemplo.com', name: 'B', permissions: [] });
    assert.equal(Date.parse(user.tempPasswordExpiresAt) - now.getTime(), TEMP_PASSWORD_TTL_MS);
    assert.equal(store.verifyPassword('B@exemplo.com', temporaryPassword)?.id, user.id);
    assert.equal(store.verifyPassword('b@exemplo.com', temporaryPassword + 'x'), null);
    assert.equal(store.verifyPassword('ninguem@exemplo.com', temporaryPassword), null);
    assert.equal(store.verifyPassword('', ''), null);
  });

  test('senha temporária vencida é recusada: antes vale, no instante e depois não', () => {
    let now = new Date('2026-12-08T20:00:00.000Z');
    const store = open({ now: () => now });
    const { user, temporaryPassword } = store.create({ email: 'venc@exemplo.com', name: 'V', permissions: [] });
    const expires = Date.parse(user.tempPasswordExpiresAt);
    now = new Date(expires - 1);
    assert.equal(store.verifyPassword('venc@exemplo.com', temporaryPassword)?.id, user.id);
    assert.equal(store.temporaryPasswordExpired(store.get(user.id)), false);
    now = new Date(expires);
    assert.equal(store.verifyPassword('venc@exemplo.com', temporaryPassword), null);
    assert.equal(store.temporaryPasswordExpired(store.get(user.id)), true);
    now = new Date(expires + 60_000);
    assert.equal(store.verifyPassword('venc@exemplo.com', temporaryPassword), null);
    // Nova senha temporária volta a valer por 24 h a partir de agora.
    const { temporaryPassword: fresh } = store.resetPassword(user.id);
    assert.equal(store.verifyPassword('venc@exemplo.com', fresh)?.id, user.id);
    assert.equal(store.verifyPassword('venc@exemplo.com', temporaryPassword), null, 'a antiga deixa de valer');
  });

  test('recusa e-mail do administrador, repetido, inválido e permissões inválidas', () => {
    const store = open();
    store.create({ email: 'c@exemplo.com', name: 'C', permissions: [] });
    assert.throws(() => store.create({ email: 'DONO@exemplo.com', name: 'X', permissions: [] }), e => e instanceof AccountError && e.code === 'owner_email');
    assert.throws(() => store.create({ email: 'C@EXEMPLO.COM', name: 'X', permissions: [] }), e => e.code === 'duplicate');
    for (const email of ['', 'sem-arroba', 'a@b', 'a b@c.com', 1, null]) {
      assert.throws(() => store.create({ email, name: 'X', permissions: [] }), e => e.code === 'invalid', String(email));
    }
    assert.throws(() => store.create({ email: 'd@exemplo.com', name: '', permissions: [] }), e => e.code === 'invalid');
    assert.throws(() => store.create({ email: 'd@exemplo.com', name: 'a\u0000b', permissions: [] }), e => e.code === 'invalid');
    assert.throws(() => store.create({ email: 'd@exemplo.com', name: 'D', permissions: ['queue.claim'] }), InvalidPermissionsError);
    assert.throws(() => store.create({ email: 'd@exemplo.com', name: 'D', permissions: ['accounts.manage'] }), InvalidPermissionsError);
    assert.equal(store.count(), 1, 'nada gravado nas recusas');
  });

  test(`limite de ${MAX_USERS} contas`, () => {
    const store = open();
    for (let i = 0; i < MAX_USERS; i++) store.create({ email: `p${i}@exemplo.com`, name: `P${i}`, permissions: [] });
    assert.throws(() => store.create({ email: 'mais@exemplo.com', name: 'Mais', permissions: [] }), e => e.code === 'limit');
    assert.equal(store.count(), MAX_USERS);
  });
});

describe('alterações e credentialVersion', () => {
  test('permissões, desativar, reativar e nova senha incrementam a versão; renomear não', () => {
    const store = open();
    const { user } = store.create({ email: 'e@exemplo.com', name: 'E', permissions: atendente() });
    const { user: p, before } = store.setPermissions(user.id, ['alerts.view_all']);
    assert.deepEqual(before, ['queue.view', 'queue.claim']);
    assert.deepEqual(p.permissions, ['alerts.view_all']);
    assert.equal(p.credentialVersion, 2);
    assert.equal(store.setActive(user.id, false).credentialVersion, 3);
    assert.equal(store.get(user.id).active, false);
    assert.equal(store.setActive(user.id, true).credentialVersion, 4);
    const renamed = store.rename(user.id, 'Eva');
    assert.equal(renamed.name, 'Eva');
    assert.equal(renamed.credentialVersion, 4);
    const { user: reset, temporaryPassword } = store.resetPassword(user.id);
    assert.equal(reset.credentialVersion, 5);
    assert.equal(reset.mustChangePassword, true);
    assert.equal(store.verifyPassword('e@exemplo.com', temporaryPassword)?.id, user.id);
  });

  test('conta inexistente e valores inválidos', () => {
    const store = open();
    assert.throws(() => store.setActive('u_0000000000000000', false), e => e.code === 'not_found');
    assert.throws(() => store.resetPassword('qualquer'), e => e.code === 'not_found');
    const { user } = store.create({ email: 'f@exemplo.com', name: 'F', permissions: [] });
    assert.throws(() => store.setActive(user.id, 'sim'), e => e.code === 'invalid');
    assert.throws(() => store.setPermissions(user.id, 'queue.view'), InvalidPermissionsError);
  });

  test('falha ao gravar não altera a memória nem o disco', () => {
    const store = open();
    const { user } = store.create({ email: 'g@exemplo.com', name: 'G', permissions: [] });
    const before = fs.readFileSync(file, 'utf8');
    fs.mkdirSync(file + '.tmp'); // o rename do arquivo temporário passa a falhar
    assert.throws(() => store.setActive(user.id, false));
    fs.rmSync(file + '.tmp', { recursive: true });
    assert.equal(store.get(user.id).active, true);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.ok(!fs.existsSync(file + '.lock'));
  });
});

describe('falha fechada na leitura', () => {
  const valid = () => {
    fs.rmSync(file, { force: true });
    open().create({ email: 'h@exemplo.com', name: 'H', permissions: atendente() });
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  };
  const corrupt = (mutate) => {
    const data = valid();
    mutate(data);
    fs.writeFileSync(file, JSON.stringify(data));
    assert.throws(() => open(), { name: 'LocalStoreReadError' });
  };

  test('JSON quebrado ou raiz errada', () => {
    fs.writeFileSync(file, '{"version":1,"users":[');
    assert.throws(() => open(), { name: 'LocalStoreReadError' });
    for (const raw of ['[]', '{"users":[]}', '{"version":2,"users":[]}', '{"version":1,"users":{}}']) {
      fs.writeFileSync(file, raw);
      assert.throws(() => open(), { name: 'LocalStoreReadError' }, raw);
    }
  });

  test('registro fora do schema', () => {
    corrupt(d => { d.users[0].role = 'admin'; });
    corrupt(d => { delete d.users[0].active; });
    corrupt(d => { d.users[0].permissions = ['accounts.manage']; });
    corrupt(d => { d.users[0].permissions = ['queue.claim']; });
    corrupt(d => { d.users[0].passwordHash = 'texto-puro'; });
    corrupt(d => { d.users[0].credentialVersion = 0; });
    corrupt(d => { d.users[0].email = 'H@exemplo.com'; });
    corrupt(d => { d.users[0].email = OWNER; });
    corrupt(d => { d.users[0].mustChangePassword = false; });
    corrupt(d => { d.users[0].id = '../x'; });
    corrupt(d => { d.users.push({ ...d.users[0] }); });
    corrupt(d => { d.users[0].companyId = '../outra'; });
    corrupt(d => { d.users = Array.from({ length: MAX_USERS_TOTAL + 1 }, (_, i) => ({ ...d.users[0], id: 'u_' + String(i).padStart(16, '0'), email: `x${i}@exemplo.com` })); });
  });

  test('conta gravada com a caixa retirada Ver relatórios: abre sem ela e regrava limpo', () => {
    const data = valid();
    data.users[0].permissions = ['queue.view', 'queue.claim', 'contacts.edit', 'reports.view', 'alerts.view_all'];
    fs.writeFileSync(file, JSON.stringify(data));
    const store = open();
    const [user] = store.list();
    assert.deepEqual(user.permissions, ['queue.view', 'queue.claim', 'contacts.edit', 'alerts.view_all']);
    store.rename(user.id, 'H Dois');
    assert.ok(!fs.readFileSync(file, 'utf8').includes('reports.view'));
    // Um código retirado no meio de uma lista fora de ordem continua sendo desvio do schema.
    corrupt(d => { d.users[0].permissions = ['queue.claim', 'reports.view', 'queue.view']; });
  });

  test('arquivo trocado por fora com erro é percebido na leitura seguinte', () => {
    const store = open();
    store.create({ email: 'i@exemplo.com', name: 'I', permissions: [] });
    fs.writeFileSync(file, 'lixo');
    assert.throws(() => store.list(), { name: 'LocalStoreReadError' });
  });
});

describe('trava e escritores concorrentes', () => {
  test('alteração feita por outro processo aparece e não é sobrescrita', () => {
    const server = open();
    const { user } = server.create({ email: 'j@exemplo.com', name: 'J', permissions: [] });
    const cli = open(); // outro "processo"
    cli.create({ email: 'k@exemplo.com', name: 'K', permissions: [] });
    server.setActive(user.id, false); // parte do disco, não da memória antiga
    assert.deepEqual(open().list().map(u => u.email).sort(), ['j@exemplo.com', 'k@exemplo.com']);
    assert.equal(server.list().length, 2);
  });

  test('trava de processo vivo bloqueia; trava de processo morto é descartada', async () => {
    const store = open();
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)']);
    try {
      fs.writeFileSync(file + '.lock', JSON.stringify({ pid: sleeper.pid, at: Date.now() }));
      const started = Date.now();
      assert.throws(() => store.create({ email: 'l@exemplo.com', name: 'L', permissions: [] }), e => e.code === 'busy');
      assert.ok(Date.now() - started >= 2500, 'esperou antes de desistir');
    } finally {
      sleeper.kill();
      await new Promise(resolve => sleeper.once('exit', resolve));
    }
    store.create({ email: 'l@exemplo.com', name: 'L', permissions: [] });
    assert.equal(store.count(), 1);
    assert.ok(!fs.existsSync(file + '.lock'));
  });
});

describe('CLI (npm run user:add / user:admin)', () => {
  test('diretório de dados a partir da URL do script, inclusive Windows com espaço', () => {
    assert.equal(dataDirFromScriptUrl('file:///C:/Meus%20Projetos/crm%20teste/scripts/user-admin.mjs', {}, true), 'C:\\Meus Projetos\\crm teste\\data');
    assert.equal(dataDirFromScriptUrl('file:///C:/Meus%20Projetos/crm/scripts/user-admin.mjs', { CRM_DATA_DIR: 'D:\\dados crm' }, true), 'D:\\dados crm');
    assert.equal(dataDirFromScriptUrl('file:///home/pedro/meu%20crm/scripts/user-admin.mjs', {}, false), '/home/pedro/meu crm/data');
    assert.equal(dataDirFromScriptUrl('file:///srv/crm/scripts/user-admin.mjs', { CRM_DATA_DIR: '/var/crm' }, false), '/var/crm');
  });

  const run = (...args) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/user-admin.mjs', ...args], {
    encoding: 'utf8',
    env: { ...process.env, CRM_DATA_DIR: dir, CRM_OWNER_EMAIL: OWNER }
  });

  test('adicionar, listar, desativar, reativar, redefinir senha', () => {
    const add = run('adicionar', '--email', 'm@exemplo.com', '--name', 'Maria Teste', '--modelo', 'atendente');
    assert.equal(add.status, 0, add.stderr);
    const temp = add.stdout.match(/vale 24 horas\): (\S+)/)[1];
    assert.equal(open().verifyPassword('m@exemplo.com', temp)?.name, 'Maria Teste');
    const id = add.stdout.match(/(u_[0-9a-f]{16})/)[1];
    const list = run('listar');
    assert.match(list.stdout, /Ver a fila de espera/);
    assert.match(list.stdout, /1 de 20 contas/);
    assert.ok(!list.stdout.includes('scrypt'));
    assert.equal(run('desativar', id).status, 0);
    assert.equal(open().get(id).active, false);
    assert.equal(run('reativar', id).status, 0);
    const reset = run('redefinir-senha', id);
    assert.equal(reset.status, 0);
    assert.notEqual(reset.stdout.match(/vale 24 horas\): (\S+)/)[1], temp);
  });

  test('erros saem com código 1 e sem pilha', () => {
    const dup = () => run('adicionar', '--email', 'n@exemplo.com', '--name', 'N', '--permissoes', 'queue.view');
    assert.equal(dup().status, 0);
    const again = dup();
    assert.equal(again.status, 1);
    assert.match(again.stderr, /Já existe uma conta/);
    assert.doesNotMatch(again.stderr, /at .*\.ts/);
    assert.equal(run('adicionar', '--email', 'o@exemplo.com', '--name', 'O', '--permissoes', 'queue.claim').status, 1);
    assert.equal(run('adicionar', '--email', 'o@exemplo.com', '--name', 'O').status, 1);
    assert.equal(run('desativar', 'u_0000000000000000').status, 1);
    const noOwner = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/user-admin.mjs', 'listar'], { encoding: 'utf8', env: { ...process.env, CRM_DATA_DIR: dir, CRM_OWNER_EMAIL: '' } });
    assert.equal(noOwner.status, 1);
    assert.match(noOwner.stderr, /CRM_OWNER_EMAIL/);
  });
});

test('normalizeEmail', () => {
  assert.equal(normalizeEmail('  A@B.COM '), 'a@b.com');
});
