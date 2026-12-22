import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const { API_TARGET = 'http://127.0.0.1:8000' } = loadEnv(mode, process.cwd(), 'API_');
  return {
    esbuild: { jsx: 'automatic' },
    // Phones only allow camera access over HTTPS.
    plugins: mode === 'mobile' ? [basicSsl()] : [],
    // Keep the browser's Host header: the backend rejects WebSockets whose Origin does not match it.
    server: { proxy: { '/api': { target: API_TARGET, ws: true } } },
  };
});
