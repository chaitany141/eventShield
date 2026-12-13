import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true,
        configure: (proxy) => {
          // Suppress all proxy-level errors (covers ECONNABORTED on proxy target)
          proxy.on('error', (_err, _req, res) => {
            if (res && typeof (res as any).end === 'function') {
              try { (res as any).end(); } catch {}
            }
          });
          // Suppress errors on the outgoing WebSocket request socket
          proxy.on('proxyReqWs', (_proxyReq, _req, socket) => {
            socket.on('error', () => {});
          });
          // Suppress errors on the established upstream socket
          proxy.on('open', (socket) => {
            socket.on('error', () => {});
          });
        },
      },
    },
  },
});
