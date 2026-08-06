import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Recharts is ~60% of the bundle and only the detail views need it.
        manualChunks: {
          charts: ['recharts'],
        },
      },
    },
  },
  server: {
    port: Number(process.env.NOC_DEV_PORT) || 5173,
    proxy: {
      // Override with NOC_DEV_API when 8080 is already taken on your machine.
      '/api': { target: process.env.NOC_DEV_API ?? 'http://localhost:8080', changeOrigin: true },
      '/ws': { target: (process.env.NOC_DEV_API ?? 'http://localhost:8080').replace(/^http/, 'ws'), ws: true },
    },
  },
});
