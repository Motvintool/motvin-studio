import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { THEME_SCRIPT } from './src/lib/studio/theme-script';
import { SHOWN_SCRIPT } from './src/lib/studio/shown';

// Motvin Studio: served at motvin.com/studio (Traefik sends /studio to this app), so the whole app is built under /studio/.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'NEXT_PUBLIC_');
  // The code reads process.env.NEXT_PUBLIC_* as on the site: each becomes a fixed value at build time.
  const define = Object.fromEntries(Object.entries(env).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)]));
  return {
    base: '/studio/',
    plugins: [
      react(),
      {
        // /studio goes to /studio/, as nginx does on motvin.com (Vite's own answer is a page linking to /studio/studio).
        name: 'studio-slash',
        configureServer: (server) => {
          server.middlewares.use((req, res, next) => {
            if (!/^\/studio(\?|$)/.test(req.url ?? '')) return next();
            res.writeHead(302, { Location: req.url!.replace('/studio', '/studio/') });
            res.end();
          });
        },
      },
      {
        // The theme and the grey cards' count go on <html> before the first paint, as the site's layout did.
        name: 'studio-first-paint-script',
        transformIndexHtml: (html) => html.replace('<!--FIRST_PAINT-->', `<script>${THEME_SCRIPT};${SHOWN_SCRIPT}</script>`),
      },
    ],
    define,
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
        // The code was written for Next; these two are the only Next parts it uses.
        'next/link': path.resolve(__dirname, 'src/shims/link.tsx'),
        'next/navigation': path.resolve(__dirname, 'src/shims/navigation.ts'),
      },
    },
    server: { port: 3002, strictPort: true, open: false },
    preview: { port: 3002, strictPort: true },
    worker: { format: 'es' },
    build: { target: 'es2020', sourcemap: false, chunkSizeWarningLimit: 4000 },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    },
  };
});
