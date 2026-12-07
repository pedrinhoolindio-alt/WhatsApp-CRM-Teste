// Autenticação do CRM: acesso exclusivo do proprietário (Issue #51), sem Firebase.
//
// - A credencial vive só no servidor: CRM_OWNER_EMAIL, CRM_OWNER_NAME e o hash scrypt
//   CRM_OWNER_PASSWORD_HASH (gerado por `npm run owner:hash`).
// - Sessão: token aleatório de 32 bytes em cookie HttpOnly + SameSite=Strict (+ Secure em
//   produção), validade de 12 h. O servidor guarda só o hash do token, em memória:
//   reiniciar o servidor exige novo login. Um login novo encerra a sessão anterior.
// - Força bruta: depois de 5 erros por IP (ou 20 no total), espera crescente com 429.
// - Falha fechada: em produção o servidor não sobe sem credencial válida
//   (ver assertOwnerAuthForStartup). Nada aqui faz chamada de rede.
import { randomBytes, createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { parseOwnerPasswordHash, verifyOwnerPassword, sameText, type OwnerPasswordHash } from './owner-credentials.js';

export type CrmRole = 'admin' | 'supervisor' | 'agent';
export type CrmUser = { id: string; name: string; email: string; role: CrmRole; active: boolean };

type Env = Record<string, string | undefined>;
type OwnerConfig = { ok: true; user: CrmUser; password: OwnerPasswordHash } | { ok: false; problems: string[] };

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
  if (problems.length || !password) return { ok: false, problems };
  return { ok: true, user: { id: OWNER_ID, name, email, role: 'admin', active: true }, password };
}

let ownerConfig: OwnerConfig = readOwnerConfig();

/**
 * Chamado na partida. Em produção, credencial ausente ou inválida impede o servidor de subir.
 * Fora de produção só avisa: o login responde 503 até a credencial ser configurada.
 */
export function assertOwnerAuthForStartup(env: Env = process.env): void {
  ownerConfig = readOwnerConfig(env);
  if (ownerConfig.ok) return;
  const message = 'Acesso do proprietário não configurado: ' + ownerConfig.problems.join(' ');
  if (env.NODE_ENV === 'production') throw new Error(message);
  console.warn('[CRM Auth] ' + message + ' O login fica indisponível até configurar.');
}

// ---------------------------------------------------------------- sessões em memória

const sessions = new Map<string, { userId: string; expiresAt: number }>();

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

function findSession(token: string): CrmUser | null {
  if (!token || !ownerConfig.ok) return null;
  const hash = tokenHash(token);
  const session = sessions.get(hash);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) { sessions.delete(hash); return null; }
  return session.userId === OWNER_ID ? ownerConfig.user : null;
}

// ---------------------------------------------------------------- limite de tentativas

const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 15 * 60 * 1000;
const PER_IP_FREE_ATTEMPTS = 5;
const GLOBAL_FREE_ATTEMPTS = 20;
type Counter = { failures: number; lastFailure: number; lockedUntil: number };
const perIp = new Map<string, Counter>();
const globalCounter: Counter = { failures: 0, lastFailure: 0, lockedUntil: 0 };

function fresh(counter: Counter, now: number) {
  if (counter.failures && now - counter.lastFailure > FAILURE_WINDOW_MS) {
    counter.failures = 0; counter.lockedUntil = 0;
  }
  return counter;
}

function registerFailure(counter: Counter, freeAttempts: number, now: number) {
  counter.failures += 1;
  counter.lastFailure = now;
  if (counter.failures >= freeAttempts) {
    counter.lockedUntil = now + Math.min(MAX_LOCK_MS, 30_000 * 2 ** (counter.failures - freeAttempts));
  }
}

function clientKey(req: Request) {
  return req.ip || req.socket.remoteAddress || 'desconhecido';
}

function retryAfterSeconds(req: Request, now: number): number {
  const ip = perIp.get(clientKey(req));
  const until = Math.max(ip ? fresh(ip, now).lockedUntil : 0, fresh(globalCounter, now).lockedUntil);
  return until > now ? Math.ceil((until - now) / 1000) : 0;
}

/** Só para testes: zera sessões e contadores. */
export function resetAuthStateForTests() {
  sessions.clear(); perIp.clear();
  Object.assign(globalCounter, { failures: 0, lastFailure: 0, lockedUntil: 0 });
}

// ---------------------------------------------------------------- rotas

export async function authenticateRequest(req: Request, res: Response, next: NextFunction) {
  const user = findSession(cookieToken(req.headers.cookie));
  if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  (req as Request & { crmUser: CrmUser }).crmUser = user;
  return next();
}

export async function authenticateSocket(cookieHeader?: string): Promise<CrmUser | null> {
  return findSession(cookieToken(cookieHeader));
}

export function currentUser(req: Request): CrmUser {
  return (req as Request & { crmUser: CrmUser }).crmUser;
}

export async function login(req: Request, res: Response) {
  if (!ownerConfig.ok) {
    return res.status(503).json({ error: 'Acesso do proprietário não configurado neste servidor. Defina CRM_OWNER_EMAIL e CRM_OWNER_PASSWORD_HASH (npm run owner:hash).' });
  }
  const now = Date.now();
  const wait = retryAfterSeconds(req, now);
  if (wait > 0) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({ error: `Muitas tentativas. Tente de novo em ${wait} segundos.` });
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  // O scrypt roda sempre, para que e-mail errado e senha errada levem o mesmo tempo.
  const passwordOk = verifyOwnerPassword(password, ownerConfig.password);
  const emailOk = sameText(email, ownerConfig.user.email);
  if (!passwordOk || !emailOk) {
    const key = clientKey(req);
    const counter = perIp.get(key) ?? { failures: 0, lastFailure: 0, lockedUntil: 0 };
    if (perIp.size > 10_000 && !perIp.has(key)) perIp.clear();
    perIp.set(key, fresh(counter, now));
    registerFailure(counter, PER_IP_FREE_ATTEMPTS, now);
    registerFailure(fresh(globalCounter, now), GLOBAL_FREE_ATTEMPTS, now);
    console.warn('[CRM Auth] Tentativa de login recusada.');
    return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  }

  perIp.delete(clientKey(req));
  sessions.clear(); // uma sessão por vez, como antes
  const token = randomBytes(32).toString('base64url');
  sessions.set(tokenHash(token), { userId: OWNER_ID, expiresAt: now + sessionTtlMs });
  res.setHeader('Set-Cookie', buildCookieHeader(token, sessionTtlMs / 1000));
  return res.json({ user: ownerConfig.user });
}

export async function logout(req: Request, res: Response) {
  const token = cookieToken(req.headers.cookie);
  if (token) sessions.delete(tokenHash(token));
  res.setHeader('Set-Cookie', buildCookieHeader('', 0));
  return res.json({ ok: true });
}

export async function whoAmI(req: Request, res: Response) {
  const user = findSession(cookieToken(req.headers.cookie));
  return user ? res.json({ user }) : res.status(401).json({ user: null });
}

/** Lista de atendentes para transferência. Com acesso exclusivo do proprietário, não há atendentes. */
export async function listUsers(req: Request, res: Response) {
  if (currentUser(req).role === 'agent') {
    return res.status(403).json({ error: 'Apenas supervisores e administradores podem consultar a equipe.' });
  }
  return res.json({ users: [] });
}

export async function createUser(_req: Request, res: Response) {
  return res.status(410).json({ error: 'Cadastro de usuários desativado: nesta fase o acesso é exclusivo do proprietário.' });
}

/** Atendente ativo com este id. Sem equipe nesta fase, só o proprietário existe. */
export async function activeUserById(id: string): Promise<CrmUser | null> {
  return ownerConfig.ok && id === OWNER_ID ? ownerConfig.user : null;
}
