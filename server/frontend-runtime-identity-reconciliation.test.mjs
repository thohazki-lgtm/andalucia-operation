import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.platform !== 'win32') {
  console.log(JSON.stringify({ windowsFixtureSkipped: true }))
  process.exit(0)
}

const fixture = await mkdtemp(join(tmpdir(), 'andalucia-frontend-identity-'))
const canonicalRoot = join(fixture, 'canonical')
const sourceRoot = join(fixture, 'approved-source')
const runtimeRoot = join(canonicalRoot, '.runtime')
const identityPath = join(runtimeRoot, 'frontend-runtime-identity.json')
const markerPath = join(canonicalRoot, '.data', 'postgres', 'postmaster.pid')
const modulePath = resolve('deployment', 'windows', 'AndaluciaRuntimeReliability.psm1')
const preflightPath = resolve('deployment', 'windows', 'Test-AndaluciaGuardedUiActivation.ps1')
const stopPath = resolve('deployment', 'windows', 'Stop-AndaluciaGuardedApplication.ps1')

const run = (file, args, options = {}) => new Promise((resolveRun, rejectRun) => {
  const child = spawn(file, args, { windowsHide: true, ...options })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', chunk => { stdout += chunk })
  child.stderr?.on('data', chunk => { stderr += chunk })
  child.once('error', rejectRun)
  child.once('exit', code => resolveRun({ code, stdout, stderr }))
})

const waitFor = async (predicate, timeoutMs, message) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  throw new Error(message)
}

const reservePort = () => new Promise((resolvePort, rejectPort) => {
  const server = createServer()
  server.once('error', rejectPort)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    server.close(error => error ? rejectPort(error) : resolvePort(address.port))
  })
})

const isListening = port => new Promise(resolveListening => {
  const socket = connect({ host: '127.0.0.1', port })
  socket.once('connect', () => { socket.destroy(); resolveListening(true) })
  socket.once('error', () => resolveListening(false))
  socket.setTimeout(400, () => { socket.destroy(); resolveListening(false) })
})

const invokeResolver = (pid, sha, mode = 'read', ambiguousPid = 0) => {
  const listenerRows = ambiguousPid
    ? `@([pscustomobject]@{ LocalPort = 5174; OwningProcess = ${pid} },[pscustomobject]@{ LocalPort = 5174; OwningProcess = ${ambiguousPid} })`
    : `@([pscustomobject]@{ LocalPort = 5174; OwningProcess = ${pid} })`
  const reconcile = mode === 'write' ? ' -ReconcileMissing' : ''
  const command = [
    `function Get-NetTCPConnection { [CmdletBinding()] param([string]$State); ${listenerRows} }`,
    `function Get-CimInstance { [CmdletBinding()] param([string]$ClassName,[string]$Filter); if ($Filter -eq "ProcessId=$env:ANDALUCIA_FIXTURE_FRONTEND_PID") { [pscustomobject]@{ ProcessId=[int]$env:ANDALUCIA_FIXTURE_FRONTEND_PID; ParentProcessId=[int]$env:ANDALUCIA_FIXTURE_WRAPPER_PID; ExecutablePath=$env:ANDALUCIA_FIXTURE_NODE; CommandLine=$env:ANDALUCIA_FIXTURE_NODE_COMMAND } } elseif ($Filter -eq "ProcessId=$env:ANDALUCIA_FIXTURE_WRAPPER_PID") { [pscustomobject]@{ ProcessId=[int]$env:ANDALUCIA_FIXTURE_WRAPPER_PID; ParentProcessId=1; ExecutablePath=(Join-Path $env:SystemRoot 'System32\\cmd.exe'); CommandLine=$env:ANDALUCIA_FIXTURE_WRAPPER_COMMAND; CreationDate=[DateTime]::Parse($env:ANDALUCIA_FIXTURE_WRAPPER_STARTED_AT) } } }`,
    `Import-Module $env:ANDALUCIA_FIXTURE_MODULE -Force`,
    `$result = Resolve-AndaluciaFrontendRuntimeIdentity -CanonicalProjectRoot $env:ANDALUCIA_FIXTURE_CANONICAL_ROOT -ExpectedSourceRoot $env:ANDALUCIA_FIXTURE_SOURCE_ROOT -ExpectedSourceSha '${sha}'${reconcile}`,
    `$result | Select-Object State,@{Name='Pid';Expression={[int]$_.Identity.pid}},@{Name='SourceSha';Expression={[string]$_.Identity.sourceSha}},@{Name='WrapperPid';Expression={[int]$_.Identity.wrapperPid}} | ConvertTo-Json -Compress`,
  ].join('\n')
  return run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', command], {
    env: {
      ...process.env,
      ANDALUCIA_FIXTURE_MODULE: modulePath,
      ANDALUCIA_FIXTURE_CANONICAL_ROOT: canonicalRoot,
      ANDALUCIA_FIXTURE_SOURCE_ROOT: sourceRoot,
      ANDALUCIA_FIXTURE_FRONTEND_PID: String(pid),
      ANDALUCIA_FIXTURE_WRAPPER_PID: String(pid + 500_000),
      ANDALUCIA_FIXTURE_NODE: process.execPath,
      ANDALUCIA_FIXTURE_NODE_COMMAND: `"${process.execPath}" "${join(sourceRoot, 'node_modules', 'vite', 'bin', 'vite.js')}" --host 127.0.0.1 --port 5174 --strictPort "${sourceRoot}"`,
      ANDALUCIA_FIXTURE_WRAPPER_COMMAND: `cmd.exe /d /c "${join(sourceRoot, 'node_modules', '.bin', 'vite.cmd')}" --host 127.0.0.1 --port 5174 --strictPort "${sourceRoot}"`,
      ANDALUCIA_FIXTURE_WRAPPER_STARTED_AT: '2026-12-05T00:00:00Z',
    },
  })
}

let frontend
let frontendPid = 0
try {
  await mkdir(join(sourceRoot, 'node_modules', '.bin'), { recursive: true })
  await mkdir(join(sourceRoot, 'node_modules', 'vite', 'bin'), { recursive: true })
  await mkdir(join(canonicalRoot, '.data', 'postgres'), { recursive: true })
  await mkdir(runtimeRoot, { recursive: true })
  await writeFile(markerPath, '-42\n/disposable/fixture\n')

  const fixtureVite = `const http=require('node:http');const port=Number(process.argv[process.argv.indexOf('--port')+1]);http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('fixture')}).listen(port,'127.0.0.1');setInterval(()=>{},1000)`
  await writeFile(join(sourceRoot, 'node_modules', 'vite', 'bin', 'vite.js'), fixtureVite)
  await writeFile(join(sourceRoot, 'node_modules', '.bin', 'vite.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0\\..\\vite\\bin\\vite.js" %*\r\n`)
  await writeFile(join(sourceRoot, 'fixture.txt'), 'approved disposable frontend source\n')
  assert.equal((await run('git', ['init'], { cwd: sourceRoot })).code, 0)
  assert.equal((await run('git', ['config', 'user.email', 'fixture@andalucia.invalid'], { cwd: sourceRoot })).code, 0)
  assert.equal((await run('git', ['config', 'user.name', 'Andalucia Fixture'], { cwd: sourceRoot })).code, 0)
  assert.equal((await run('git', ['add', '.'], { cwd: sourceRoot })).code, 0)
  assert.equal((await run('git', ['commit', '-m', 'Disposable approved frontend'], { cwd: sourceRoot })).code, 0)
  const sourceSha = (await run('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot })).stdout.trim()
  assert.match(sourceSha, /^[0-9a-f]{40}$/)

  const port = 5174
  assert.equal(await isListening(port), false, 'fixture port 5174 must be free')
  const viteEntry = join(sourceRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  frontend = spawn(process.execPath, [viteEntry, '--host', '127.0.0.1', '--port', String(port), '--strictPort', sourceRoot], { cwd: sourceRoot, windowsHide: true })
  let output = ''
  frontend.stdout?.on('data', chunk => { output += chunk })
  frontend.stderr?.on('data', chunk => { output += chunk })
  await waitFor(() => isListening(port), 10_000, `FRONTEND_FIXTURE_START_TIMEOUT:${output}`)
  frontendPid = frontend.pid
  assert.ok(frontendPid > 0)

  const readOnly = await invokeResolver(frontendPid, sourceSha)
  assert.equal(readOnly.code, 0, `${readOnly.stdout}\n${readOnly.stderr}`)
  assert.equal(JSON.parse(readOnly.stdout.trim()).State, 'RECONCILIATION_READY')
  await assert.rejects(stat(identityPath), /ENOENT/)

  const reconcile = await invokeResolver(frontendPid, sourceSha, 'write')
  assert.equal(reconcile.code, 0, `${reconcile.stdout}\n${reconcile.stderr}`)
  const reconciliation = JSON.parse(reconcile.stdout.trim())
  assert.equal(reconciliation.State, 'RECONCILED')
  assert.equal(reconciliation.Pid, frontendPid)
  assert.equal(reconciliation.SourceSha, sourceSha)
  assert.ok(reconciliation.WrapperPid > 0)
  const identity = JSON.parse(await readFile(identityPath, 'utf8'))
  assert.equal(identity.pid, frontendPid)
  assert.equal(identity.sourceRoot, sourceRoot)
  assert.equal(identity.canonicalProjectRoot, canonicalRoot)
  assert.equal(identity.reconciled, true)

  const repeated = await invokeResolver(frontendPid, sourceSha, 'write')
  assert.equal(repeated.code, 0, `${repeated.stdout}\n${repeated.stderr}`)
  assert.equal(JSON.parse(repeated.stdout.trim()).State, 'VERIFIED')

  const wrongSha = await invokeResolver(frontendPid, 'f'.repeat(40))
  assert.notEqual(wrongSha.code, 0)
  assert.match(`${wrongSha.stdout}\n${wrongSha.stderr}`, /ANDALUCIA_FRONTEND_RUNTIME_APPROVAL_INVALID/)

  const unrelated = await invokeResolver(frontendPid + 100_000, sourceSha)
  assert.notEqual(unrelated.code, 0)
  assert.match(`${unrelated.stdout}\n${unrelated.stderr}`, /ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH|ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH/)

  const ambiguous = await invokeResolver(frontendPid, sourceSha, 'read', frontendPid + 1)
  assert.notEqual(ambiguous.code, 0)
  assert.match(`${ambiguous.stdout}\n${ambiguous.stderr}`, /ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH/)
  assert.equal((await readFile(markerPath, 'utf8')).startsWith('-42'), true)

  const preflight = await readFile(preflightPath, 'utf8')
  const stopController = await readFile(stopPath, 'utf8')
  assert.match(preflight, /Resolve-AndaluciaFrontendRuntimeIdentity/)
  assert.doesNotMatch(preflight, /Resolve-AndaluciaFrontendRuntimeIdentity[^\n]+-ReconcileMissing/)
  assert.match(stopController, /Resolve-AndaluciaFrontendRuntimeIdentity[^\n]+-ReconcileMissing/)
  assert.doesNotMatch(stopController, /Remove-Item[^\n]+postmaster\.pid/i)

  console.log(JSON.stringify({
    missingIdentityReproduced: true,
    readOnlyPreflightReportsReconciliationReady: true,
    controlledReconciliationSucceeded: true,
    repeatedReconciliationIdempotent: true,
    sourceShaMismatchRejected: true,
    unrelatedProcessRejected: true,
    ambiguousOwnershipRejected: true,
    wrapperChildRelationshipVerified: true,
    preflightShutdownConsistency: true,
    databaseMarkerPreserved: true,
  }, null, 2))
} finally {
  if (frontendPid > 0) {
    try { process.kill(frontendPid) } catch { /* Fixture process may already be gone. */ }
  }
  if (frontend && frontend.exitCode === null) frontend.kill()
  await waitFor(() => !frontend || frontend.exitCode !== null, 5_000, 'FIXTURE_FRONTEND_STOP_TIMEOUT').catch(() => undefined)
  await rm(fixture, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
}
