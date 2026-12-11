// Proteção do modo desenvolvimento (Vite dentro do Express), 11/12/2026.
//
// O Vite em modo dev serve QUALQUER arquivo da pasta do projeto, sem login: a sessão do
// WhatsApp (.baileys_auth/creds.json), data/*.json (contas, conversas), homolog/crm-real.ps1
// (credenciais), .env... Quem estivesse na mesma rede baixava tudo.
//
// Regra (lista de permissão): o Vite só recebe pedidos do que o front precisa:
//  - /src/, /node_modules/, /@vite/, /@react-refresh, /@id/ (módulos do front);
//  - /@fs/ só quando aponta para dentro de node_modules ou src do projeto;
//  - /, /index.html e arquivos que existem em public/;
//  - rotas sem extensão (SPA), fora das pastas proibidas.
// Qualquer segmento que comece com "." (.baileys_auth, .env, .git) ou contenha ".." é recusado.
import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_DIRS = new Set(['data', 'homolog', 'power-automate', 'scripts', 'docs', 'tests', 'dist', 'baileys']);
const MODULE_PREFIXES = ['/src/', '/node_modules/', '/@vite/', '/@react-refresh', '/@id/'];

function decode(value: string): string | null {
  try { return decodeURIComponent(value); } catch { return null; }
}

export function createDevStaticGuard(root: string) {
  const rootResolved = path.resolve(root);
  const publicDir = path.join(rootResolved, 'public');
  const allowedFsRoots = [path.join(rootResolved, 'node_modules'), path.join(rootResolved, 'src')];

  /** true = o Vite pode atender este caminho. */
  function allowed(rawUrl: string): boolean {
    const pathname = decode((rawUrl.split('?')[0] || '/').replace(/\\/g, '/'));
    if (pathname === null) return false;
    const segments = pathname.split('/').filter(Boolean);
    if (segments.some(s => s === '..' || (s.startsWith('.') && s !== '.'))) return false;
    if (pathname.startsWith('/@fs/')) {
      let target = pathname.slice('/@fs'.length);
      if (/^\/[A-Za-z]:\//.test(target)) target = target.slice(1); // /C:/Users/... no Windows
      const resolved = path.resolve(target);
      return allowedFsRoots.some(dir => resolved === dir || resolved.startsWith(dir + path.sep));
    }
    if (MODULE_PREFIXES.some(prefix => pathname.startsWith(prefix))) return true;
    if (pathname === '/' || pathname === '/index.html') return true;
    if (segments.length && FORBIDDEN_DIRS.has(segments[0].toLowerCase())) return false;
    const last = segments[segments.length - 1] ?? '';
    if (!last.includes('.')) return true; // rota da SPA (index.html)
    const file = path.resolve(publicDir, '.' + pathname);
    return file.startsWith(publicDir + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile();
  }

  function middleware(req: { url?: string; originalUrl?: string }, res: { status: (code: number) => { type: (t: string) => { send: (b: string) => void } } }, next: () => void) {
    if (allowed(req.originalUrl || req.url || '/')) return next();
    res.status(404).type('text/plain').send('Não encontrado.');
  }

  return { allowed, middleware };
}
