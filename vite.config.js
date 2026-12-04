import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { isPublicKey } from './web/auth.js';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, 'VITE_SUPABASE_');
  if (env.VITE_SUPABASE_PUBLISHABLE_KEY && !isPublicKey(env.VITE_SUPABASE_PUBLISHABLE_KEY)) {
    throw new Error('VITE_SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key, not a secret or service role key.');
  }
  return {
    root: 'web',
    envDir: projectRoot,
    server: { host: '0.0.0.0', port: 4173, allowedHosts: ['.e2b.app'],
      proxy: { '/api': { target: process.env.STORAGE_API_PROXY || 'http://127.0.0.1:8000', changeOrigin: true } } },
    preview: { host: '0.0.0.0', port: 4173, allowedHosts: ['.e2b.app'] },
    build: { outDir: '../dist', emptyOutDir: true },
  };
});
