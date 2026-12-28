import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Base pública del Storage de imágenes (mismo origen/ruta que src/lib/assets.ts).
const SUPABASE_IMAGES = /^https:\/\/kvmzratzzdyjrazkstfw\.supabase\.co\/storage\/v1\/object\/public\/game-images\/.*/i
// Música de ambiente (bucket `game-audio`, ver src/lib/music.ts): misma estrategia que las imágenes.
const SUPABASE_AUDIO = /^https:\/\/kvmzratzzdyjrazkstfw\.supabase\.co\/storage\/v1\/object\/public\/game-audio\/.*/i

// Middleware de solo-desarrollo: recibe anomalías de la IA en vivo (turnos vacíos,
// rachas de estancamiento) desde src/state/history/liveDebug.ts y las vuelca a
// ai-debug.log para poder seguirlas con `tail -f` mientras se juega en el navegador.
// `apply: 'serve'` lo excluye de `vite build` — no llega a producción.
function aiDebugPlugin(): Plugin {
  const logPath = resolve(__dirname, 'ai-debug.log')
  return {
    name: 'ai-debug-log',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__ai-debug', (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return }
        let body = ''
        req.on('data', chunk => { body += chunk })
        req.on('end', () => {
          try {
            const entry = JSON.parse(body)
            appendFileSync(logPath, `${new Date().toISOString()} ${JSON.stringify(entry)}\n`)
          } catch {
            // Diagnóstico best-effort: un fallo al parsear/escribir no debe romper la partida.
          }
          res.statusCode = 204
          res.end()
        })
      })
    },
  }
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
    aiDebugPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      // Service worker también con `npm run dev`: así la caché de imágenes y música funciona igual en
      // local y el juego sigue viéndose si Supabase no responde (p. ej. proyecto pausado, 2026-12-28).
      // Solo se permite la navegación a la raíz para no interferir con el servidor de desarrollo.
      devOptions: {
        enabled: true,
        navigateFallbackAllowlist: [/^\/$/],
      },
      manifest: {
        name: 'Villainous',
        short_name: 'Villainous',
        theme_color: '#0e0e0e',
        background_color: '#0e0e0e',
        display: 'standalone',
        icons: [
          { src: '/Logo-vote-villainous.webp', sizes: '512x512', type: 'image/webp', purpose: 'any' },
        ],
      },
      workbox: {
        // Imágenes del juego: se sirven desde la caché y NO se vuelven a pedir a Supabase
        // (CacheFirst), sorteando el `no-cache` del CDN free. Son inmutables (nombre = versión).
        runtimeCaching: [
          {
            urlPattern: SUPABASE_IMAGES,
            handler: 'CacheFirst',
            options: {
              cacheName: 'game-images',
              // 1000: con 300 no cabían todas las cartas de los 4 villanos y las más antiguas se perdían.
              expiration: { maxEntries: 1000, maxAgeSeconds: 60 * 60 * 24 * 60 }, // 60 días
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Música: cada tema se descarga entero una vez (fetch → 200) y luego sale de la caché,
            // sin volver a gastar tráfico de Supabase.
            urlPattern: SUPABASE_AUDIO,
            handler: 'CacheFirst',
            options: {
              cacheName: 'game-audio',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 180 }, // 180 días
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: {
    allowedHosts: [
      '14a3-85-251-12-34.ngrok-free.app',
      '.ngrok-free.app', // Permite todos los hosts de ngrok
    ],
  },
})
