import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const modulePath = resolve('deployment/windows/AndaluciaRuntimeReliability.psm1')
const ps = expression => execFileSync('powershell.exe', [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command',
  `Import-Module '${modulePath.replaceAll("'", "''")}' -Force; ${expression}`
], { encoding: 'utf8' }).trim()

const decision = ({ frontend, backend, marker = false, ports = [], task = 'Running' }) => ps(
  `Get-AndaluciaRuntimeRecoveryDecision -FrontendHealthy $${frontend} -BackendHealthy $${backend} -MarkerPresent $${marker} -ActivePorts @(${ports.join(',')}) -TaskState '${task}'`
)

assert.equal(decision({ frontend: true, backend: true }), 'ALREADY_RUNNING')
assert.equal(decision({ frontend: false, backend: true }), 'RECOVER_FRONTEND_ONLY')
assert.equal(decision({ frontend: true, backend: false, marker: false }), 'RECOVER_BACKEND_ONLY')
assert.equal(decision({ frontend: true, backend: false, marker: false, ports: [5173], task: 'Running' }), 'RECOVER_BACKEND_ONLY')
assert.equal(decision({ frontend: true, backend: false, marker: true }), 'BLOCKED_DATABASE_OWNERSHIP_REVIEW')
assert.equal(decision({ frontend: false, backend: false, marker: false, task: 'Ready' }), 'START_GUARDED_RUNTIME')
assert.equal(decision({ frontend: false, backend: false, marker: false, task: 'Running' }), 'WAIT_GUARDED_RUNTIME')
assert.equal(decision({ frontend: false, backend: true, ports: [5173] }), 'BLOCKED_FRONTEND_PORT_OCCUPIED')
assert.equal(decision({ frontend: true, backend: false, ports: [3001] }), 'BLOCKED_BACKEND_PORT_OCCUPIED')

assert.equal(ps("Test-AndaluciaScheduledTaskRunning -State 'Running' -LastTaskResult 267009"), 'True')
assert.equal(ps("Test-AndaluciaScheduledTaskRunning -State 'Ready' -LastTaskResult 267009"), 'True')
assert.equal(ps("Test-AndaluciaScheduledTaskRunning -State 'Ready' -LastTaskResult 1"), 'False')
assert.equal(ps("Get-AndaluciaJobFailureDetail -Output @('System.Management.Automation.RemoteException','Error: BACKUP_WRONG_STORE','Node.js v24.19.0')"), 'BACKUP_WRONG_STORE')

const launcher = await readFile(resolve('deployment/windows/Start-AndaluciaGuardedApplication.ps1'), 'utf8')
const processIsolation = await readFile(resolve('deployment/windows/AndaluciaRuntimeProcessIsolation.psm1'), 'utf8')
const normalStart = await readFile(resolve('deployment/windows/Start-AndaluciaNormalRuntime.ps1'), 'utf8')
const api = await readFile(resolve('src/api.ts'), 'utf8')
const apiClient = await readFile(resolve('src/api-client.ts'), 'utf8')
assert.doesNotMatch(launcher, /\$concurrentlyCommand -k/)
assert.match(launcher, /Start-AndaluciaIsolatedRuntimeProcess -Name api/)
assert.match(launcher, /Start-AndaluciaIsolatedRuntimeProcess -Name client/)
assert.match(launcher, /Start-AndaluciaIsolatedRuntimeProcess -Name origin/)
assert.match(launcher, /originPid=/)
assert.match(launcher, /siblingLeftRunning=true/)
assert.doesNotMatch(launcher, /ordinary Vite exit cannot terminate the database owner/)
assert.match(processIsolation, /Start-Process[\s\S]*-WindowStyle Hidden/)
assert.doesNotMatch(processIsolation, /-NoNewWindow/)
assert.match(normalStart, /RECOVER_FRONTEND_ONLY/)
assert.match(normalStart, /RECOVER_BACKEND_ONLY/)
assert.match(normalStart, /\$env:ANDALUCIA_EXPECTED_CANONICAL_DATA_DIR = \$canonicalData/)
assert.match(normalStart, /Test-Path -LiteralPath \$markerPath/)
assert.match(api, /const request = apiRequest/)
assert.match(apiClient, /export class ApiError extends Error/)
assert.match(apiClient, /const RETRYABLE_READ_STATUS = new Set\(\[429, 502, 503, 504\]\)/)
assert.match(apiClient, /const DEFAULT_READ_TIMEOUT_MS = 15_000/)
assert.match(apiClient, /const DEFAULT_MAX_READ_RETRIES = 2/)
assert.match(apiClient, /method === 'GET' \|\| method === 'HEAD'/)
assert.match(apiClient, /The outcome is unknown; verify the latest record before trying again\./)
assert.doesNotMatch(apiClient, /Start ANDALUCÍA OPERATION|Database recovery is not required|Failed to fetch/)
assert.doesNotMatch(api, /apiConnectionErrorMessage|fetchWithConnectionDiagnostic/)

console.log(JSON.stringify({
  healthyNoOp: true,
  frontendOnlyRecovery: true,
  backendReleasedOwnershipRecovery: true,
  simultaneousStoppedRuntimeRecovery: true,
  activeOwnershipRejected: true,
  occupiedPortsRejected: true,
  scheduledTaskRunningCodeRecognized: true,
  backupFailureClassificationPreserved: true,
  frontendBackendLifecycleDecoupled: true,
  structuredConnectionDiagnostic: true,
  boundedIdempotentReadRetryPolicy: true,
  mutationOutcomeUncertaintyPreserved: true,
  canonicalDatabaseTouched: false,
}, null, 2))
