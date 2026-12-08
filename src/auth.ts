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
import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { parseOwnerPasswordHash, verifyOwnerPassword, sameText, type OwnerPasswordHash } from './owner-credentials.js';
import { parseTotpSecret, totpStep as totpStepAt, verifyTotp } from './totp.js';

export type CrmRole = 'admin' | 'supervisor' | 'agent';
export type CrmUser = { id: string; name: string; email: string; role: CrmRole; active: boolean };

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

// ---------------------------------------------------------------- sessões em memória

const sessions = new Map<string, { userId: string; expiresAt: number }>();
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

function findSession(token: string): CrmUser | null {
  if (!token || !ownerConfig.ok) return null;
  const hash = tokenHash(token);
  const session = sessions.get(hash);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) { sessions.delete(hash); return null; }
  return session.userId === OWNER_ID ? ownerConfig.user : null;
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

/** Só para testes. */
export function trackedOriginsForTests() { return perOrigin.size; }
export function recordFailureForTests(ip: string, now = Date.now()) { registerFailure(originKey(ip), now); }
export function retryAfterForTests(ip: string, now = Date.now()) { return retryAfterSeconds(originKey(ip), now); }
export function resetAuthStateForTests() { sessions.clear(); perOrigin.clear(); lastTotpStep = -1; totpStateFile = null; }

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
  const key = clientKey(req);
  const wait = retryAfterSeconds(key, now);
  if (wait > 0) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({ error: `Muitas tentativas. Tente de novo em ${wait} segundos.` });
  }

  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const code = typeof req.body?.code === 'string' ? req.body.code : '';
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
  sessions.clear(); // uma sessão por vez, como antes
  const token = randomBytes(32).toString('base64url');
  sessions.set(tokenHash(token), { userId: OWNER_ID, expiresAt: now + sessionTtlMs });
  res.setHeader('Set-Cookie', buildCookieHeader(token, sessionTtlMs / 1000));
  return res.json({ user: ownerConfig.user });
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

/** Público: diz à tela de login se deve pedir o código. Não revela mais nada. */
export async function authOptions(_req: Request, res: Response) {
  return res.json({ totp: ownerConfig.ok && ownerConfig.totp !== null });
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
