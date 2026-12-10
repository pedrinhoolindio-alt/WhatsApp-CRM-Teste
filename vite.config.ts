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
  server: { host: '0.0.0.0', port: 3000, allowedHosts: true, hmr: false }
}));