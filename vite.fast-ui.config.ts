import { defineConfig, type Plugin, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { isAbsolute, relative, resolve } from 'node:path'

const required = (name: string) => {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`ANDALUCIA_FAST_UI_ENVIRONMENT_MISSING:${name}`)
  return value
}

if (process.env.ANDALUCIA_FAST_UI_MODE !== '1') throw new Error('ANDALUCIA_FAST_UI_MODE_NOT_AUTHORIZED')
const editableRoot = resolve(required('ANDALUCIA_FAST_UI_EDITABLE_ROOT'))
const approvedRoot = resolve(required('ANDALUCIA_FAST_UI_APPROVED_ROOT'))
const canonicalRoot = resolve(required('ANDALUCIA_CANONICAL_PROJECT_ROOT'))
const approvedSha = required('ANDALUCIA_ACTIVE_SOURCE_SHA')
const baselineTree = required('ANDALUCIA_FAST_UI_BASELINE_TREE')
const backendPid = Number(required('ANDALUCIA_FAST_UI_BACKEND_PID'))
if (!Number.isSafeInteger(backendPid) || backendPid < 1 || approvedSha.length !== 40 || baselineTree.length !== 40) throw new Error('ANDALUCIA_FAST_UI_IDENTITY_INVALID')
if (editableRoot === approvedRoot || editableRoot === canonicalRoot || editableRoot.startsWith(`${canonicalRoot}\\`)) throw new Error('ANDALUCIA_FAST_UI_EDITABLE_ROOT_NOT_ISOLATED')

const runtimeDirectory = resolve(canonicalRoot, '.runtime')
const gracefulShutdownRequest = resolve(runtimeDirectory, 'frontend-shutdown.request')
const frontendRuntimeIdentity = resolve(runtimeDirectory, 'frontend-runtime-identity.json')
const fastUiScriptNonce = randomBytes(18).toString('base64')
const fastUiContentSecurityPolicy = `default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'nonce-${fastUiScriptNonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:5173 ws://localhost:5173 ws://[::1]:5173`
const normalizedRelative = (file: string) => relative(editableRoot, resolve(file)).replaceAll('\\', '/')
const allowedUiPath = (file: string) => {
  const path = normalizedRelative(file)
  if (!path || path === '..' || path.startsWith('../') || isAbsolute(path)) return false
  if (/^src\/(auth|api|domain|main|permissions?|security)([./-]|$)/i.test(path)) return false
  if (/^src\/.+\.css$/i.test(path)) return true
  if (/^src\/.+\.tsx$/i.test(path)) return true
  return /^(src\/assets|public)\/.+\.(svg|png|jpe?g|webp|gif|ico|woff2?|ttf|otf)$/i.test(path)
}

const secureFastUiPolicy = (): Plugin => ({
  name: 'andalucia-fast-ui-security-policy',
  enforce: 'pre',
  configResolved(config) {
    if (resolve(config.root) !== editableRoot) throw new Error('ANDALUCIA_FAST_UI_VITE_ROOT_MISMATCH')
    if (resolve(config.configFile || '') !== resolve(approvedRoot, 'vite.fast-ui.config.ts')) throw new Error('ANDALUCIA_FAST_UI_CONFIG_NOT_APPROVED')
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      response.setHeader('Content-Security-Policy', fastUiContentSecurityPolicy)
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Referrer-Policy', 'no-referrer')
      const method = (request.method || 'GET').toUpperCase()
      const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname
      const permittedAuthenticationPost = method === 'POST' && ['/api/auth/login', '/api/auth/logout'].includes(pathname)
      if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !permittedAuthenticationPost) {
        response.statusCode = 405
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ error: 'FAST_UI_MUTATION_BLOCKED' }))
        return
      }
      next()
    })
  },
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      return html.replace(/<script\b(?![^>]*\bsrc=)(?![^>]*\bnonce=)([^>]*)>/gi, `<script nonce="${fastUiScriptNonce}"$1>`)
    },
  },
  async handleHotUpdate(context) {
    if (allowedUiPath(context.file)) return
    const path = normalizedRelative(context.file)
    context.server.ws.send({ type: 'error', err: { message: `Fast UI Mode rejected protected source change: ${path}`, stack: '' } })
    await context.server.close()
    setTimeout(() => process.exit(1), 0)
    return []
  },
})

const runtimeIdentity = (): Plugin => ({
  name: 'andalucia-fast-ui-runtime-identity',
  configureServer(server: ViteDevServer) {
    mkdirSync(runtimeDirectory, { recursive: true })
    if (existsSync(gracefulShutdownRequest)) unlinkSync(gracefulShutdownRequest)
    writeFileSync(frontendRuntimeIdentity, JSON.stringify({
      version: 'andalucia-frontend-runtime-v1',
      mode: 'fast_ui_development',
      pid: process.pid,
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      sourceRoot: editableRoot,
      sourceSha: approvedSha,
      baselineTree,
      approvedSourceRoot: approvedRoot,
      canonicalProjectRoot: canonicalRoot,
      backendPid,
      port: server.config.server.port || 5173,
    }))
    const removeOwnedIdentity = () => {
      try {
        const identity = JSON.parse(readFileSync(frontendRuntimeIdentity, 'utf8'))
        if (identity.pid === process.pid) unlinkSync(frontendRuntimeIdentity)
      } catch { /* A missing or replaced identity belongs to no process here. */ }
    }
    const timer = setInterval(async () => {
      if (!existsSync(gracefulShutdownRequest)) return
      clearInterval(timer)
      await server.close()
      removeOwnedIdentity()
      process.exit(0)
    }, 250)
    server.httpServer?.once('close', () => { clearInterval(timer); removeOwnedIdentity() })
  },
})

const localhostIpv6Bridge = (): Plugin => ({
  name: 'andalucia-fast-ui-localhost-ipv6-bridge',
  configureServer(server) {
    const port = server.config.server.port || 5173
    const bridge = createServer(client => {
      const upstream = connect({ host: '127.0.0.1', port })
      client.pipe(upstream); upstream.pipe(client)
      client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy())
    })
    bridge.listen(port, '::1')
    server.httpServer?.once('close', () => bridge.close())
  },
})

export default defineConfig({
  root: editableRoot,
  plugins: [secureFastUiPolicy(), react(), runtimeIdentity(), localhostIpv6Bridge()],
  server: {
    watch: {
      ignored: ['**/.git/**', '**/.data/**', '**/.backups/**', '**/.runtime/**', '**/.recovery/**', '**/.tmp/**', '**/.tmp-*/**', '**/.tools/**', '**/.npm-cache/**', '**/.pnpm-store/**', '**/sources/**', '**/dist/**'],
    },
    proxy: { '/api': { target: `http://127.0.0.1:${process.env.API_PORT || 3001}`, changeOrigin: false } },
  },
})
