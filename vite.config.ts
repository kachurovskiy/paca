import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const headers = { 'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'", 'X-Frame-Options': 'DENY' };
export default defineConfig({ plugins: [viteSingleFile()], build: { target: 'es2022', outDir: 'docs' },
  server: { headers }, preview: { headers } });
