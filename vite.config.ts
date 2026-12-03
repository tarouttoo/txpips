import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// В dev-режиме vite отдаёт SPA на 5173 и проксирует /api на локальный
// Fastify-сервер; в проде сервер сам раздаёт собранный dist/.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
