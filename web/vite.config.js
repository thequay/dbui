import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.DBUI_PORT || 4477;

export default defineConfig({
    plugins: [react()],
    server: {
        port: 5477,
        proxy: {
            '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: true },
        },
    },
    build: { outDir: 'dist', sourcemap: true },
});
