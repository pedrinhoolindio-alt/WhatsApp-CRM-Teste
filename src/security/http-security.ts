// F1.3: CORS por lista de origens, proteção de origem no Socket.IO e nas rotas que mudam
// dados, e cabeçalhos de segurança.
//
// O frontend é servido pelo próprio servidor (mesma origem), então por padrão NENHUMA origem
// externa é liberada. CRM_ALLOWED_ORIGINS só é necessário se outro endereço precisar chamar
// a API pelo navegador (ex.: frontend hospedado em outro domínio).
import type { IncomingMessage } from 'node:http';
import type { RequestHandler } from 'express';

type Env = Record<string, string | undefined>;

/** Lê CRM_ALLOWED_ORIGINS (lista separada por vírgula). Origem inválida impede a partida. */
export function readAllowedOrigins(env: Env = process.env): Set<string> {
  const raw = (env.CRM_ALLOWED_ORIGINS ?? '').trim();
  const origins = new Set<string>();
  if (!raw) return origins;
  for (const item of raw.split(',').map(value => value.trim()).filter(Boolean)) {
    let url: URL;
    try { url = new URL(item); } catch { throw new Error(`CRM_ALLOWED_ORIGINS: "${item}" não é uma origem válida.`); }
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
      throw new Error(`CRM_ALLOWED_ORIGINS: "${item}" precisa usar https (http só para localhost).`);
    }
    if (url.origin !== item.replace(/\/$/, '')) {
      throw new Error(`CRM_ALLOWED_ORIGINS: use só esquema, domínio e porta, sem caminho (ex.: ${url.origin}).`);
    }
    origins.add(url.origin);
  }
  return origins;
}

function firstHeader(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value ?? '').split(',')[0].trim().toLowerCase();
}

/**
 * Uma origem enviada pelo navegador é aceita se for a do próprio servidor (mesmo host,
 * inclusive atrás do encaminhamento do Codespaces/proxy) ou estiver na lista.
 * Sem cabeçalho Origin (cliente que não é navegador) a decisão fica com a autenticação.
 * O navegador não deixa uma página forjar Host/X-Forwarded-Host, então isto basta contra
 * páginas de terceiros; não substitui o login.
 */
export function isAllowedOrigin(origin: string | undefined, req: Pick<IncomingMessage, 'headers'>, allowed: Set<string>): boolean {
  if (!origin) return true;
  if (origin === 'null') return false;
  let host: string;
  try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
  const ownHosts = [firstHeader(req.headers.host), firstHeader(req.headers['x-forwarded-host'])].filter(Boolean);
  return ownHosts.includes(host) || allowed.has(origin);
}

/** Recusa POST/PUT/PATCH/DELETE vindos de páginas de outra origem (defesa contra CSRF). */
export function originGuard(allowed: Set<string>): RequestHandler {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (isAllowedOrigin(req.headers.origin, req, allowed)) return next();
    return res.status(403).json({ error: 'Origem não permitida.' });
  };
}

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

/**
 * Cabeçalhos de segurança. CSP, bloqueio de moldura e HSTS só valem em produção: em
 * desenvolvimento o Vite injeta scripts inline (recarga do React) que a CSP bloquearia, e a
 * pré-visualização do Codespaces abre o app dentro de uma moldura.
 */
export function securityHeaders(production: boolean): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (production) {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
      res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    }
    next();
  };
}
