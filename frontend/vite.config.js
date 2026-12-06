import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const envDir = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, '');
  return {
    envDir,
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      port: Number(env.WEB_PORT) || 5175,
      strictPort: true,
      proxy: { '/api': { target: env.VITE_API_PROXY || `http://127.0.0.1:${Number(env.PORT) || 4002}`, changeOrigin: true } }
    }
  };
});
