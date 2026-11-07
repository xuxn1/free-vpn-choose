import { defineConfig } from 'vite';
import { createRequire } from 'node:module';

const config = createRequire(import.meta.url)('../config.js');

export default defineConfig({
  server: {
    port: config.webPort,
    proxy: {
      '/api': config.apiUrl
    }
  }
});
