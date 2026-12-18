// Autenticação do CRM: acesso exclusivo do proprietário (Issue #51), sem Firebase.
//
// - A credencial vive só no servidor: CRM_OWNER_EMAIL, CRM_OWNER_NAME e o hash scrypt
//   CRM_OWNER_PASSWORD_HASH (gerado por `npm run owner:hash`).
// - Sessão: token aleatório de 32 bytes em cookie HttpOnly + SameSite=Strict (+ Secure em
//   produção), validade de 12 h. O servidor guarda só o hash do token, em memória:
//   reiniciar o servidor exige novo login. Um login novo encerra a sessão anterior.
// - Força bruta: depois de 5 erros da mesma origem, espera crescente com 429 para aquela
//   origem. Sem bloqueio global: terceiros não conseguem trancar o proprietário.
// - Verificação em duas etapas, OBRIGATÓRIA em produção (fora dela, opcional): com
//   CRM_OWNER_TOTP_SECRET definido,
//   o login exige também o código de 6 dígitos do app autenticador (src/totp.ts). Cada código
//   vale uma vez, também depois de reiniciar: o último passo aceito fica gravado em disco
//   (owner-totp.json na pasta de dados) antes de a sessão ser criada. Erros de código contam
//   no mesmo limite de tentativas.
// - Falha fechada: em produção o servidor não sobe sem credencial válida
//   (ver assertOwnerAuthForStartup). Nada aqui faz chamada de rede.
//
// F1.8 (ADR-002, seção 6, PR 3): login das contas de usuário (data/users.json), sem TOTP:
// - sessão de no máximo 8 h, encerrada após 30 min sem atividade; guarda a credentialVersion
//   e é recusada quando a conta muda (desativada, senha redefinida, permissões alteradas);
// - limite por conta (5 falhas em 15 min → espera de 1, 2, 4, 8 e no máximo 15 min) somado
//   ao limite por origem; o administrador geral pode desbloquear;
// - senha temporária: a sessão só serve para trocar a senha (POST /api/auth/change-password);
// - uma sessão por conta; login, saída e troca de senha vão para a auditoria;
// - até o PR 4 aplicar as permissões, uma sessão de usuário NÃO acessa dados do CRM: as rotas
//   protegidas respondem 403 e o Socket.IO recusa a conexão (falha fechada).
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { DEFAULT_COMPANY_ID } from './accounts/companies-store.js';
import { parseOwnerPasswordHash, verifyOwnerPassword, sameText, type OwnerPasswordHash } from './owner-credentials.js';
import { parseTotpSecret, totpStep as totpStepAt, verifyTotp } from './totp.js';
import type { UsersStore, PublicUser } from './accounts/users-store.js';
import { WeakPasswordError } from './accounts/password-policy.js';
import { AccountError } from './accounts/users-store.js';
import { AuditUnavailableError, type AuditLog, type AuditAction } from './ops/audit-log.js';

export type CrmRole = 'admin' | 'supervisor' | 'agent';
/**
 * Usuário da sessão. O proprietário tem só os cinco campos de sempre. Uma conta de usuário
 * leva também kind 'user', as permissões marcadas e se precisa trocar a senha. O papel
 * 'agent' é o mais restrito das regras antigas; até o PR 4 a conta nem chega a elas.
 */
export type CrmUser = {
  id: string; name: string; email: string; role: CrmRole; active: boolean;
  kind?: 'user'; permissions?: string[]; mustChangePassword?: boolean;
  /**
   * Empresa da conta (multiempresa). O proprietário não tem: é o administrador geral de todas
   * as empresas (src/accounts/companies-store.ts).
   */
  companyId?: string;
  /** Administrador da empresa (conta com role admin presa à própria empresa). */
  companyAdmin?: boolean;
};

/**
 * Administrador geral = o proprietário (ou o usuário da pré-visualização local). Só ele gere as
 * empresas e o que vale para o CRM inteiro. O administrador da empresa também tem role admin,
 * mas é uma conta (kind user) presa à própria empresa.
 */
export function isGeneralAdmin(user: Pick<CrmUser, 'role' | 'kind'> | null | undefined): boolean {
  return !!user && user.role === 'admin' && user.kind !== 'user';
}

type Env = Record<string, string | undefined>;
type OwnerConfig = { ok: true; user: CrmUser; password: OwnerPasswordHash; totp: Uint8Array | null } | { ok: false; problems: string[] };

export const OWNER_ID = 'owner';
const cookieName = 'conversacrm_session';
const sessionTtlMs = 12 * 60 * 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function readOwnerConfig(env: Env = process.env): OwnerConfig {
  const problems: string[] = [];
  const email = (env.CRM_OWNER_EMAIL ?? '').trim().toLowerCase();
  const name = (env.CRM_OWNER_NAME ?? '').trim().slice(0, 100) || 'Proprietário';
  const rawHash = (env.CRM_OWNER_PASSWORD_HASH ?? '').trim();
  if (!EMAIL.test(email)) problems.push('CRM_OWNER_EMAIL ausente ou inválido.');
  const password = rawHash ? parseOwnerPasswordHash(rawHash) : null;
  if (!rawHash) problems.push('CRM_OWNER_PASSWORD_HASH ausente (gere com `npm run owner:hash`).');
  else if (!password) problems.push('CRM_OWNER_PASSWORD_HASH em formato inválido (gere de novo com `npm run owner:hash`).');
  const rawTotp = (env.CRM_OWNER_TOTP_SECRET ?? '').trim();
  const totp = rawTotp ? parseTotpSecret(rawTotp) : null;
  // Segredo presente mas inválido é erro (não desliga a segunda etapa em silêncio).
  if (rawTotp && !totp) problems.push('CRM_OWNER_TOTP_SECRET em formato inválido (gere de novo com `npm run owner:totp`).');
  if (problems.length || !password) return { ok: false, problems };
  return { ok: true, user: { id: OWNER_ID, name, email, role: 'admin', active: true }, password, totp };
}

let ownerConfig: OwnerConfig = readOwnerConfig();

/**
 * Chamado na partida. Em produção, credencial ausente ou inválida impede o servidor de subir.
 * Fora de produção só avisa: o login responde 503 até a credencial ser configurada.
 */
export function assertOwnerAuthForStartup(env: Env = process.env, options: { totpStateFile?: string; now?: number } = {}): void {
  ownerConfig = readOwnerConfig(env);
  totpStateFile = options.totpStateFile ?? null;
  lastTotpStep = loadLastTotpStep(options.now ?? Date.now());
  if (ownerConfig.ok && !ownerConfig.totp && env.NODE_ENV === 'production') {
    // Decisão do Pedro (PR #56): em produção a verificação em duas etapas é obrigatória.
    ownerConfig = { ok: false, problems: ['CRM_OWNER_TOTP_SECRET ausente: a verificação em duas etapas é obrigatória em produção (gere com `npm run owner:totp`).'] };
  }
  if (ownerConfig.ok) return;
  const message = 'Acesso do proprietário não configurado: ' + ownerConfig.problems.join(' ');
  if (env.NODE_ENV === 'production') throw new Error(message);
  console.warn('[CRM Auth] ' + message + ' O login fica indisponível até configurar.');
}

// ---------------------------------------------------------------- contas de usuário

/** Tempo máximo da sessão de um usuário (ADR-002, seção 6). */
export const USER_SESSION_MAX_MS = 8 * 60 * 60 * 1000;
/** Sessão de usuário sem atividade por este tempo é encerrada. */
export const USER_SESSION_IDLE_MS = 30 * 60 * 1000;
/** Falhas por conta antes da espera; esperas crescentes e teto (ADR-002, seção 6). */
export const ACCOUNT_FREE_ATTEMPTS = 5;
const ACCOUNT_WAITS_MS = [60_000, 120_000, 240_000, 480_000, 900_000];
export const MAX_TRACKED_ACCOUNTS = 10_000;

type AccountsConfig = {
  users: UsersStore; audit: AuditLog; maxMs: number; idleMs: number;
  /** Empresa ativa? Sem a função, toda conta passa (uma empresa só). */
  companyActive?: (companyId: string) => boolean;
};
let accounts: AccountsConfig | null = null;

/**
 * Só aceita valores MAIS restritivos que o padrão (ADR-002, seção 6): o ambiente pode encurtar
 * a sessão (útil em testes), nunca alongar.
 */
function restrictive(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback;
}

/** Liga as contas de usuário ao login. Chamado uma vez na partida, depois de abrir o cadastro. */
export function configureUserAccounts(input: { users: UsersStore; audit: AuditLog; companyActive?: (companyId: string) => boolean }, env: Env = process.env): void {
  accounts = {
    ...input,
    maxMs: restrictive(env.CRM_USER_SESSION_MAX_MS, USER_SESSION_MAX_MS),
    idleMs: restrictive(env.CRM_USER_SESSION_IDLE_MS, USER_SESSION_IDLE_MS)
  };
}

function userFromAccount(account: PublicUser): CrmUser {
  return {
    id: account.id, name: account.name, email: account.email, role: account.companyAdmin ? 'admin' : 'agent', active: account.active,
    kind: 'user', permissions: [...account.permissions], mustChangePassword: account.mustChangePassword,
    companyId: account.companyId, ...(account.companyAdmin ? { companyAdmin: true } : {})
  };
}

/** Auditoria que não pode impedir a resposta (recusas, saída, login do proprietário). */
function auditNote(action: AuditAction, actor: { id: string; kind: 'admin' | 'user' }, targetId: string, result: 'ok' | 'denied', code?: string) {
  if (!accounts) return;
  accounts.audit.outcome(randomUUID(), { actor, action, target: { type: 'session', id: targetId }, result, ...(code ? { details: { code } } : {}) });
}

// ---------------------------------------------------------------- sessões em memória

/** companyId: empresa em uso pelo administrador geral (troca pelo seletor do topo). */
type OwnerSession = { kind: 'owner'; userId: string; expiresAt: number; companyId?: string };
type UserSession = { kind: 'user'; userId: string; credentialVersion: number; expiresAt: number; lastSeen: number };
const sessions = new Map<string, OwnerSession | UserSession>();
/** Passo TOTP do último código aceito: o mesmo código não entra duas vezes. */
let lastTotpStep = -1;
/** Onde o último passo aceito fica gravado, para valer também depois de reiniciar. */
let totpStateFile: string | null = null;

/**
 * Lê o último passo aceito. Se o registro não existir ou estiver ilegível (primeira
 * partida, pasta de dados perdida), não há como saber quais códigos da janela atual já
 * foram usados: recusa todos eles (passo atual + 1). O proprietário espera no máximo
 * ~1 minuto pelo próximo código; nunca se aceita um código possivelmente já usado.
 */
function loadLastTotpStep(now: number): number {
  const failSafe = totpStepAt(now) + 1;
  if (!totpStateFile) return failSafe;
  try {
    const stored = Number(JSON.parse(fs.readFileSync(totpStateFile, 'utf8'))?.lastStep);
    return Number.isSafeInteger(stored) && stored >= 0 ? stored : failSafe;
  } catch {
    return failSafe;
  }
}

/** Grava o passo aceito (arquivo temporário + rename, 0600). Lança se não conseguir. */
function persistLastTotpStep(step: number) {
  if (!totpStateFile) return;
  fs.mkdirSync(path.dirname(totpStateFile), { recursive: true, mode: 0o700 });
  const temp = totpStateFile + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ lastStep: step }), { mode: 0o600 });
  fs.renameSync(temp, totpStateFile);
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieToken(header = '') {
  const pair = header.split(';').map(v => v.trim()).find(v => v.startsWith(cookieName + '='));
  if (!pair) return '';
  try { return decodeURIComponent(pair.slice(cookieName.length + 1)); } catch { return ''; }
}

function buildCookieHeader(value: string, maxAgeSeconds: number) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${cookieName}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

/**
 * Sessão válida do token, ou null. `touch` marca atividade (pedido autenticado), o que
 * adia o fim por inatividade das sessões de usuário.
 */
function findSession(token: string, touch = false): CrmUser | null {
  if (!token || !ownerConfig.ok) return null;
  const hash = tokenHash(token);
  const session = sessions.get(hash);
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt <= now) { sessions.delete(hash); return null; }
  if (session.kind === 'owner') return session.userId === OWNER_ID ? { ...ownerConfig.user, companyId: session.companyId ?? DEFAULT_COMPANY_ID } : null;
  if (!accounts || now - session.lastSeen >= accounts.idleMs) { sessions.delete(hash); return null; }
  let account: PublicUser | null = null;
  try { account = accounts.users.get(session.userId); } catch { account = null; } // cadastro ilegível: falha fechada
  if (!account || !account.active || account.credentialVersion !== session.credentialVersion || !companyAllows(account)) {
    sessions.delete(hash);
    return null;
  }
  if (touch) session.lastSeen = now;
  return userFromAccount(account);
}

/** A empresa da conta está ativa? (empresa suspensa = ninguém dela entra). */
function companyAllows(account: PublicUser): boolean {
  if (!accounts?.companyActive) return true;
  try { return accounts.companyActive(account.companyId); } catch { return false; }
}

/**
 * Multiempresa: o administrador geral escolhe a empresa em uso; tudo o que ele vê e faz passa a
 * ser dessa empresa. Só vale para a sessão do proprietário. Devolve false sem sessão dele.
 */
export function setOwnerCompany(req: Request, companyId: string): boolean {
  const session = sessions.get(tokenHash(cookieToken(req.headers.cookie)));
  if (!session || session.kind !== 'owner') return false;
  session.companyId = companyId;
  return true;
}

/** Empresa cujos dados a pessoa vê (conta: a sua; administrador geral: a em uso). */
export function companyScopeOf(user: Pick<CrmUser, 'companyId'> | null | undefined): string {
  return user?.companyId || DEFAULT_COMPANY_ID;
}

/** Encerra todas as sessões de uma conta. Devolve quantas havia. */
export function revokeUserSessions(userId: string): number {
  let count = 0;
  for (const [hash, session] of sessions) {
    if (session.kind === 'user' && session.userId === userId) { sessions.delete(hash); count++; }
  }
  return count;
}

function startUserSession(account: PublicUser, now: number): string {
  revokeUserSessions(account.id); // uma sessão por conta
  const token = randomBytes(32).toString('base64url');
  sessions.set(tokenHash(token), {
    kind: 'user', userId: account.id, credentialVersion: account.credentialVersion,
    expiresAt: now + accounts!.maxMs, lastSeen: now
  });
  return token;
}

// ---------------------------------------------------------------- limite de tentativas
//
// Só por origem (IP; IPv6 agrupado por /64). NÃO existe bloqueio global: falhas de
// terceiros nunca impedem o login correto vindo de outra origem (revisão do PR #52).
// Contra tentativa distribuída, a defesa é a própria senha (mínimo 12 caracteres) com
// scrypt, que torna cada tentativa cara.

const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 15 * 60 * 1000;
const PER_ORIGIN_FREE_ATTEMPTS = 5;
/** Teto do mapa de origens. Acima disso saem as mais antigas, nunca o mapa inteiro. */
export const MAX_TRACKED_ORIGINS = 10_000;
type Counter = { failures: number; lastFailure: number; lockedUntil: number };
const perOrigin = new Map<string, Counter>();

function expired(counter: Counter, now: number) {
  return now - counter.lastFailure > FAILURE_WINDOW_MS && counter.lockedUntil <= now;
}

function registerFailure(key: string, now: number) {
  const previous = perOrigin.get(key);
  const counter = previous && !expired(previous, now) ? previous : { failures: 0, lastFailure: 0, lockedUntil: 0 };
  counter.failures += 1;
  counter.lastFailure = now;
  if (counter.failures >= PER_ORIGIN_FREE_ATTEMPTS) {
    counter.lockedUntil = now + Math.min(MAX_LOCK_MS, 30_000 * 2 ** Math.min(10, counter.failures - PER_ORIGIN_FREE_ATTEMPTS));
  }
  // Reinsere para manter a ordem do Map = da falha mais antiga para a mais recente.
  perOrigin.delete(key);
  perOrigin.set(key, counter);
  if (perOrigin.size > MAX_TRACKED_ORIGINS) {
    // A origem que acabou de errar nunca é a descartada (senão ela nunca chegaria ao bloqueio).
    // 1º: remove as origens mais antigas que NÃO estão bloqueadas. Assim, inundar o mapa
    //     com origens novas (1 erro cada) não apaga um bloqueio ativo.
    for (const [oldKey, oldCounter] of perOrigin) {
      if (perOrigin.size <= MAX_TRACKED_ORIGINS) break;
      if (oldKey !== key && oldCounter.lockedUntil <= now) perOrigin.delete(oldKey);
    }
    // 2º: teto rígido de memória. Se ainda passar (todas bloqueadas), descarta os bloqueios
    //     mais antigos. Para chegar aqui o atacante precisa de mais de 10.000 origens com 5
    //     tentativas erradas cada (mais de 50.000 scrypt); o descarte devolve 5 tentativas só
    //     àquela origem antiga e nunca bloqueia o proprietário.
    for (const oldKey of perOrigin.keys()) {
      if (perOrigin.size <= MAX_TRACKED_ORIGINS) break;
      if (oldKey !== key) perOrigin.delete(oldKey);
    }
  }
}

/**
 * Origem da requisição. Atrás de proxy, só use CRM_TRUST_PROXY (que alimenta req.ip) com
 * o número exato de proxies confiáveis: senão o X-Forwarded-For seria forjável.
 */
export function originKey(ip: string | undefined): string {
  const value = (ip || '').replace(/^::ffff:/, '');
  if (!value) return 'desconhecido';
  if (!value.includes(':')) return value;
  // IPv6: um cliente costuma controlar um /64 inteiro; agrupa pelos 4 primeiros blocos.
  const [head, tail = ''] = value.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const full = value.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return full.slice(0, 4).map(part => part.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

function clientKey(req: Request) {
  return originKey(req.ip || req.socket.remoteAddress);
}

function retryAfterSeconds(key: string, now: number): number {
  const counter = perOrigin.get(key);
  if (!counter || counter.lockedUntil <= now) return 0;
  return Math.ceil((counter.lockedUntil - now) / 1000);
}

// Limite por conta (só contas de usuário; o proprietário segue só com o limite por origem,
// para que ninguém consiga trancá-lo sabendo o e-mail). A chave é o e-mail normalizado, exista
// ou não a conta: a resposta 429 não revela quais e-mails têm conta. A espera é curta e
// crescente, nunca definitiva, e o administrador geral pode zerá-la.
const perAccount = new Map<string, Counter>();

function accountKey(email: string) { return email.trim().toLowerCase(); }

function registerAccountFailure(email: string, now: number) {
  const key = accountKey(email);
  if (!key) return;
  const previous = perAccount.get(key);
  const counter = previous && !expired(previous, now) ? previous : { failures: 0, lastFailure: 0, lockedUntil: 0 };
  counter.failures += 1;
  counter.lastFailure = now;
  if (counter.failures >= ACCOUNT_FREE_ATTEMPTS) {
    const wait = ACCOUNT_WAITS_MS[Math.min(ACCOUNT_WAITS_MS.length - 1, counter.failures - ACCOUNT_FREE_ATTEMPTS)];
    counter.lockedUntil = now + wait;
  }
  perAccount.delete(key);
  perAccount.set(key, counter);
  if (perAccount.size > MAX_TRACKED_ACCOUNTS) {
    for (const [oldKey, oldCounter] of perAccount) {
      if (perAccount.size <= MAX_TRACKED_ACCOUNTS) break;
      if (oldKey !== key && oldCounter.lockedUntil <= now) perAccount.delete(oldKey);
    }
    for (const oldKey of perAccount.keys()) {
      if (perAccount.size <= MAX_TRACKED_ACCOUNTS) break;
      if (oldKey !== key) perAccount.delete(oldKey);
    }
  }
}

function accountRetryAfterSeconds(email: string, now: number): number {
  const counter = perAccount.get(accountKey(email));
  if (!counter || counter.lockedUntil <= now) return 0;
  return Math.ceil((counter.lockedUntil - now) / 1000);
}

/** O administrador geral zera a espera de uma conta (ADR-002, seção 6). */
export function unlockAccount(email: string): boolean {
  return perAccount.delete(accountKey(email));
}

/** Só para testes. */
export function trackedOriginsForTests() { return perOrigin.size; }
export function recordAccountFailureForTests(email: string, now = Date.now()) { registerAccountFailure(email, now); }
export function accountRetryAfterForTests(email: string, now = Date.now()) { return accountRetryAfterSeconds(email, now); }
export function recordFailureForTests(ip: string, now = Date.now()) { registerFailure(originKey(ip), now); }
export function retryAfterForTests(ip: string, now = Date.now()) { return retryAfterSeconds(originKey(ip), now); }
export function resetAuthStateForTests() { sessions.clear(); perOrigin.clear(); perAccount.clear(); lastTotpStep = -1; totpStateFile = null; accounts = null; }

// ---------------------------------------------------------------- rotas

export async function authenticateRequest(req: Request, res: Response, next: NextFunction) {
  const user = findSession(cookieToken(req.headers.cookie), true);
  if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  // Senha temporária: a sessão só serve para trocar a senha (rotas /api/auth/*).
  if (user.kind === 'user' && user.mustChangePassword) {
    return res.status(403).json({ error: 'Troque a senha temporária para continuar.', code: 'password_change_required' });
  }
  // Contas de usuário seguem as caixas marcadas, conferidas em cada rota (PR 4).
  (req as Request & { crmUser: CrmUser }).crmUser = user;
  return next();
}

/** Socket.IO: sessão válida; conta com senha temporária ainda não conecta. */
export async function authenticateSocket(cookieHeader?: string): Promise<CrmUser | null> {
  const user = findSession(cookieToken(cookieHeader), true);
  return user && !(user.kind === 'user' && user.mustChangePassword) ? user : null;
}

/**
 * Reconfere a sessão de um socket já conectado SEM contar como atividade (senão um socket
 * aberto nunca deixaria a sessão expirar por inatividade). null = a sessão caiu: desconectar.
 * Devolve o usuário atualizado (nome, permissões) quando continua valendo.
 */
export function socketSessionUser(cookieHeader?: string): CrmUser | null {
  const user = findSession(cookieToken(cookieHeader), false);
  return user && !(user.kind === 'user' && user.mustChangePassword) ? user : null;
}

/** O administrador geral configurado (para listas de transferência), ou null. */
export function ownerUser(): CrmUser | null {
  return ownerConfig.ok ? ownerConfig.user : null;
}

export function currentUser(req: Request): CrmUser {
  return (req as Request & { crmUser: CrmUser }).crmUser;
}

export async function login(req: Request, res: Response) {
  if (!ownerConfig.ok) {
    return res.status(503).json({ error: 'Acesso do proprietário não configurado neste servidor. Defina CRM_OWNER_EMAIL e CRM_OWNER_PASSWORD_HASH (npm run owner:hash).' });
  }
  const now = Date.now();
  const key = clientKey(req);
  const wait = retryAfterSeconds(key, now);
  if (wait > 0) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({ error: `Muitas tentativas. Tente de novo em ${wait} segundos.` });
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const code = typeof req.body?.code === 'string' ? req.body.code : '';
  if (!sameText(email, ownerConfig.user.email)) return loginUserAccount(req, res, key, email, password, now);
  // O scrypt e o TOTP rodam sempre, para que e-mail, senha ou código errado levem o mesmo
  // tempo e a resposta não diga qual dos três falhou.
  const passwordOk = verifyOwnerPassword(password, ownerConfig.password);
  const emailOk = sameText(email, ownerConfig.user.email);
  const totpStep = ownerConfig.totp ? verifyTotp(code, ownerConfig.totp, now, lastTotpStep) : null;
  const totpOk = !ownerConfig.totp || totpStep !== null;
  if (!passwordOk || !emailOk || !totpOk) {
    registerFailure(key, now);
    console.warn('[CRM Auth] Tentativa de login recusada.');
    return res.status(401).json({ error: ownerConfig.totp ? 'E-mail, senha ou código inválidos.' : 'E-mail ou senha inválidos.' });
  }
  if (totpStep !== null) {
    // Grava ANTES de criar a sessão: se o disco falhar, o login não acontece, e o código
    // não pode ser reaproveitado depois de um reinício. Sem await entre conferir e gravar,
    // dois pedidos simultâneos com o mesmo código não passam os dois.
    try {
      persistLastTotpStep(totpStep);
    } catch {
      console.error('[CRM Auth] Não foi possível gravar o registro da verificação em duas etapas.');
      return res.status(503).json({ error: 'Não foi possível concluir o login agora. Tente de novo em instantes.' });
    }
    lastTotpStep = totpStep;
  }

  perOrigin.delete(key);
  // Uma sessão do proprietário por vez, como antes. As sessões dos usuários continuam.
  for (const [hash, session] of sessions) if (session.kind === 'owner') sessions.delete(hash);
  const token = randomBytes(32).toString('base64url');
  sessions.set(tokenHash(token), { kind: 'owner', userId: OWNER_ID, expiresAt: now + sessionTtlMs });
  res.setHeader('Set-Cookie', buildCookieHeader(token, sessionTtlMs / 1000));
  auditNote('auth.login', { id: OWNER_ID, kind: 'admin' }, OWNER_ID, 'ok');
  return res.json({ user: ownerConfig.user });
}

const INVALID_LOGIN = () => ownerConfig.ok && ownerConfig.totp ? 'E-mail, senha ou código inválidos.' : 'E-mail ou senha inválidos.';

/**
 * Login de uma conta de usuário (sem TOTP). Mesma mensagem de erro do proprietário, para não
 * revelar se o e-mail é de uma conta, se ela está desativada ou se a senha temporária venceu.
 */
function loginUserAccount(req: Request, res: Response, key: string, email: string, password: string, now: number) {
  const wait = accountRetryAfterSeconds(email, now);
  if (wait > 0) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({ error: `Muitas tentativas. Tente de novo em ${wait} segundos.` });
  }
  let account: PublicUser | null = null;
  try {
    account = accounts ? accounts.users.verifyPassword(email, password) : null;
  } catch {
    console.error('[CRM Auth] Cadastro de contas ilegível; login de usuários indisponível.');
    return res.status(503).json({ error: 'Não foi possível concluir o login agora. Tente de novo em instantes.' });
  }
  if (!account || !account.active || !companyAllows(account)) {
    registerFailure(key, now);
    registerAccountFailure(email, now);
    if (account) auditNote('auth.login', { id: account.id, kind: 'user' }, account.id, 'denied', account.active ? 'company_inactive' : 'inactive');
    console.warn('[CRM Auth] Tentativa de login recusada.');
    return res.status(401).json({ error: INVALID_LOGIN() });
  }
  // O aviso de novo login é obrigatório (ADR-002, seção 6): sem auditoria, sem sessão.
  let requestId: string;
  try {
    requestId = accounts!.audit.intent({ actor: { id: account.id, kind: 'user' }, action: 'auth.login', target: { type: 'session', id: account.id } });
  } catch (error) {
    if (error instanceof AuditUnavailableError) return res.status(503).json({ error: 'Não foi possível concluir o login agora. Tente de novo em instantes.' });
    throw error;
  }
  perOrigin.delete(key);
  perAccount.delete(accountKey(email));
  const token = startUserSession(account, now);
  accounts!.audit.outcome(requestId, {
    actor: { id: account.id, kind: 'user' }, action: 'auth.login', target: { type: 'session', id: account.id }, result: 'ok',
    details: { credentialVersion: account.credentialVersion, ...(account.mustChangePassword ? { code: 'password_change_required' } : {}) }
  });
  res.setHeader('Set-Cookie', buildCookieHeader(token, Math.floor(accounts!.maxMs / 1000)));
  return res.json({ user: userFromAccount(account), mustChangePassword: account.mustChangePassword });
}

/**
 * Troca de senha pelo próprio usuário: obrigatória depois da senha temporária, e disponível a
 * qualquer momento. Confere a senha atual (com os mesmos limites do login), aplica a política e
 * troca a sessão: a credentialVersion sobe, as outras sessões caem e esta recebe um token novo.
 */
export async function changePassword(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  const user = findSession(cookieToken(req.headers.cookie), true);
  if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  if (user.kind !== 'user' || !accounts) {
    return res.status(400).json({ error: 'A senha do administrador geral é definida no servidor (npm run owner:hash).' });
  }
  const now = Date.now();
  const key = clientKey(req);
  const wait = Math.max(retryAfterSeconds(key, now), accountRetryAfterSeconds(user.email, now));
  if (wait > 0) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({ error: `Muitas tentativas. Tente de novo em ${wait} segundos.` });
  }
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
  const actor = { id: user.id, kind: 'user' as const };
  const stored = accounts.users.get(user.id);
  if (stored && accounts.users.temporaryPasswordExpired(stored)) {
    return res.status(403).json({ error: 'Sua senha temporária venceu. Peça uma nova ao administrador.', code: 'temporary_password_expired' });
  }
  if (!accounts.users.checkCurrentPassword(user.id, currentPassword)) {
    registerFailure(key, now);
    registerAccountFailure(user.email, now);
    auditNote('auth.password_change', actor, user.id, 'denied', 'wrong_password');
    return res.status(401).json({ error: 'Senha atual incorreta.' });
  }
  if (newPassword === currentPassword) return res.status(400).json({ error: 'A nova senha precisa ser diferente da atual.' });
  let requestId: string;
  try {
    requestId = accounts.audit.intent({ actor, action: 'auth.password_change', target: { type: 'session', id: user.id } });
  } catch {
    return res.status(503).json({ error: 'Não foi possível trocar a senha agora. Tente de novo em instantes.' });
  }
  let account: PublicUser;
  try {
    account = accounts.users.changePassword(user.id, newPassword);
  } catch (error) {
    const code = error instanceof WeakPasswordError ? 'weak_password' : error instanceof AccountError ? error.code : 'error';
    accounts.audit.outcome(requestId, { actor, action: 'auth.password_change', target: { type: 'session', id: user.id }, result: 'error', details: { code } });
    if (error instanceof WeakPasswordError) return res.status(400).json({ error: error.message });
    if (error instanceof AccountError && error.code === 'busy') return res.status(503).json({ error: error.message });
    console.error('[CRM Auth] Falha ao trocar a senha.');
    return res.status(500).json({ error: 'Não foi possível trocar a senha. Tente de novo.' });
  }
  perAccount.delete(accountKey(user.email));
  const token = startUserSession(account, now);
  accounts.audit.outcome(requestId, {
    actor, action: 'auth.password_change', target: { type: 'session', id: user.id }, result: 'ok',
    details: { credentialVersion: account.credentialVersion }
  });
  res.setHeader('Set-Cookie', buildCookieHeader(token, Math.floor(accounts.maxMs / 1000)));
  return res.json({ user: userFromAccount(account) });
}

export type ReauthResult = { ok: true } | { ok: false; status: 401 | 429 | 503; error: string; retryAfter?: number };

/**
 * F1.8 (ADR-002, seção 2): o proprietário confirma de novo a senha e o código do autenticador
 * antes de operações sensíveis de conta. Mesmo limite de tentativas do login (por origem) e
 * o mesmo registro anti-repetição do código: um código usado no login não serve aqui, nem o
 * contrário. Não cria nem derruba sessão.
 */
export function verifyOwnerReauth(req: Request): ReauthResult {
  if (!ownerConfig.ok) return { ok: false, status: 503, error: 'Acesso do proprietário não configurado neste servidor.' };
  const now = Date.now();
  const key = clientKey(req);
  const wait = retryAfterSeconds(key, now);
  if (wait > 0) return { ok: false, status: 429, error: `Muitas tentativas. Tente de novo em ${wait} segundos.`, retryAfter: wait };
  const password = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
  const code = typeof req.body?.confirmCode === 'string' ? req.body.confirmCode : '';
  // Pedido sem nenhuma confirmação não é um palpite de senha: responde 401 sem contar no limite.
  if (!password && !code) return { ok: false, status: 401, error: ownerConfig.totp ? 'Confirme sua senha e o código do autenticador.' : 'Confirme sua senha.' };
  const passwordOk = verifyOwnerPassword(password, ownerConfig.password);
  const totpStep = ownerConfig.totp ? verifyTotp(code, ownerConfig.totp, now, lastTotpStep) : null;
  const totpOk = !ownerConfig.totp || totpStep !== null;
  if (!passwordOk || !totpOk) {
    registerFailure(key, now);
    return { ok: false, status: 401, error: ownerConfig.totp ? 'Senha ou código de confirmação inválidos.' : 'Senha de confirmação inválida.' };
  }
  if (totpStep !== null) {
    try {
      persistLastTotpStep(totpStep);
    } catch {
      console.error('[CRM Auth] Não foi possível gravar o registro da verificação em duas etapas.');
      return { ok: false, status: 503, error: 'Não foi possível confirmar agora. Tente de novo em instantes.' };
    }
    lastTotpStep = totpStep;
  }
  return { ok: true };
}

/**
 * Confirmação de identidade antes de operações sensíveis de conta: o proprietário confirma senha
 * + código (verifyOwnerReauth); o administrador da empresa confirma a própria senha, com o mesmo
 * limite de tentativas do login.
 */
export function verifyAdminReauth(req: Request): ReauthResult {
  const user = currentUser(req);
  if (!user || user.kind !== 'user') return verifyOwnerReauth(req);
  if (!accounts) return { ok: false, status: 503, error: 'Cadastro de contas indisponível.' };
  const now = Date.now();
  const key = clientKey(req);
  const wait = Math.max(retryAfterSeconds(key, now), accountRetryAfterSeconds(user.email, now));
  if (wait > 0) return { ok: false, status: 429, error: `Muitas tentativas. Tente de novo em ${wait} segundos.`, retryAfter: wait };
  const password = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
  if (!password) return { ok: false, status: 401, error: 'Confirme sua senha.' };
  if (!accounts.users.checkCurrentPassword(user.id, password)) {
    registerFailure(key, now);
    registerAccountFailure(user.email, now);
    return { ok: false, status: 401, error: 'Senha de confirmação inválida.' };
  }
  return { ok: true };
}

/** Público: diz à tela de login se deve pedir o código. Não revela mais nada. */
export async function authOptions(_req: Request, res: Response) {
  return res.json({ totp: ownerConfig.ok && ownerConfig.totp !== null });
}

export async function logout(req: Request, res: Response) {
  const token = cookieToken(req.headers.cookie);
  if (token) {
    const session = sessions.get(tokenHash(token));
    sessions.delete(tokenHash(token));
    if (session) auditNote('auth.logout', { id: session.userId, kind: session.kind === 'owner' ? 'admin' : 'user' }, session.userId, 'ok');
  }
  res.setHeader('Set-Cookie', buildCookieHeader('', 0));
  return res.json({ ok: true });
}

export async function whoAmI(req: Request, res: Response) {
  const user = findSession(cookieToken(req.headers.cookie), true);
  return user ? res.json({ user }) : res.status(401).json({ user: null });
}

export async function createUser(_req: Request, res: Response) {
  return res.status(410).json({ error: 'Cadastro de usuários desativado: nesta fase o acesso é exclusivo do proprietário.' });
}
