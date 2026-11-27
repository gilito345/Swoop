import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

const isStatic = process.env.VITE_STATIC === '1';

export default defineConfig({
  root: 'src/client',
  publicDir: '../../public',
  plugins: [react(), ...(isStatic ? [viteSingleFile()] : [])],
  define: { __STATIC__: JSON.stringify(isStatic) },
  build: { outDir: '../../dist/client', emptyOutDir: true },
  server: {
    port: 5173,
    host: true,
    proxy: { '/socket.io': { target: 'http://localhost:3000', ws: true }, '/api': 'http://localhost:3000' }
  },
  test: { root: '.', include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'], testTimeout: 20000 }
} as any);
