import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

export type CrmRole = 'admin' | 'supervisor' | 'agent';
export type CrmUser = { id: string; name: string; email: string; role: CrmRole; active: boolean };
type UserRecord = CrmUser & { passwordHash: string; salt: string; createdAt: string };
type SessionRecord = { tokenHash: string; userId: string; expiresAt: number };
type Store = { users: UserRecord[]; sessions: SessionRecord[] };

const storePath = path.resolve(process.cwd(), 'data', 'crm-auth.json');
const cookieName = 'conversacrm_session';
const sessionTtlMs = 12 * 60 * 60 * 1000;
let store: Store;

function loadStore(): Store {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8')) as Store;
    return { users: Array.isArray(parsed.users) ? parsed.users : [], sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [] };
  } catch { return { users: [], sessions: [] }; }
}
function saveStore() {
  const temp = storePath + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(temp, storePath);
}
function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString('hex');
}
function safeEqual(a: string, b: string) {
  const left = Buffer.from(a, 'hex'); const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex'); }
function cookieToken(header = '') {
  const pair = header.split(';').map(v => v.trim()).find(v => v.startsWith(cookieName + '='));
  return pair ? decodeURIComponent(pair.slice(cookieName.length + 1)) : '';
}
function publicUser(user: UserRecord): CrmUser {
  return { id: user.id, name: user.name, email: user.email, role: user.role, active: user.active };
}
function findSession(token: string): CrmUser | null {
  if (!token) return null;
  const hash = tokenHash(token); const now = Date.now();
  store.sessions = store.sessions.filter(s => s.expiresAt > now);
  const session = store.sessions.find(s => safeEqual(s.tokenHash, hash));
  const user = session && store.users.find(u => u.id === session.userId && u.active);
  return user ? publicUser(user) : null;
}

store = loadStore();
if (!store.users.length && process.env.CRM_ADMIN_EMAIL && process.env.CRM_ADMIN_PASSWORD) {
  const password = process.env.CRM_ADMIN_PASSWORD;
  if (password.length >= 12) {
    const salt = randomBytes(16).toString('hex');
    store.users.push({ id: randomBytes(16).toString('hex'), name: process.env.CRM_ADMIN_NAME || 'Administrador', email: process.env.CRM_ADMIN_EMAIL.trim().toLowerCase(), role: 'admin', active: true, salt, passwordHash: hashPassword(password, salt), createdAt: new Date().toISOString() });
    saveStore();
    console.log('[CRM Auth] Administrador inicial criado via variáveis de ambiente.');
  } else console.error('[CRM Auth] CRM_ADMIN_PASSWORD precisa ter pelo menos 12 caracteres.');
}

export function authenticateRequest(req: Request, res: Response, next: NextFunction) {
  const user = findSession(cookieToken(req.headers.cookie));
  if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  (req as Request & { crmUser: CrmUser }).crmUser = user;
  next();
}
export function authenticateSocket(cookieHeader?: string): CrmUser | null {
  return findSession(cookieToken(cookieHeader));
}
export function currentUser(req: Request): CrmUser {
  return (req as Request & { crmUser: CrmUser }).crmUser;
}
export function login(req: Request, res: Response) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = store.users.find(u => u.email === email && u.active);
  if (!user || !safeEqual(user.passwordHash, hashPassword(password, user.salt))) return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  const token = randomBytes(32).toString('base64url');
  store.sessions = store.sessions.filter(s => s.userId !== user.id && s.expiresAt > Date.now());
  store.sessions.push({ tokenHash: tokenHash(token), userId: user.id, expiresAt: Date.now() + sessionTtlMs });
  saveStore();
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', cookieName + '=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200' + secure);
  return res.json({ user: publicUser(user) });
}
export function logout(req: Request, res: Response) {
  const token = cookieToken(req.headers.cookie);
  if (token) store.sessions = store.sessions.filter(s => !safeEqual(s.tokenHash, tokenHash(token)));
  saveStore();
  res.setHeader('Set-Cookie', cookieName + '=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
  return res.json({ ok: true });
}
export function whoAmI(req: Request, res: Response) {
  const user = findSession(cookieToken(req.headers.cookie));
  return user ? res.json({ user }) : res.status(401).json({ user: null });
}


export function listUsers(req: Request, res: Response) {
  const actor = currentUser(req);
  if (actor.role === 'agent') return res.status(403).json({ error: 'Apenas supervisores e administradores podem consultar a equipe.' });
  return res.json({ users: store.users.filter(user => user.active && user.role === 'agent').map(publicUser) });
}
export function createUser(req: Request, res: Response) {
  const actor = currentUser(req);
  if (actor.role !== 'admin') return res.status(403).json({ error: 'Apenas administradores podem gerenciar usuários.' });
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = req.body?.role;
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Informe nome e e-mail válidos.' });
  if (password.length < 12) return res.status(400).json({ error: 'A senha precisa ter pelo menos 12 caracteres.' });
  if (!['admin', 'supervisor', 'agent'].includes(role)) return res.status(400).json({ error: 'Perfil inválido.' });
  if (store.users.some(user => user.email === email)) return res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
  const salt = randomBytes(16).toString('hex');
  const user: UserRecord = { id: randomBytes(16).toString('hex'), name, email, role, active: true, salt, passwordHash: hashPassword(password, salt), createdAt: new Date().toISOString() };
  store.users.push(user); saveStore();
  return res.status(201).json({ user: publicUser(user) });
}

export function activeUserById(id: string): CrmUser | null {
  const user = store.users.find(item => item.id === id && item.active);
  return user ? publicUser(user) : null;
}
