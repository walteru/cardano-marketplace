import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

// Koios se consume a través de este proxy (/koios → Koios Preprod) para no
// depender de CORS: en algunas redes el header Access-Control-Allow-Origin no
// llega al navegador y todas las lecturas fallan. En producción, el mismo
// proxy lo hace nginx (ver README).
const koiosProxy = {
  '/koios': {
    target: 'https://preprod.koios.rest',
    changeOrigin: true,
    rewrite: (path: string): string => path.replace(/^\/koios/, '/api/v1'),
    configure: (proxy: { on: (ev: 'proxyReq', fn: (req: { removeHeader: (h: string) => void }) => void) => void }): void => {
      // KoiosProvider(baseUrl) de Mesh manda "Authorization: Bearer undefined": el tier público no lo usa.
      proxy.on('proxyReq', (req) => req.removeHeader('authorization'))
    },
  },
}

// Mesh SDK usa Buffer y otros módulos de Node en el navegador.
export default defineConfig({
  plugins: [react(), nodePolyfills({ include: ['buffer', 'crypto', 'stream', 'util', 'events', 'process'] })],
  server: { port: 5180, proxy: koiosProxy },
  preview: { port: 5180, proxy: koiosProxy },
})
