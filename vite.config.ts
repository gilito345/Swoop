import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

const isStatic = process.env.VITE_STATIC === '1';

export default defineConfig({
  root: 'src/client',
  publicDir: '../../public',
  // GitHub Pages serves the site from /<repo-name>/; the deploy workflow sets VITE_BASE to match.
  base: process.env.VITE_BASE || '/',
  // Read VITE_SUPABASE_URL / VITE_SUPABASE_KEY from a .env file in the project folder (see .env.example).
  envDir: '../..',
  plugins: [react(), ...(isStatic ? [viteSingleFile()] : [])],
  define: { __STATIC__: JSON.stringify(isStatic) },
  build: { outDir: '../../dist/client', emptyOutDir: true },
  server: { port: 5173, host: true },
  test: { root: '.', include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'], testTimeout: 20000 }
} as any);
