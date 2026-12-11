import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: {
    __CRM_DEV_AUTH_BYPASS__: JSON.stringify(
      mode !== 'production' && process.env.CRM_DEV_AUTH_BYPASS === 'true'
    ),
    // Vercel preview recebe apenas uma sessão visual com dados fictícios; produção nunca ativa.
    __CRM_VERCEL_PREVIEW__: JSON.stringify(process.env.VERCEL_ENV === 'preview')
  },
  server: {
    host: '127.0.0.1', port: 3000, allowedHosts: true, hmr: false,
    // Segunda barreira (a primeira é src/security/dev-static-guard.ts): nunca servir segredos.
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.baileys_auth/**', '**/.baileys_auth.lock/**', '**/data/**', '**/homolog/**', '**/.git/**'] },
    // A sessão do WhatsApp (.baileys_auth) tem milhares de arquivos que mudam o tempo todo; vigiar
    // essas pastas deixava o servidor de desenvolvimento lento (6 a 9 s por resposta no Windows).
    watch: { ignored: ['**/.baileys_auth/**', '**/.baileys_auth.lock/**', '**/data/**', '**/homolog/**', '**/dist/**', '**/power-automate/**', '**/tests/**', '**/docs/**'] }
  }
}));