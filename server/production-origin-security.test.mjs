import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const fixture = await mkdtemp(join(tmpdir(), 'andalucia-production-origin-'))
const dist = join(fixture, 'dist')
await mkdir(join(dist, 'assets'), { recursive: true })
await writeFile(join(dist, 'index.html'), '<!doctype html><title>Andalucia production</title>')
await writeFile(join(dist, 'assets', 'app.js'), 'globalThis.productionAsset=true')
const requestFile = join(fixture, '.runtime', 'frontend-shutdown.request')
const responseDir = join(fixture, '.backups', '.db2', 'scheduler', 'control', 'responses')
const requestId = 'ab'.repeat(16)
await mkdir(join(fixture, '.runtime'), { recursive: true })
await mkdir(responseDir, { recursive: true })
await writeFile(requestFile, requestId)
const responseFile = join(responseDir, `${requestId}.json`)
await writeFile(responseFile, JSON.stringify({ requestId, state: 'completed', completedAt: new Date(0).toISOString() }))

const listen = server => new Promise(resolveListen => server.listen(0, '127.0.0.1', () => resolveListen(server.address().port)))
const backend = createServer((request, response) => {
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({
    url: request.url,
    origin: request.headers.origin,
    forwardedHost: request.headers['x-forwarded-host'],
    forwardedProto: request.headers['x-forwarded-proto'],
    forwardedFor: request.headers['x-forwarded-for']
  }))
})
const backendPort = await listen(backend)
const reservation = createServer()
const originPort = await listen(reservation)
await new Promise(resolveClose => reservation.close(resolveClose))

const child = spawn(process.execPath, ['deployment/windows/andalucia-production-origin.mjs'], {
  cwd: resolve('.'),
  env: {
    ...process.env,
    ANDALUCIA_CANONICAL_PROJECT_ROOT: fixture,
    ANDALUCIA_PRODUCTION_DIST: dist,
    ANDALUCIA_PRODUCTION_ORIGIN_PORT: String(originPort),
    ANDALUCIA_PRODUCTION_HOST: 'app.andaluciaops.com',
    API_PORT: String(backendPort)
  },
  stdio: ['ignore', 'pipe', 'pipe']
})
let output = ''
child.stdout.on('data', chunk => { output += chunk })
child.stderr.on('data', chunk => { output += chunk })

const requestOrigin = (path, headers = {}) => new Promise((resolveRequest, rejectRequest) => {
  const request = httpRequest({ host: '127.0.0.1', port: originPort, path, headers }, response => {
    const chunks = []
    response.on('data', chunk => chunks.push(chunk))
    response.on('end', () => resolveRequest({
      status: response.statusCode,
      headers: response.headers,
      text: Buffer.concat(chunks).toString('utf8')
    }))
  })
  request.on('error', rejectRequest)
  request.end()
})

try {
  for (let attempt = 0; attempt < 100 && !output.includes('ANDALUCIA_PRODUCTION_ORIGIN_READY'); attempt += 1) await new Promise(resolveWait => setTimeout(resolveWait, 25))
  assert.match(output, /ANDALUCIA_PRODUCTION_ORIGIN_READY/)

  const local = await requestOrigin('/nested/route', { host: `127.0.0.1:${originPort}` })
  assert.equal(local.status, 200)
  assert.match(local.text, /Andalucia production/)
  assert.equal(local.headers['x-frame-options'], 'DENY')

  const asset = await requestOrigin('/assets/app.js', { host: `127.0.0.1:${originPort}` })
  assert.equal(asset.status, 200)
  assert.match(asset.headers['cache-control'] || '', /immutable/)

  const missingAccess = await requestOrigin('/', { host: 'app.andaluciaops.com' })
  assert.equal(missingAccess.status, 403)

  const wrongHost = await requestOrigin('/', { host: 'attacker.example' })
  assert.equal(wrongHost.status, 421)

  const api = await requestOrigin('/api/health', {
    host: 'app.andaluciaops.com',
    origin: 'https://app.andaluciaops.com',
    'cf-access-jwt-assertion': 'fixture.assertion.value.long-enough',
    'cf-connecting-ip': '198.51.100.24',
    'x-forwarded-proto': 'http'
  })
  assert.equal(api.status, 200)
  assert.deepEqual(JSON.parse(api.text), {
    url: '/api/health',
    origin: 'https://app.andaluciaops.com',
    forwardedHost: 'app.andaluciaops.com',
    forwardedProto: 'https',
    forwardedFor: '198.51.100.24'
  })

  const localApi = await requestOrigin('/api/auth/login', {
    host: `127.0.0.1:${originPort}`,
    origin: 'http://127.0.0.1:8080',
    'x-forwarded-host': 'attacker.example',
    'x-forwarded-proto': 'https'
  })
  assert.equal(localApi.status, 200)
  assert.deepEqual(JSON.parse(localApi.text), {
    url: '/api/auth/login',
    origin: 'http://127.0.0.1:8080',
    forwardedHost: '127.0.0.1',
    forwardedProto: 'http',
    forwardedFor: '127.0.0.1'
  })

  const healthDeadline = AbortSignal.timeout(5_000)
  // A stale response from an earlier process must not stop a new origin.
  await new Promise(resolveWait => setTimeout(resolveWait, 400))
  assert.equal((await requestOrigin('/api/health')).status, 200)
  const markerDir = join(fixture, '.data', 'postgres')
  await mkdir(markerDir, { recursive: true })
  const marker = join(markerDir, 'postmaster.pid')
  await writeFile(marker, 'disposable owner')
  await writeFile(responseFile, JSON.stringify({ requestId, state: 'completed', completedAt: new Date().toISOString() }))
  await new Promise(resolveWait => setTimeout(resolveWait, 400))
  assert.equal((await requestOrigin('/api/health')).status, 200)
  const exited = once(child, 'exit', { signal: healthDeadline })
  await rm(marker)
  assert.deepEqual(await exited, [0, null])
} finally {
  child.kill('SIGTERM')
  backend.close()
  await rm(fixture, { recursive: true, force: true })
}

console.log('production origin security tests passed')
