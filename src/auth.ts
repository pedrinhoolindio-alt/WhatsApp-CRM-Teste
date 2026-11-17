import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { initializeApp, getApps, cert, type AppOptions, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore, type CollectionReference } from 'firebase-admin/firestore';
import type { Request, Response, NextFunction } from 'express';

export type CrmRole = 'admin' | 'supervisor' | 'agent';
export type CrmUser = { id: string; name: string; email: string; role: CrmRole; active: boolean };
type UserRecord = CrmUser & { passwordHash: string; salt: string; createdAt: string };
type SessionRecord = { tokenHash: string; userId: string; expiresAt: number; createdAt?: string };
type LegacyStore = { users?: unknown[]; sessions?: unknown[] };
type FirebaseAppletConfig = { projectId?: string; firestoreDatabaseId?: string };

const USERS_COLLECTION = 'crm_users';
const SESSIONS_COLLECTION = 'crm_sessions';
const legacyStorePath = path.resolve(process.cwd(), 'data', 'crm-auth.json');
const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const cookieName = 'conversacrm_session';
const sessionTtlMs = 12 * 60 * 60 * 1000;

let cachedDb: Firestore | null = null;
let initPromise: Promise<void> | null = null;
let resolvedTarget: { projectId?: string; databaseId?: string } = {};

function readAppletConfig(): FirebaseAppletConfig {
  try {
    if (!fs.existsSync(firebaseConfigPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as FirebaseAppletConfig;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function isPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; message?: unknown; details?: unknown };
  if (err.code === 7 || err.code === 'permission-denied' || err.code === 'PERMISSION_DENIED') return true;
  const msg = typeof err.message === 'string' ? err.message : '';
  return msg.includes('PERMISSION_DENIED') || msg.includes('Missing or insufficient permissions');
}

function logFirestoreAuthError(context: string, error: unknown) {
  if (isPermissionDeniedError(error)) {
    const saEmail = process.env.AUTHORIZED_SERVICE_ACCOUNT_EMAIL || 'conta de serviço ADC do Cloud Run';
    console.error(
      `[CRM Auth] ${context}: PERMISSION_DENIED no Firestore (projectId=${resolvedTarget.projectId || 'default'}, databaseId=${resolvedTarget.databaseId || '(default)'}). ` +
      `Verifique se a conta de serviço (${saEmail}) possui a role IAM roles/datastore.user no projeto Firebase.`,
      error
    );
    return;
  }
  console.error(`[CRM Auth] ${context}:`, error);
}

function readServiceAccountFromEnv(): ServiceAccount | undefined {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as ServiceAccount;
  } catch (error) {
    console.error('[CRM Auth] FIREBASE_SERVICE_ACCOUNT_JSON inválido:', error instanceof Error ? error.message : error);
    return undefined;
  }
}

function getDb(): Firestore {
  if (cachedDb) return cachedDb;
  const config = readAppletConfig();
  const serviceAccount = readServiceAccountFromEnv();
  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    process.env.GCLOUD_PROJECT?.trim() ||
    config.projectId?.trim() ||
    (serviceAccount as { project_id?: string } | undefined)?.project_id ||
    undefined;
  const databaseId =
    process.env.FIRESTORE_DATABASE_ID?.trim() ||
    config.firestoreDatabaseId?.trim() ||
    undefined;

  resolvedTarget = { projectId, databaseId };
  const options: AppOptions = {};
  if (projectId) options.projectId = projectId;
  if (serviceAccount) options.credential = cert(serviceAccount);
  const app = getApps()[0] ?? initializeApp(Object.keys(options).length > 0 ? options : undefined);
  cachedDb = databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
  return cachedDb;
}

function usersCollection(db: Firestore = getDb()): CollectionReference<UserRecord> {
  return db.collection(USERS_COLLECTION) as CollectionReference<UserRecord>;
}

function sessionsCollection(db: Firestore = getDb()): CollectionReference<SessionRecord> {
  return db.collection(SESSIONS_COLLECTION) as CollectionReference<SessionRecord>;
}

function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString('hex');
}

function safeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieToken(header = '') {
  const pair = header.split(';').map(v => v.trim()).find(v => v.startsWith(cookieName + '='));
  return pair ? decodeURIComponent(pair.slice(cookieName.length + 1)) : '';
}

function publicUser(user: UserRecord): CrmUser {
  return { id: user.id, name: user.name, email: user.email, role: user.role, active: user.active };
}

function isValidRole(role: unknown): role is CrmRole {
  return role === 'admin' || role === 'supervisor' || role === 'agent';
}

function buildCookieHeader(value: string, maxAgeSeconds: number) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${cookieName}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

function normalizeLegacyUser(raw: unknown): UserRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<UserRecord>;
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  const email = typeof candidate.email === 'string' ? candidate.email.trim().toLowerCase() : '';
  const name = typeof candidate.name === 'string' ? candidate.name.trim().slice(0, 100) : '';
  const passwordHash = typeof candidate.passwordHash === 'string' ? candidate.passwordHash.trim() : '';
  const salt = typeof candidate.salt === 'string' ? candidate.salt.trim() : '';
  const createdAt = typeof candidate.createdAt === 'string' && candidate.createdAt ? candidate.createdAt : new Date().toISOString();
  if (!id || !email || !name || !passwordHash || !salt || !isValidRole(candidate.role)) return null;
  return {
    id,
    name,
    email,
    role: candidate.role,
    active: candidate.active !== false,
    passwordHash,
    salt,
    createdAt
  };
}

function normalizeLegacySession(raw: unknown): SessionRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<SessionRecord>;
  const hash = typeof candidate.tokenHash === 'string' ? candidate.tokenHash.trim().toLowerCase() : '';
  const userId = typeof candidate.userId === 'string' ? candidate.userId.trim() : '';
  const expiresAt = typeof candidate.expiresAt === 'number' ? candidate.expiresAt : Number.NaN;
  if (!/^[a-f0-9]{64}$/.test(hash) || !userId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return null;
  }
  return {
    tokenHash: hash,
    userId,
    expiresAt,
    createdAt: typeof candidate.createdAt === 'string' && candidate.createdAt ? candidate.createdAt : new Date().toISOString()
  };
}

async function migrateLegacyFileIfPresent(db: Firestore): Promise<void> {
  const sourcePath = process.env.CRM_LEGACY_AUTH_PATH?.trim() || legacyStorePath;
  if (!fs.existsSync(sourcePath)) return;

  let parsed: LegacyStore;
  try {
    parsed = JSON.parse(await fs.promises.readFile(sourcePath, 'utf8')) as LegacyStore;
  } catch (error) {
    console.warn('[CRM Auth] Não foi possível ler crm-auth.json legado para migração:', error instanceof Error ? error.message : error);
    return;
  }

  const users = Array.isArray(parsed.users) ? parsed.users.map(normalizeLegacyUser).filter((u): u is UserRecord => Boolean(u)) : [];
  const sessions = Array.isArray(parsed.sessions) ? parsed.sessions.map(normalizeLegacySession).filter((s): s is SessionRecord => Boolean(s)) : [];
  const usersCol = usersCollection(db);
  const sessionsCol = sessionsCollection(db);

  let migratedUsers = 0;
  for (const user of users) {
    const created = await db.runTransaction(async (tx) => {
      const byIdSnap = await tx.get(usersCol.doc(user.id));
      if (byIdSnap.exists) return false;
      const byEmailSnap = await tx.get(usersCol.where('email', '==', user.email).limit(1));
      if (!byEmailSnap.empty) return false;
      tx.set(usersCol.doc(user.id), user);
      return true;
    });
    if (created) migratedUsers += 1;
  }

  let migratedSessions = 0;
  for (const session of sessions) {
    const created = await db.runTransaction(async (tx) => {
      const userSnap = await tx.get(usersCol.doc(session.userId));
      if (!userSnap.exists) return false;
      const sessionRef = sessionsCol.doc(session.tokenHash);
      const sessionSnap = await tx.get(sessionRef);
      if (sessionSnap.exists) return false;
      tx.set(sessionRef, session);
      return true;
    });
    if (created) migratedSessions += 1;
  }

  if (migratedUsers > 0 || migratedSessions > 0) {
    console.log(`[CRM Auth] Migração idempotente concluída para Firestore: ${migratedUsers} usuário(s), ${migratedSessions} sessão(ões).`);
  }
}

async function bootstrapInitialAdminIfEmpty(db: Firestore): Promise<void> {
  const adminEmail = process.env.CRM_ADMIN_EMAIL?.trim().toLowerCase() || '';
  const adminPassword = process.env.CRM_ADMIN_PASSWORD || '';
  if (!adminEmail || !adminPassword) return;
  if (adminPassword.length < 12) {
    console.error('[CRM Auth] CRM_ADMIN_PASSWORD precisa ter pelo menos 12 caracteres.');
    return;
  }

  const usersCol = usersCollection(db);
  const created = await db.runTransaction(async (tx) => {
    const anyUserSnap = await tx.get(usersCol.limit(1));
    if (!anyUserSnap.empty) return false;

    const id = randomBytes(16).toString('hex');
    const salt = randomBytes(16).toString('hex');
    const adminUser: UserRecord = {
      id,
      name: (process.env.CRM_ADMIN_NAME || 'Administrador').trim().slice(0, 100) || 'Administrador',
      email: adminEmail,
      role: 'admin',
      active: true,
      salt,
      passwordHash: hashPassword(adminPassword, salt),
      createdAt: new Date().toISOString()
    };
    tx.set(usersCol.doc(id), adminUser);
    return true;
  });

  if (created) {
    console.log('[CRM Auth] Administrador inicial criado no Firestore via variáveis de ambiente.');
  }
}

export function getCrmFirestore(): Firestore { return getDb(); }\n\nexport async function initAuthStore(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const db = getDb();
    await migrateLegacyFileIfPresent(db);
    await bootstrapInitialAdminIfEmpty(db);
  })().catch((error) => {
    initPromise = null;
    throw error;
  });
  return initPromise;
}

async function findSession(token: string): Promise<CrmUser | null> {
  if (!token) return null;
  await initAuthStore();
  const db = getDb();
  const hash = tokenHash(token);
  const now = Date.now();

  const sessionRef = sessionsCollection(db).doc(hash);
  const sessionSnap = await sessionRef.get();
  if (!sessionSnap.exists) return null;

  const session = sessionSnap.data();
  if (!session || typeof session.tokenHash !== 'string' || !safeEqual(session.tokenHash, hash)) {
    return null;
  }
  if (!Number.isFinite(session.expiresAt) || session.expiresAt <= now) {
    await sessionRef.delete().catch(() => undefined);
    return null;
  }

  const userSnap = await usersCollection(db).doc(session.userId).get();
  if (!userSnap.exists) return null;

  const user = userSnap.data();
  return user && user.active ? publicUser(user) : null;
}

export async function authenticateRequest(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await findSession(cookieToken(req.headers.cookie));
    if (!user) return res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
    (req as Request & { crmUser: CrmUser }).crmUser = user;
    return next();
  } catch (error) {
    logFirestoreAuthError('Falha ao validar sessão HTTP no Firestore', error);
    return res.status(503).json({
      error: isPermissionDeniedError(error)
        ? 'Sem permissão IAM para acessar o Firestore neste ambiente.'
        : 'Serviço de autenticação temporariamente indisponível.'
    });
  }
}

export async function authenticateSocket(cookieHeader?: string): Promise<CrmUser | null> {
  return findSession(cookieToken(cookieHeader));
}

export function currentUser(req: Request): CrmUser {
  return (req as Request & { crmUser: CrmUser }).crmUser;
}

export async function login(req: Request, res: Response) {
  try {
    await initAuthStore();
    const db = getDb();
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
    }

    const snap = await usersCollection(db).where('email', '==', email).limit(1).get();
    const user = snap.empty ? null : snap.docs[0].data();
    if (!user || !user.active || !safeEqual(user.passwordHash, hashPassword(password, user.salt))) {
      return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
    }

    const token = randomBytes(32).toString('base64url');
    const hash = tokenHash(token);
    const now = Date.now();
    const newSession: SessionRecord = {
      tokenHash: hash,
      userId: user.id,
      expiresAt: now + sessionTtlMs,
      createdAt: new Date(now).toISOString()
    };

    const sessionsCol = sessionsCollection(db);
    const usersCol = usersCollection(db);
    await db.runTransaction(async (tx) => {
      const freshUserSnap = await tx.get(usersCol.doc(user.id));
      const freshUser = freshUserSnap.data();
      if (!freshUserSnap.exists || !freshUser || !freshUser.active) {
        throw new Error('USER_INACTIVE');
      }

      const existingSessionsSnap = await tx.get(sessionsCol.where('userId', '==', user.id));
      existingSessionsSnap.forEach((doc) => {
        tx.delete(doc.ref);
      });
      tx.set(sessionsCol.doc(hash), newSession);
    });

    res.setHeader('Set-Cookie', buildCookieHeader(token, 43200));
    return res.json({ user: publicUser(user) });
  } catch (error) {
    if (error instanceof Error && error.message === 'USER_INACTIVE') {
      return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
    }
    logFirestoreAuthError('Falha no login via Firestore', error);
    return res.status(503).json({
      error: isPermissionDeniedError(error)
        ? 'Sem permissão IAM para acessar o Firestore neste ambiente (roles/datastore.user necessário para a conta de serviço do Cloud Run).'
        : 'Não foi possível autenticar no momento.'
    });
  }
}

export async function logout(req: Request, res: Response) {
  try {
    const token = cookieToken(req.headers.cookie);
    if (token) {
      await initAuthStore().catch(() => undefined);
      await sessionsCollection().doc(tokenHash(token)).delete().catch((error) => {
        console.warn('[CRM Auth] Falha ao remover sessão no Firestore durante logout:', error instanceof Error ? error.message : error);
      });
    }
  } finally {
    res.setHeader('Set-Cookie', buildCookieHeader('', 0));
  }
  return res.json({ ok: true });
}

export async function whoAmI(req: Request, res: Response) {
  try {
    const user = await findSession(cookieToken(req.headers.cookie));
    return user ? res.json({ user }) : res.status(401).json({ user: null });
  } catch (error) {
    logFirestoreAuthError('Falha ao consultar /api/auth/me no Firestore', error);
    return res.status(503).json({
      user: null,
      error: isPermissionDeniedError(error)
        ? 'Sem permissão IAM para acessar o Firestore neste ambiente.'
        : 'Serviço de autenticação temporariamente indisponível.'
    });
  }
}

export async function listUsers(req: Request, res: Response) {
  const actor = currentUser(req);
  if (actor.role === 'agent') {
    return res.status(403).json({ error: 'Apenas supervisores e administradores podem consultar a equipe.' });
  }
  try {
    await initAuthStore();
    const snap = await usersCollection().where('role', '==', 'agent').get();
    const users = snap.docs
      .map(doc => doc.data())
      .filter(user => user.active)
      .map(publicUser);
    return res.json({ users });
  } catch (error) {
    console.error('[CRM Auth] Falha ao listar usuários no Firestore:', error);
    return res.status(503).json({ error: 'Não foi possível consultar os usuários no momento.' });
  }
}

export async function createUser(req: Request, res: Response) {
  const actor = currentUser(req);
  if (actor.role !== 'admin') {
    return res.status(403).json({ error: 'Apenas administradores podem gerenciar usuários.' });
  }
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const role = req.body?.role;
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Informe nome e e-mail válidos.' });
  }
  if (password.length < 12) {
    return res.status(400).json({ error: 'A senha precisa ter pelo menos 12 caracteres.' });
  }
  if (!isValidRole(role)) {
    return res.status(400).json({ error: 'Perfil inválido.' });
  }

  try {
    await initAuthStore();
    const db = getDb();
    const usersCol = usersCollection(db);
    const salt = randomBytes(16).toString('hex');
    const user: UserRecord = {
      id: randomBytes(16).toString('hex'),
      name,
      email,
      role,
      active: true,
      salt,
      passwordHash: hashPassword(password, salt),
      createdAt: new Date().toISOString()
    };

    const created = await db.runTransaction(async (tx) => {
      const existing = await tx.get(usersCol.where('email', '==', email).limit(1));
      if (!existing.empty) return false;
      tx.set(usersCol.doc(user.id), user);
      return true;
    });

    if (!created) {
      return res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
    }
    return res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    console.error('[CRM Auth] Falha ao criar usuário no Firestore:', error);
    return res.status(503).json({ error: 'Não foi possível criar o usuário no momento.' });
  }
}

export async function activeUserById(id: string): Promise<CrmUser | null> {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  if (!trimmed) return null;
  await initAuthStore();
  const snap = await usersCollection().doc(trimmed).get();
  if (!snap.exists) return null;
  const user = snap.data();
  return user && user.active ? publicUser(user) : null;
}
