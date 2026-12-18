// F1.8 (ADR-002, seção 5): contas dos usuários em data/users.json.
//
// - Só o administrador geral (o proprietário, configurado pelo ambiente) gere contas; ele
//   não fica neste arquivo e nenhuma conta daqui pode ter o e-mail dele.
// - Falha fechada: arquivo ilegível, corrompido ou fora do schema impede o uso das contas.
// - Gravação atômica com fsync, permissões 0600, schema versionado, no máximo 20 contas.
// - Toda alteração acontece sob uma trava exclusiva (users.json.lock) e parte do conteúdo
//   atual do disco, para que a CLI e o servidor nunca sobrescrevam a alteração do outro.
// - Desativar, reativar, redefinir a senha ou mudar permissões incrementa a
//   credentialVersion, o que derruba as sessões antigas (PR de login).
// - Sem TOTP para atendentes (decisão do Pedro, 08/12): só senha forte (password-policy.ts).
import fs from 'node:fs';
import { randomBytes, randomInt } from 'node:crypto';
import { hashOwnerPassword, parseOwnerPasswordHash, verifyOwnerPassword } from '../owner-credentials.js';
import { normalizePermissions, RETIRED_PERMISSIONS, type Permission } from '../domain/access-contract.js';
import { readJsonStore, writeJsonAtomically, LocalStoreReadError } from '../crm/stores.js';
import { assertStrongPassword } from './password-policy.js';
import { DEFAULT_COMPANY_ID, isCompanyId } from './companies-store.js';

export const USERS_FILE_VERSION = 1;
/** Contas por empresa. */
export const MAX_USERS = 20;
/** Teto do arquivo inteiro (todas as empresas). */
export const MAX_USERS_TOTAL = 500;
export const TEMP_PASSWORD_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 80;
const MAX_EMAIL_LENGTH = 254;
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 60_000;

export type StoredUser = {
  id: string;
  email: string;
  name: string;
  /** Empresa da conta (multiempresa). Contas antigas, sem o campo, são da empresa 1. */
  companyId: string;
  /**
   * Administrador da empresa: gere as contas e as configurações SÓ da própria empresa (números,
   * equipe, textos, menu, base da IA). Não vê outras empresas nem o que é do CRM inteiro
   * (empresas, auditoria, diagnóstico, horário e limites dos alertas). Contas antigas: false.
   */
  companyAdmin: boolean;
  permissions: Permission[];
  active: boolean;
  passwordHash: string;
  /** Senha temporária: precisa ser trocada no primeiro login e expira. */
  mustChangePassword: boolean;
  tempPasswordExpiresAt: string | null;
  credentialVersion: number;
  createdAt: string;
  updatedAt: string;
};

/** O que pode sair do servidor: nunca o hash. */
export type PublicUser = Omit<StoredUser, 'passwordHash'>;

export class AccountError extends Error {
  constructor(readonly code: 'invalid' | 'duplicate' | 'owner_email' | 'limit' | 'not_found' | 'busy', message: string) {
    super(message);
    this.name = 'AccountError';
  }
}

type UsersFile = { version: number; users: StoredUser[] };

const ID_PATTERN = /^u_[0-9a-f]{16}$/;
const EMAIL_PATTERN = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw new AccountError('invalid', 'Informe um e-mail válido.');
  const email = value.trim().toLowerCase();
  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) throw new AccountError('invalid', 'Informe um e-mail válido.');
  return email;
}

export function normalizeName(value: unknown): string {
  if (typeof value !== 'string') throw new AccountError('invalid', 'Informe o nome.');
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name || name.length > MAX_NAME_LENGTH || CONTROL.test(name)) throw new AccountError('invalid', `Informe um nome com até ${MAX_NAME_LENGTH} caracteres.`);
  return name;
}

const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** Senha temporária de 16 caracteres sem letras ambíguas; mostrada uma única vez. */
export function generateTemporaryPassword(): string {
  for (;;) {
    let out = '';
    for (let i = 0; i < 16; i++) out += TEMP_ALPHABET[randomInt(TEMP_ALPHABET.length)];
    try {
      return assertStrongPassword(out);
    } catch {
      // Muito raro (repetição/sequência por acaso): sorteia de novo.
    }
  }
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

/** Valida um registro lido do disco. Qualquer desvio torna o arquivo inválido (falha fechada). */
function validStoredUser(value: any): StoredUser | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  // Conta gravada antes das empresas não tem companyId: pertence à empresa 1.
  if (!('companyId' in value)) value = { ...value, companyId: DEFAULT_COMPANY_ID };
  // Conta gravada antes do administrador da empresa: é conta comum.
  if (!('companyAdmin' in value)) value = { ...value, companyAdmin: false };
  if (typeof value.companyAdmin !== 'boolean') return null;
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'active,companyAdmin,companyId,createdAt,credentialVersion,email,id,mustChangePassword,name,passwordHash,permissions,tempPasswordExpiresAt,updatedAt') return null;
  if (!isCompanyId(value.companyId)) return null;
  if (typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) return null;
  try {
    if (normalizeEmail(value.email) !== value.email) return null;
    if (normalizeName(value.name) !== value.name) return null;
    if (!Array.isArray(value.permissions)) return null;
    // Caixa retirada do catálogo (ex.: reports.view) é descartada, não invalida o arquivo.
    const kept = value.permissions.filter((code: unknown) => !RETIRED_PERMISSIONS.includes(code as string));
    const permissions = normalizePermissions(kept);
    if (permissions.join(',') !== kept.join(',')) return null;
    value = { ...value, permissions };
  } catch {
    return null;
  }
  if (typeof value.active !== 'boolean' || typeof value.mustChangePassword !== 'boolean') return null;
  if (typeof value.passwordHash !== 'string' || !parseOwnerPasswordHash(value.passwordHash)) return null;
  if (!Number.isSafeInteger(value.credentialVersion) || value.credentialVersion < 1) return null;
  if (!isIsoDate(value.createdAt) || !isIsoDate(value.updatedAt)) return null;
  if (value.tempPasswordExpiresAt !== null && !isIsoDate(value.tempPasswordExpiresAt)) return null;
  if (value.mustChangePassword !== (value.tempPasswordExpiresAt !== null)) return null;
  return value as StoredUser;
}

export function parseUsersFile(raw: unknown, file: string, ownerEmail: string): StoredUser[] {
  const data = raw as UsersFile;
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== USERS_FILE_VERSION || !Array.isArray(data.users)) {
    throw new LocalStoreReadError(file, 'corrompido');
  }
  if (data.users.length > MAX_USERS_TOTAL) throw new LocalStoreReadError(file, 'corrompido');
  const ids = new Set<string>();
  const emails = new Set<string>();
  const users: StoredUser[] = [];
  for (const item of data.users) {
    const user = validStoredUser(item);
    if (!user || ids.has(user.id) || emails.has(user.email) || (ownerEmail && user.email === ownerEmail)) throw new LocalStoreReadError(file, 'corrompido');
    ids.add(user.id);
    emails.add(user.email);
    users.push(user);
  }
  return users;
}

export function toPublicUser(user: StoredUser): PublicUser {
  const { passwordHash: _hidden, ...rest } = user;
  return { ...rest, permissions: [...rest.permissions] };
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type UsersStoreOptions = { ownerEmail: string; now?: () => Date };

export class UsersStore {
  private users: StoredUser[] = [];
  private stamp = '';
  private readonly ownerEmail: string;
  private readonly now: () => Date;

  constructor(readonly file: string, options: UsersStoreOptions) {
    this.ownerEmail = String(options.ownerEmail ?? '').trim().toLowerCase();
    this.now = options.now ?? (() => new Date());
    this.reload();
  }

  private fileStamp(): string {
    try {
      const stat = fs.statSync(this.file);
      return `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
      throw new LocalStoreReadError(this.file, 'não pôde ser lido');
    }
  }

  /** Relê o disco. Lança LocalStoreReadError se o arquivo estiver inválido. */
  reload(): void {
    const stamp = this.fileStamp();
    const raw = readJsonStore(this.file);
    this.users = raw === null ? [] : parseUsersFile(raw, this.file, this.ownerEmail);
    this.stamp = stamp;
  }

  /** Relê só se o arquivo mudou (por exemplo, pela CLI). */
  private fresh(): StoredUser[] {
    if (this.fileStamp() !== this.stamp) this.reload();
    return this.users;
  }

  /** Todas as contas, ou só as de uma empresa. */
  list(companyId?: string): PublicUser[] {
    return this.fresh().filter(u => !companyId || u.companyId === companyId).map(toPublicUser);
  }

  get(id: string): PublicUser | null {
    const user = this.fresh().find(u => u.id === id);
    return user ? toPublicUser(user) : null;
  }

  count(companyId?: string): number {
    return this.fresh().filter(u => !companyId || u.companyId === companyId).length;
  }

  /**
   * Confere e-mail e senha. Sempre roda o scrypt, mesmo sem conta, para não revelar pelo tempo
   * se o e-mail existe. Senha temporária vencida (agora >= tempPasswordExpiresAt) é recusada
   * com o mesmo null, sem revelar a causa.
   *
   * Contrato para o PR de login: null = credencial inválida. Uma conta devolvida aqui NÃO
   * basta para criar sessão: o login ainda precisa recusar `active: false` e, com
   * `mustChangePassword: true`, só permitir a troca de senha (ADR-002, seção 6).
   */
  verifyPassword(email: string, password: string): PublicUser | null {
    let normalized = '';
    try { normalized = normalizeEmail(email); } catch {}
    const user = this.fresh().find(u => u.email === normalized);
    const hash = parseOwnerPasswordHash(user?.passwordHash ?? dummyHash())!;
    const ok = verifyOwnerPassword(password, hash);
    if (!ok || !user) return null;
    if (user.mustChangePassword && this.now().getTime() >= Date.parse(user.tempPasswordExpiresAt!)) return null;
    return toPublicUser(user);
  }

  /** Senha temporária vencida? (para o login mostrar "peça uma nova senha ao administrador"). */
  temporaryPasswordExpired(user: PublicUser): boolean {
    return user.mustChangePassword && this.now().getTime() >= Date.parse(user.tempPasswordExpiresAt!);
  }

  private withLock<T>(work: () => T): T {
    const lock = this.file + '.lock';
    const deadline = Date.now() + LOCK_WAIT_MS;
    let fd: number | undefined;
    for (;;) {
      try {
        fd = fs.openSync(lock, 'wx', 0o600);
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (this.lockIsStale(lock)) {
          try { fs.rmSync(lock, { force: true }); } catch {}
          continue;
        }
        if (Date.now() > deadline) throw new AccountError('busy', 'O cadastro está sendo alterado em outro lugar. Tente de novo em instantes.');
        sleepSync(25);
      }
    }
    try {
      return work();
    } finally {
      try { fs.closeSync(fd!); } catch {}
      try { fs.rmSync(lock, { force: true }); } catch {}
    }
  }

  private lockIsStale(lock: string): boolean {
    try {
      const info = JSON.parse(fs.readFileSync(lock, 'utf8'));
      if (Number.isInteger(info?.pid) && !processAlive(info.pid)) return true;
      return Number.isFinite(info?.at) && Date.now() - info.at > LOCK_STALE_MS;
    } catch {
      // Trava sem conteúdo legível: só é velha se o arquivo for antigo.
      try { return Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS; } catch { return false; }
    }
  }

  /** Lê o disco sob a trava, aplica a alteração numa cópia e só troca a memória após gravar. */
  private mutate<T>(change: (users: StoredUser[]) => T): T {
    return this.withLock(() => {
      const raw = readJsonStore(this.file);
      const current = raw === null ? [] : parseUsersFile(raw, this.file, this.ownerEmail);
      const next = current.map(u => ({ ...u, permissions: [...u.permissions] }));
      const result = change(next);
      writeJsonAtomically(this.file, { version: USERS_FILE_VERSION, users: next } satisfies UsersFile);
      this.users = next;
      this.stamp = this.fileStamp();
      return result;
    });
  }

  private find(users: StoredUser[], id: string): StoredUser {
    const user = users.find(u => u.id === id);
    if (!user) throw new AccountError('not_found', 'Conta não encontrada.');
    return user;
  }

  private touch(user: StoredUser, bumpCredentials: boolean) {
    user.updatedAt = this.now().toISOString();
    if (bumpCredentials) user.credentialVersion += 1;
  }

  /** Cria a conta com senha temporária. A senha volta uma única vez e não é gravada. */
  create(input: { email: unknown; name: unknown; permissions: unknown; companyId?: unknown; companyAdmin?: unknown }): { user: PublicUser; temporaryPassword: string } {
    if (input.companyAdmin !== undefined && typeof input.companyAdmin !== 'boolean') throw new AccountError('invalid', 'Informe se a conta administra a empresa.');
    const companyAdmin = input.companyAdmin === true;
    const companyId = input.companyId === undefined || input.companyId === null || input.companyId === '' ? DEFAULT_COMPANY_ID : input.companyId;
    if (!isCompanyId(companyId)) throw new AccountError('invalid', 'Escolha a empresa da conta.');
    const email = normalizeEmail(input.email);
    const name = normalizeName(input.name);
    const permissions = normalizePermissions(input.permissions);
    if (this.ownerEmail && email === this.ownerEmail) throw new AccountError('owner_email', 'Esse e-mail é do administrador geral.');
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = hashOwnerPassword(temporaryPassword);
    return this.mutate(users => {
      if (users.length >= MAX_USERS_TOTAL) throw new AccountError('limit', `O limite é de ${MAX_USERS_TOTAL} contas no CRM.`);
      if (users.filter(u => u.companyId === companyId).length >= MAX_USERS) throw new AccountError('limit', `O limite é de ${MAX_USERS} contas por empresa.`);
      if (users.some(u => u.email === email)) throw new AccountError('duplicate', 'Já existe uma conta com esse e-mail.');
      let id: string;
      do id = 'u_' + randomBytes(8).toString('hex'); while (users.some(u => u.id === id));
      const now = this.now();
      const user: StoredUser = {
        id, email, name, companyId, companyAdmin, permissions, active: true, passwordHash,
        mustChangePassword: true,
        tempPasswordExpiresAt: new Date(now.getTime() + TEMP_PASSWORD_TTL_MS).toISOString(),
        credentialVersion: 1,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString()
      };
      users.push(user);
      return { user: toPublicUser(user), temporaryPassword };
    });
  }

  rename(id: string, name: unknown): PublicUser {
    const clean = normalizeName(name);
    return this.mutate(users => {
      const user = this.find(users, id);
      user.name = clean;
      this.touch(user, false);
      return toPublicUser(user);
    });
  }

  /** Devolve também a lista anterior, para a auditoria registrar antes e depois. */
  setPermissions(id: string, permissions: unknown): { user: PublicUser; before: Permission[] } {
    const clean = normalizePermissions(permissions);
    return this.mutate(users => {
      const user = this.find(users, id);
      const before = [...user.permissions];
      user.permissions = clean;
      this.touch(user, true);
      return { user: toPublicUser(user), before };
    });
  }

  /** Liga ou desliga o administrador da empresa. Muda o acesso: as sessões da conta caem. */
  setCompanyAdmin(id: string, companyAdmin: boolean): PublicUser {
    if (typeof companyAdmin !== 'boolean') throw new AccountError('invalid', 'Informe se a conta administra a empresa.');
    return this.mutate(users => {
      const user = this.find(users, id);
      user.companyAdmin = companyAdmin;
      this.touch(user, true);
      return toPublicUser(user);
    });
  }

  setActive(id: string, active: boolean): PublicUser {
    if (typeof active !== 'boolean') throw new AccountError('invalid', 'Informe se a conta fica ativa.');
    return this.mutate(users => {
      const user = this.find(users, id);
      user.active = active;
      this.touch(user, true);
      return toPublicUser(user);
    });
  }

  /** Nova senha temporária (24 h, troca obrigatória). Derruba as sessões da conta. */
  resetPassword(id: string): { user: PublicUser; temporaryPassword: string } {
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = hashOwnerPassword(temporaryPassword);
    return this.mutate(users => {
      const user = this.find(users, id);
      user.passwordHash = passwordHash;
      user.mustChangePassword = true;
      user.tempPasswordExpiresAt = new Date(this.now().getTime() + TEMP_PASSWORD_TTL_MS).toISOString();
      this.touch(user, true);
      return { user: toPublicUser(user), temporaryPassword };
    });
  }

  /**
   * Troca de senha pelo próprio usuário (PR 3). Quem chama já conferiu a senha atual. A nova
   * passa pela política (password-policy.ts), encerra a senha temporária e incrementa a
   * credentialVersion, o que derruba as outras sessões da conta.
   */
  changePassword(id: string, newPassword: string): PublicUser {
    const current = this.get(id);
    if (!current) throw new AccountError('not_found', 'Conta não encontrada.');
    assertStrongPassword(newPassword, { email: current.email, name: current.name });
    const passwordHash = hashOwnerPassword(newPassword);
    return this.mutate(users => {
      const user = this.find(users, id);
      user.passwordHash = passwordHash;
      user.mustChangePassword = false;
      user.tempPasswordExpiresAt = null;
      this.touch(user, true);
      return toPublicUser(user);
    });
  }

  /** A senha informada é a atual desta conta? (mesmas regras de verifyPassword). */
  checkCurrentPassword(id: string, password: string): boolean {
    const user = this.fresh().find(u => u.id === id);
    // verifyPassword roda o scrypt mesmo sem conta, então o tempo não muda.
    const checked = this.verifyPassword(user?.email ?? '', password);
    return !!user && checked?.id === id;
  }
}

// Hash de uma senha que ninguém conhece, para igualar o tempo quando o e-mail não existe.
let dummy: string | undefined;
function dummyHash(): string {
  return (dummy ??= hashOwnerPassword(randomBytes(24).toString('base64url')));
}
