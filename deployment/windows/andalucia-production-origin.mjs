import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, request as requestBackend } from 'node:http'
import { isIP } from 'node:net'
import { extname, join, normalize, resolve, sep } from 'node:path'

const root = resolve(process.env.ANDALUCIA_PRODUCTION_DIST || join(process.cwd(), 'dist'))
const port = Number(process.env.ANDALUCIA_PRODUCTION_ORIGIN_PORT || 8080)
const backendPort = Number(process.env.API_PORT || 3001)
const publicHost = (process.env.ANDALUCIA_PRODUCTION_HOST || 'app.andaluciaops.com').toLowerCase()

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PRODUCTION_ORIGIN_PORT_INVALID')
if (!Number.isInteger(backendPort) || backendPort < 1 || backendPort > 65535) throw new Error('PRODUCTION_BACKEND_PORT_INVALID')
if (!existsSync(join(root, 'index.html'))) throw new Error('PRODUCTION_DIST_INDEX_MISSING')

const mime = new Map([
  ['.css', 'text/css; charset=utf-8'], ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'], ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'], ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'], ['.woff2', 'font/woff2']
])
const hopByHop = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'])
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; img-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
}

const hostName = value => (value || '').trim().toLowerCase().replace(/:\d+$/, '')
const isLoopbackHost = value => value === '127.0.0.1' || value === 'localhost' || value === '[::1]'
const publicRequest = request => hostName(request.headers.host) === publicHost
const allowedHost = request => publicRequest(request) || isLoopbackHost(hostName(request.headers.host))
const accessAssertion = request => typeof request.headers['cf-access-jwt-assertion'] === 'string' && request.headers['cf-access-jwt-assertion'].trim().length > 20

function respond(response, status, body) {
  response.writeHead(status, { ...securityHeaders, 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' })
  response.end(body)
}

function clientAddress(request) {
  const candidate = typeof request.headers['cf-connecting-ip'] === 'string' ? request.headers['cf-connecting-ip'].trim() : ''
  return isIP(candidate) ? candidate : '127.0.0.1'
}

function proxyApi(request, response) {
  const headers = {}
  for (const [name, value] of Object.entries(request.headers)) {
    if (!hopByHop.has(name) && !name.startsWith('x-forwarded-') && name !== 'cf-connecting-ip') headers[name] = value
  }
  headers.host = `127.0.0.1:${backendPort}`
  headers['x-forwarded-host'] = publicRequest(request) ? publicHost : hostName(request.headers.host)
  headers['x-forwarded-proto'] = publicRequest(request) ? 'https' : 'http'
  headers['x-forwarded-for'] = clientAddress(request)
  headers['cf-connecting-ip'] = clientAddress(request)

  const upstream = requestBackend({ host: '127.0.0.1', port: backendPort, method: request.method, path: request.url, headers }, upstreamResponse => {
    const outgoing = { ...securityHeaders }
    for (const [name, value] of Object.entries(upstreamResponse.headers)) if (!hopByHop.has(name)) outgoing[name] = value
    response.writeHead(upstreamResponse.statusCode || 502, outgoing)
    upstreamResponse.pipe(response)
  })
  upstream.on('error', () => respond(response, 502, 'PRODUCTION_BACKEND_UNAVAILABLE'))
  request.pipe(upstream)
}

function staticFile(request, response) {
  let pathname
  try { pathname = decodeURIComponent(new URL(request.url || '/', 'http://127.0.0.1').pathname) } catch { return respond(response, 400, 'INVALID_REQUEST_PATH') }
  const requested = normalize(pathname).replace(/^([/\\])+/, '')
  const candidate = resolve(root, requested)
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) return respond(response, 404, 'NOT_FOUND')
  const file = existsSync(candidate) && statSync(candidate).isFile() ? candidate : join(root, 'index.html')
  const extension = extname(file).toLowerCase()
  const immutable = file !== join(root, 'index.html') && /[/\\]assets[/\\]/.test(file)
  response.writeHead(200, {
    ...securityHeaders,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Content-Type': mime.get(extension) || 'application/octet-stream'
  })
  createReadStream(file).pipe(response)
}

const server = createServer((request, response) => {
  if (!allowedHost(request)) return respond(response, 421, 'UNAPPROVED_HOST')
  if (publicRequest(request) && !accessAssertion(request)) return respond(response, 403, 'CLOUDFLARE_ACCESS_ASSERTION_REQUIRED')
  if ((request.url || '').startsWith('/api/')) return proxyApi(request, response)
  if (request.method !== 'GET' && request.method !== 'HEAD') return respond(response, 405, 'METHOD_NOT_ALLOWED')
  return staticFile(request, response)
})

server.listen(port, '127.0.0.1', () => console.log(`ANDALUCIA_PRODUCTION_ORIGIN_READY http://127.0.0.1:${port}`))

function stopOrigin() {
  server.close(() => process.exit(0))
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stopOrigin)

const projectRoot = process.env.ANDALUCIA_CANONICAL_PROJECT_ROOT?.trim()
if (projectRoot) {
  const startedAt = Date.now()
  const shutdownRequest = join(projectRoot, '.runtime', 'frontend-shutdown.request')
  const responses = join(projectRoot, '.backups', '.db2', 'scheduler', 'control', 'responses')
  // Let the guarded task finish after a verified backend shutdown. The
  // frontend request alone can also be used for frontend-only operations.
  const timer = setInterval(() => {
    try {
      const id = readFileSync(shutdownRequest, 'utf8').trim()
      if (!/^[0-9a-f]{32}$/i.test(id)) return
      const response = JSON.parse(readFileSync(join(responses, `${id}.json`), 'utf8'))
      const completedAt = Date.parse(response.completedAt)
      if (response.requestId !== id || response.state !== 'completed' ||
          !Number.isFinite(completedAt) || completedAt < startedAt || completedAt > Date.now() ||
          existsSync(join(projectRoot, '.data', 'postgres', 'postmaster.pid'))) return
    } catch { return }
    clearInterval(timer)
    stopOrigin()
  }, 250)
  timer.unref()
  server.once('close', () => clearInterval(timer))
}
