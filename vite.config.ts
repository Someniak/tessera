import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  // The site is also shipped as a single file:// page, so asset URLs must be
  // relative to index.html rather than to the filesystem root.
  base: './',
  plugins: [react(), viteSingleFile()],
  server: { host: '0.0.0.0', port: 5173 },
  build: {
    // One inlined bundle: nothing is fetched at runtime, so the build also
    // works when opened straight from disk instead of a web server.
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
