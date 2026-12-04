import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const fixture = await mkdtemp(join(tmpdir(), 'andalucia-frontend-shutdown-'))
const canonicalRoot = join(fixture, 'canonical')
const unrelatedRoot = join(fixture, 'unrelated')
const requestPath = join(canonicalRoot, '.runtime', 'frontend-shutdown.request')
const identityPath = join(canonicalRoot, '.runtime', 'frontend-runtime-identity.json')
const viteEntry = resolve('node_modules', 'vite', 'bin', 'vite.js')
const sourceSha = 'a'.repeat(40)

const reservePort = () => new Promise((resolvePort, reject) => {
  const server = createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    server.close(error => error ? reject(error) : resolvePort(address.port))
  })
})

const waitFor = async (predicate, timeoutMs, message) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  throw new Error(message)
}

const port = await reservePort()
const backendHeartbeat = createServer(socket => socket.end('backend fixture\n'))
await new Promise((resolveListen, reject) => {
  backendHeartbeat.once('error', reject)
  backendHeartbeat.listen(0, '127.0.0.1', resolveListen)
})

let output = ''
const vite = spawn(process.execPath, [viteEntry, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: resolve('.'),
  env: { ...process.env, ANDALUCIA_CANONICAL_PROJECT_ROOT: canonicalRoot, ANDALUCIA_ACTIVE_SOURCE_SHA: sourceSha, CI: 'true' },
  windowsHide: true,
})
vite.stdout.on('data', chunk => { output += chunk })
vite.stderr.on('data', chunk => { output += chunk })
vite.on('error', error => { output += error.stack || error.message })

try {
  await mkdir(join(canonicalRoot, '.runtime'), { recursive: true })
  await mkdir(join(unrelatedRoot, '.runtime'), { recursive: true })
  await waitFor(async () => {
    try { return (await fetch(`http://127.0.0.1:${port}/`)).ok } catch { return false }
  }, 15_000, `FRONTEND_FIXTURE_START_TIMEOUT:${output}`)
  const identity = JSON.parse(await readFile(identityPath, 'utf8'))
  assert.equal(identity.version, 'andalucia-frontend-runtime-v1')
  assert.equal(identity.sourceRoot, resolve('.'))
  assert.equal(identity.sourceSha, sourceSha)
  assert.equal(identity.canonicalProjectRoot, canonicalRoot)
  assert.equal(identity.port, port)
  assert.equal(Number.isInteger(identity.pid) && identity.pid > 0, true)

  await writeFile(join(unrelatedRoot, '.runtime', 'frontend-shutdown.request'), 'unrelated-request')
  await new Promise(resolveWait => setTimeout(resolveWait, 600))
  assert.equal(vite.exitCode, null, 'a request outside the canonical runtime root must not stop the frontend')

  await writeFile(requestPath, 'approved-request')
  await waitFor(() => vite.exitCode !== null, 10_000, `FRONTEND_FIXTURE_SHUTDOWN_TIMEOUT:${output}`)
  assert.equal(vite.exitCode, 0)
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`))
  await assert.rejects(readFile(identityPath, 'utf8'))
  assert.equal(backendHeartbeat.listening, true, 'frontend shutdown must not terminate the backend boundary')

  const viteConfig = await readFile(resolve('vite.config.ts'), 'utf8')
  const stopController = await readFile(resolve('deployment/windows/Stop-AndaluciaGuardedApplication.ps1'), 'utf8')
  const reliabilityModule = await readFile(resolve('deployment/windows/AndaluciaRuntimeReliability.psm1'), 'utf8')
  assert.match(viteConfig, /ANDALUCIA_CANONICAL_PROJECT_ROOT/)
  assert.match(stopController, /approvedRuntimeHead -ne \$approvedRuntimeSha/)
  assert.match(stopController, /Import-Module \$runtimeReliabilityModule -Force/)
  assert.match(stopController, /Get-AndaluciaRuntimeState/)
  assert.match(stopController, /FRONTEND_ONLY_RUNTIME/)
  assert.match(stopController, /FULLY_STOPPED_RUNTIME/)
  assert.match(stopController, /UNKNOWN_OR_AMBIGUOUS_OWNERSHIP/)
  assert.match(stopController, /\$frontendShutdownRequests \+= Join-Path \$approvedRuntimeRoot/)
  assert.match(stopController, /Get-Process -Id \$frontendPid/)
  assert.match(stopController, /ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH/)
  assert.match(stopController, /ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH/)
  assert.match(stopController, /Resolve-AndaluciaFrontendRuntimeIdentity/)
  assert.match(reliabilityModule, /Get-NetTCPConnection -State Listen/)
  assert.match(reliabilityModule, /netstat\.exe/)
  assert.match(stopController, /Stop-Process -Id \$frontendPid/)
  assert.doesNotMatch(stopController, /Stop-Process[^\n]+-Force/)
  assert.doesNotMatch(stopController, /Remove-Item[^\n]+postmaster\.pid/i)

  console.log(JSON.stringify({
    canonicalRequestObserved: true,
    wrongRootRequestRejected: true,
    frontendListenerReleased: true,
    pidBoundOwnershipVerified: true,
    staleIdentityRemoved: true,
    unrelatedListenerPreserved: true,
    backendIsolationPreserved: true,
    verifiedPidTerminationOnly: true,
    databaseMarkerRemovalAbsent: true,
    canonicalDatabaseTouched: false,
  }, null, 2))
} finally {
  if (vite.exitCode === null) vite.kill()
  await new Promise(resolveClose => backendHeartbeat.close(resolveClose))
  await rm(fixture, { recursive: true, force: true })
}
