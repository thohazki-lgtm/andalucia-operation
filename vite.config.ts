import { defineConfig, type Plugin, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

// The guarded launcher runs Vite from an isolated, tracked-clean source root,
// while shutdown coordination belongs to the canonical project root. Keep
// ordinary development unchanged, but use the explicit canonical binding when
// the approved launcher supplies it so both sides observe the same request.
const runtimeDirectory = join(process.env.ANDALUCIA_CANONICAL_PROJECT_ROOT?.trim() || process.cwd(), '.runtime')
const gracefulShutdownRequest = join(runtimeDirectory, 'frontend-shutdown.request')
const frontendRuntimeIdentity = join(runtimeDirectory, 'frontend-runtime-identity.json')

const gracefulFrontendShutdown = () => ({
  name: 'andalucia-graceful-frontend-shutdown',
  configureServer(server: ViteDevServer) {
    mkdirSync(runtimeDirectory, { recursive: true })
    if (existsSync(gracefulShutdownRequest)) unlinkSync(gracefulShutdownRequest)
    writeFileSync(frontendRuntimeIdentity, JSON.stringify({
      version: 'andalucia-frontend-runtime-v1',
      pid: process.pid,
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      sourceRoot: process.cwd(),
      sourceSha: process.env.ANDALUCIA_ACTIVE_SOURCE_SHA || null,
      canonicalProjectRoot: process.env.ANDALUCIA_CANONICAL_PROJECT_ROOT || process.cwd(),
      port: server.config.server.port || 5173,
    }))
    const removeOwnedIdentity = () => {
      try {
        const identity = JSON.parse(readFileSync(frontendRuntimeIdentity, 'utf8'))
        if (identity.pid === process.pid) unlinkSync(frontendRuntimeIdentity)
      } catch { /* A missing or replaced identity does not belong to this process. */ }
    }
    const timer = setInterval(async () => {
      if (!existsSync(gracefulShutdownRequest)) return
      clearInterval(timer)
      await server.close()
      removeOwnedIdentity()
      process.exit(0)
    }, 250)
    server.httpServer?.once('close', () => {
      clearInterval(timer)
      removeOwnedIdentity()
    })
  }
})

const localhostIpv6Bridge = (): Plugin => ({
  name: 'andalucia-localhost-ipv6-bridge',
  configureServer(server) {
    const port = server.config.server.port || 5173
    const bridge = createServer(client => {
      const upstream = connect({ host: '127.0.0.1', port })
      client.pipe(upstream)
      upstream.pipe(client)
      client.on('error', () => upstream.destroy())
      upstream.on('error', () => client.destroy())
    })
    bridge.listen(port, '::1')
    server.httpServer?.once('close', () => bridge.close())
  }
})

export default defineConfig({
  plugins: [react(), gracefulFrontendShutdown(), localhostIpv6Bridge()],
  server: {
    watch: {
      ignored: [
        '**/.data/**',
        '**/.backups/**',
        '**/.recovery/**',
        '**/.tmp/**',
        '**/.tmp-*/**',
        '**/.tools/**',
        '**/.npm-cache/**',
        '**/.pnpm-store/**',
        '**/sources/**',
        '**/dist/**'
      ]
    },
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT || 3001}` }
  }
})
