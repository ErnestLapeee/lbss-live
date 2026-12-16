import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'compress-admin-assets',
    apply: 'build',
    enforce: 'post',
    writeBundle({ dir }, bundle) {
      // Read final files after Vite rewrites preload links. Do the work once,
      // so waking the admin service doesn't require any compression.
      if (!dir) return;
      for (const name of Object.keys(bundle)) {
        if (!/\.(js|css)$/.test(name)) continue;
        const file = path.join(dir, name);
        const data = readFileSync(file);
        if (data.length >= 1024) writeFileSync(file + '.gz', gzipSync(data));
      }
    },
  }],
  preview: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 4173,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 3001,
    proxy: {
      '/api': {
        target: 'http://localhost:3002',
        changeOrigin: true,
      },
    },
  },
});
