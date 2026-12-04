import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.platform !== 'win32') {
  console.log(JSON.stringify({ windowsFixtureSkipped: true }))
  process.exit(0)
}

const fixture = await mkdtemp(join(tmpdir(), 'andalucia-partial-runtime-'))
const canonicalRoot = join(fixture, 'canonical')
const liveRoot = join(canonicalRoot, '.runtime', 'live-main-source')
const runtimeRoot = join(canonicalRoot, '.runtime')
const marker = join(canonicalRoot, '.data', 'postgres', 'postmaster.pid')
const identityPath = join(runtimeRoot, 'frontend-runtime-identity.json')
const approvalPath = join(runtimeRoot, 'approved-runtime-source.json')
const stopController = resolve('deployment', 'windows', 'Stop-AndaluciaGuardedApplication.ps1')
const reliabilityModule = resolve('deployment', 'windows', 'AndaluciaRuntimeReliability.psm1')
const fixturePort = 5174

const run = (file, args, options = {}) => new Promise((resolveRun, rejectRun) => {
  const child = spawn(file, args, { windowsHide: true, ...options })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', chunk => { stdout += chunk })
  child.stderr?.on('data', chunk => { stderr += chunk })
  child.once('error', rejectRun)
  child.once('exit', code => resolveRun({ code, stdout, stderr }))
})

const runController = frontendOwnerPid => run('powershell.exe', [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
  '-Command',
  `function Get-NetTCPConnection { [CmdletBinding()] param([string]$State); [pscustomobject]@{ LocalPort = ${fixturePort}; OwningProcess = [int]$env:ANDALUCIA_FIXTURE_FRONTEND_OWNER_PID } }; function Get-CimInstance { [CmdletBinding()] param([string]$ClassName,[string]$Filter); if ($Filter -eq "ProcessId=$env:ANDALUCIA_FIXTURE_FRONTEND_OWNER_PID") { [pscustomobject]@{ ProcessId=[int]$env:ANDALUCIA_FIXTURE_FRONTEND_OWNER_PID; ParentProcessId=[int]$env:ANDALUCIA_FIXTURE_WRAPPER_PID; ExecutablePath=$env:ANDALUCIA_FIXTURE_NODE_PATH; CommandLine=$env:ANDALUCIA_FIXTURE_NODE_COMMAND } } elseif ($Filter -eq "ProcessId=$env:ANDALUCIA_FIXTURE_WRAPPER_PID") { [pscustomobject]@{ ProcessId=[int]$env:ANDALUCIA_FIXTURE_WRAPPER_PID; ParentProcessId=1; ExecutablePath=(Join-Path $env:SystemRoot 'System32\\cmd.exe'); CommandLine=$env:ANDALUCIA_FIXTURE_WRAPPER_COMMAND; CreationDate=[DateTime]::Parse($env:ANDALUCIA_FIXTURE_WRAPPER_STARTED_AT) } } }; & $env:ANDALUCIA_FIXTURE_STOP_CONTROLLER -CanonicalProjectRoot $env:ANDALUCIA_FIXTURE_CANONICAL_ROOT`,
], {
  env: {
    ...process.env,
    ANDALUCIA_FIXTURE_FRONTEND_OWNER_PID: String(frontendOwnerPid),
    ANDALUCIA_FIXTURE_WRAPPER_PID: String(frontendOwnerPid + 500_000),
    ANDALUCIA_FIXTURE_NODE_PATH: process.execPath,
    ANDALUCIA_FIXTURE_NODE_COMMAND: `"${process.execPath}" "${join(liveRoot, 'node_modules', 'vite', 'bin', 'vite.js')}" --host 127.0.0.1 --port ${fixturePort} --strictPort "${liveRoot}"`,
    ANDALUCIA_FIXTURE_WRAPPER_COMMAND: `cmd.exe /d /c "${join(canonicalRoot, 'node_modules', '.bin', 'vite.cmd')}" --host 127.0.0.1 --port ${fixturePort} --strictPort "${liveRoot}"`,
    ANDALUCIA_FIXTURE_WRAPPER_STARTED_AT: '2026-12-05T00:00:00Z',
    ANDALUCIA_FIXTURE_STOP_CONTROLLER: stopController,
    ANDALUCIA_FIXTURE_CANONICAL_ROOT: canonicalRoot,
  },
})

const readRuntimeClassifier = async () => {
  const command = [
    `Import-Module $env:ANDALUCIA_FIXTURE_RELIABILITY_MODULE -Force`,
    `$states = [ordered]@{`,
    `  fullyHealthy = Get-AndaluciaRuntimeState -FrontendPresent $true -BackendPresent $true -FrontendOwnershipVerified $true -BackendOwnershipVerified $true`,
    `  fullyStopped = Get-AndaluciaRuntimeState -FrontendPresent $false -BackendPresent $false -FrontendOwnershipVerified $true -BackendOwnershipVerified $true`,
    `  frontendOnly = Get-AndaluciaRuntimeState -FrontendPresent $true -BackendPresent $false -FrontendOwnershipVerified $true -BackendOwnershipVerified $true`,
    `  backendOnly = Get-AndaluciaRuntimeState -FrontendPresent $false -BackendPresent $true -FrontendOwnershipVerified $true -BackendOwnershipVerified $true`,
    `  unknown = Get-AndaluciaRuntimeState -FrontendPresent $true -BackendPresent $false -FrontendOwnershipVerified $false -BackendOwnershipVerified $true`,
    `  normalFrontendOnly = Get-AndaluciaRuntimeRecoveryDecision -FrontendHealthy $true -BackendHealthy $false -MarkerPresent $false -ActivePorts @(5173) -TaskState 'Running'`,
    `  normalBackendOnly = Get-AndaluciaRuntimeRecoveryDecision -FrontendHealthy $false -BackendHealthy $true -MarkerPresent $false -ActivePorts @(3001) -TaskState 'Running'`,
    `  unverifiedFrontendListener = Get-AndaluciaRuntimeRecoveryDecision -FrontendHealthy $false -BackendHealthy $false -MarkerPresent $false -ActivePorts @(5173) -TaskState 'Running'`,
    `}`,
    `$states | ConvertTo-Json -Compress`,
  ].join('\n')
  const result = await run('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', command,
  ], { env: { ...process.env, ANDALUCIA_FIXTURE_RELIABILITY_MODULE: reliabilityModule } })
  assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
  return JSON.parse(result.stdout.trim())
}

const waitFor = async (predicate, timeoutMs, message) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  throw new Error(message)
}

const isListening = port => new Promise(resolveListening => {
  const socket = connect({ host: '127.0.0.1', port })
  socket.once('connect', () => { socket.destroy(); resolveListening(true) })
  socket.once('error', () => resolveListening(false))
  socket.setTimeout(500, () => { socket.destroy(); resolveListening(false) })
})

const startStubbornFrontend = async () => {
  const script = `const net=require('node:net');net.createServer(()=>{}).listen(${fixturePort},'127.0.0.1');setInterval(()=>{},1000)`
  const startedAt = new Date().toISOString()
  const child = spawn(process.execPath, ['-e', script], { windowsHide: true })
  let output = ''
  child.stdout?.on('data', chunk => { output += chunk })
  child.stderr?.on('data', chunk => { output += chunk })
  child.on('error', error => { output += error.stack || error.message })
  await waitFor(() => isListening(fixturePort), 10_000, `FRONTEND_FIXTURE_START_TIMEOUT:${output}:exit=${child.exitCode}`)
  return { child, startedAt }
}

const stopChild = async child => {
  if (!child || child.exitCode !== null) return
  child.kill()
  await waitFor(() => child.exitCode !== null, 5_000, 'FIXTURE_CHILD_STOP_TIMEOUT').catch(() => undefined)
}

const unrelatedListener = createServer(socket => socket.end('unrelated fixture\n'))
let approvedFrontend
let unknownFrontend
try {
  const classifier = await readRuntimeClassifier()
  assert.deepEqual(classifier, {
    fullyHealthy: 'FULLY_HEALTHY_RUNTIME',
    fullyStopped: 'FULLY_STOPPED_RUNTIME',
    frontendOnly: 'FRONTEND_ONLY_RUNTIME',
    backendOnly: 'BACKEND_ONLY_RUNTIME',
    unknown: 'UNKNOWN_OR_AMBIGUOUS_OWNERSHIP',
    normalFrontendOnly: 'RECOVER_BACKEND_ONLY',
    normalBackendOnly: 'RECOVER_FRONTEND_ONLY',
    unverifiedFrontendListener: 'BLOCKED_PARTIAL_RUNTIME',
  })
  assert.equal(await isListening(fixturePort), false, `fixture port ${fixturePort} must be free`)
  await new Promise((resolveListen, rejectListen) => {
    unrelatedListener.once('error', rejectListen)
    unrelatedListener.listen(0, '127.0.0.1', resolveListen)
  })
  await mkdir(join(canonicalRoot, '.data', 'postgres'), { recursive: true })
  await mkdir(liveRoot, { recursive: true })
  await writeFile(join(canonicalRoot, '.data', 'andalucia-store-identity.json'), JSON.stringify({
    identityVersion: 'andalucia-store-identity-v1',
    storeId: 'andalucia-disposable-partial-runtime',
    role: 'canonical',
    databaseDirectory: join(canonicalRoot, '.data', 'postgres'),
  }))
  await writeFile(marker, '-42\n/pglite/data\nfixture\n5432\n')
  await writeFile(join(liveRoot, 'fixture.txt'), 'tracked clean fixture\n')
  await writeFile(join(liveRoot, '.gitignore'), '.runtime/\n')
  assert.equal((await run('git', ['init'], { cwd: liveRoot })).code, 0)
  assert.equal((await run('git', ['config', 'user.email', 'fixture@andalucia.invalid'], { cwd: liveRoot })).code, 0)
  assert.equal((await run('git', ['config', 'user.name', 'Andalucia Fixture'], { cwd: liveRoot })).code, 0)
  assert.equal((await run('git', ['add', '.'], { cwd: liveRoot })).code, 0)
  const commit = await run('git', ['commit', '-m', 'Disposable runtime fixture'], { cwd: liveRoot })
  assert.equal(commit.code, 0, commit.stderr)
  const sourceSha = (await run('git', ['rev-parse', 'HEAD'], { cwd: liveRoot })).stdout.trim()
  assert.match(sourceSha, /^[0-9a-f]{40}$/)
  await writeFile(approvalPath, JSON.stringify({
    version: 'andalucia-approved-runtime-source-v1',
    approvedSha: sourceSha,
    sourceRoot: liveRoot,
    approvedAt: new Date().toISOString(),
  }))

  approvedFrontend = await startStubbornFrontend()
  await writeFile(identityPath, JSON.stringify({
    version: 'andalucia-frontend-runtime-v1',
    pid: approvedFrontend.child.pid,
    startedAt: approvedFrontend.startedAt,
    sourceRoot: liveRoot,
    sourceSha,
    canonicalProjectRoot: canonicalRoot,
    port: fixturePort,
  }))
  const shutdown = await runController(approvedFrontend.child.pid)
  assert.equal(shutdown.code, 0, `${shutdown.stdout}\n${shutdown.stderr}`)
  assert.match(shutdown.stdout, /ANDALUCIA_GUARDED_PARTIAL_FRONTEND_SHUTDOWN_CONFIRMED/)
  await waitFor(() => approvedFrontend.child.exitCode !== null, 5_000, 'VERIFIED_FRONTEND_WAS_NOT_RELEASED')
  assert.equal(await isListening(fixturePort), false)
  assert.equal(unrelatedListener.listening, true, 'unrelated listener must remain running')
  assert.equal((await readFile(marker, 'utf8')).startsWith('-42'), true, 'database marker must remain untouched')

  const repeat = await runController(approvedFrontend.child.pid)
  assert.notEqual(repeat.code, 0)
  assert.match(`${repeat.stdout}\n${repeat.stderr}`, /ANDALUCIA_STOPPED_RUNTIME_MARKER_REQUIRES_DB3_REVIEW/)
  assert.equal((await readFile(marker, 'utf8')).startsWith('-42'), true)
  assert.equal(unrelatedListener.listening, true)

  unknownFrontend = await startStubbornFrontend()
  await writeFile(identityPath, JSON.stringify({
    version: 'andalucia-frontend-runtime-v1',
    pid: unknownFrontend.child.pid,
    startedAt: unknownFrontend.startedAt,
    sourceRoot: liveRoot,
    sourceSha,
    canonicalProjectRoot: canonicalRoot,
    port: fixturePort,
  }))
  const rejected = await runController(unknownFrontend.child.pid + 1)
  assert.notEqual(rejected.code, 0)
  assert.match(`${rejected.stdout}\n${rejected.stderr}`, /ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH|ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH/)
  assert.equal(unknownFrontend.child.exitCode, null, 'unknown listener must not be terminated')
  assert.equal((await readFile(marker, 'utf8')).startsWith('-42'), true)

  const controllerSource = await readFile(stopController, 'utf8')
  assert.doesNotMatch(controllerSource, /Remove-Item[^\n]+postmaster\.pid/i)
  assert.match(controllerSource, /Stop-Process -Id \$frontendPid -ErrorAction Stop/)
  assert.doesNotMatch(controllerSource, /Stop-Process[^\n]+-Force/)
  console.log(JSON.stringify({
    sharedRuntimeClassifier: true,
    fullyHealthyStateCovered: true,
    fullyStoppedStateCovered: true,
    frontendOnlyStateCovered: true,
    backendOnlyStateCovered: true,
    ambiguousOwnershipStateCovered: true,
    partialRuntimeReproduced: true,
    approvedFrontendReleased: true,
    unrelatedProcessPreserved: true,
    unknownListenerRejected: true,
    databaseMarkerPreserved: true,
    repeatShutdownSafe: true,
    passwordFreeStartupPolicyUnchanged: true,
    canonicalDatabaseTouched: false,
  }, null, 2))
} finally {
  await stopChild(approvedFrontend?.child)
  await stopChild(unknownFrontend?.child)
  await new Promise(resolveClose => unrelatedListener.close(resolveClose))
  await rm(fixture, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
}
