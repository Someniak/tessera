import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * The dev server cannot live under the production CSP: it loads the entry
 * module from `/src/main.tsx` (same-origin script, not inline) and keeps an
 * HMR websocket open. Strip the tag while serving; the build keeps it.
 */
function strictCspInProdOnly(): Plugin {
  const tag = /\s*<meta\s+http-equiv=["']Content-Security-Policy["'][\s\S]*?\/?>/i;
  return {
    name: 'tessera-csp-prod-only',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(tag, '');
    },
  };
}

export default defineConfig({
  // The site is also shipped as a single file:// page, so asset URLs must be
  // relative to index.html rather than to the filesystem root.
  base: './',
  plugins: [react(), strictCspInProdOnly(), viteSingleFile()],
  server: { host: '0.0.0.0', port: 5173 },
  build: {
    // One inlined bundle: nothing is fetched at runtime, so the build also
    // works when opened straight from disk instead of a web server.
    rollupOptions: { output: { inlineDynamicImports: true } },
    // Vite's modulepreload polyfill is the only `fetch()` left in the bundle.
    // A single-file page has no preload links, so drop it. That keeps the
    // shipped JavaScript free of network APIs, as check-bundle.mjs enforces.
    modulePreload: { polyfill: false },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/test/**/*.test.ts', 'src/test/**/*.test.tsx'],
  },
});
