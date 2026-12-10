import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: {
    __CRM_DEV_AUTH_BYPASS__: JSON.stringify(
      (process.env.VERCEL_ENV === 'preview') || (mode !== 'production' && process.env.CRM_DEV_AUTH_BYPASS === 'true')
    )
  },
  server: { host: '0.0.0.0', port: 3000, allowedHosts: true, hmr: false }
}));