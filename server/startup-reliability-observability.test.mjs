import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { acknowledgeGuardedStartupHealth } from './guarded-startup-observability.ts'
import { publicDatabaseHealth } from './database-protection.ts'

const root = resolve('.')
const fixture = await mkdtemp(join(tmpdir(), 'andalucia-startup-observability-'))
try {
  const log = join(fixture, 'guarded-startup.jsonl')
  await writeFile(log, [
    JSON.stringify({ version: 'andalucia-guarded-startup-v1', recordedAt: '2026-11-08T00:00:00.000Z', state: 'STARTING', detail: 'old attempt' }),
    JSON.stringify({ version: 'andalucia-guarded-startup-v1', recordedAt: '2026-11-08T00:00:01.000Z', state: 'FAILED', detail: 'OLD_FAILURE' }),
    JSON.stringify({ version: 'andalucia-guarded-startup-v1', recordedAt: '2026-11-08T01:00:00.000Z', state: 'STARTING', detail: 'current attempt' }),
    JSON.stringify({ version: 'andalucia-guarded-startup-v1', recordedAt: '2026-11-08T01:00:01.000Z', state: 'FAILED', detail: 'FIRST_CURRENT_FATAL' })
  ].join('\n') + '\n')

  const diagnostic = JSON.parse(execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', resolve('deployment/windows/Get-AndaluciaStartupDiagnostic.ps1'), '-RepositoryRoot', root, '-StartupLogPath', log, '-NoLiveProbe'], { encoding: 'utf8' }))
  assert.equal(diagnostic.firstFatalError.cause, 'FIRST_CURRENT_FATAL')
  assert.equal(diagnostic.frontend.status, 'NOT_CHECKED')
  assert.equal(diagnostic.backend.status, 'NOT_CHECKED')
  assert.equal(diagnostic.authentication.status, 'NOT_CHECKED')
  assert.equal(diagnostic.bindings.frontend.status, 'NOT_CHECKED')
  assert.equal(diagnostic.database.schema, 'UNKNOWN_WHILE_BACKEND_OFFLINE')

  const acknowledged = acknowledgeGuardedStartupHealth({ sha: 'a'.repeat(40), branch: 'main', storeId: 'andalucia-canonical-live', schema: '027', databaseStatus: 'HEALTHY' }, log)
  assert.equal(acknowledged, true)
  const records = (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.equal(records.at(-1).state, 'HEALTH_ACKNOWLEDGED')
  assert.match(records.at(-1).detail, /storeId=andalucia-canonical-live/)

  const publicHealth = publicDatabaseHealth({ status: 'HEALTHY', storeId: 'andalucia-canonical-live', storeRole: 'canonical', migrationVersion: '027', migrationRequired: false, recoveryRequired: false, lastVerifiedBackup: null, checks: [] })
  assert.equal(publicHealth.storeId, 'andalucia-canonical-live', 'the protected pre-shutdown binding must receive the canonical store identity')

  const launcher = await readFile(resolve('deployment/windows/Start-AndaluciaGuardedApplication.ps1'), 'utf8')
  assert.match(launcher, /ANDALUCIA_GUARDED_STARTUP_LOG/)
  assert.match(launcher, /Tee-Object -FilePath \$runtimeOutputLog/)
  assert.match(launcher, /firstFatal=/)
  assert.match(launcher, /RUNTIME_COMPONENTS_STARTED/)
  assert.match(launcher, /RUNTIME_COMPONENT_EXITED/)
  assert.match(launcher, /siblingLeftRunning=true/)
  assert.doesNotMatch(launcher, /boundedMaximum=2/)

  const diagnosticSource = await readFile(resolve('deployment/windows/Get-AndaluciaStartupDiagnostic.ps1'), 'utf8')
  assert.match(diagnosticSource, /http:\/\/\[::1\]:5173\//)
  assert.match(diagnosticSource, /api\/auth\/bootstrap-status/)
  assert.match(diagnosticSource, /Get-ListenerOwnership 5173/)
  assert.match(diagnosticSource, /Get-AndaluciaApprovedSourceState/)
  assert.match(diagnosticSource, /RUNTIME_TERMINATED_WITHOUT_FINAL_RECORD/)
  assert.match(diagnosticSource, /Test-AndaluciaScheduledTaskRunning/)
  assert.match(diagnosticSource, /frontend\.status -eq 'HEALTHY'[\s\S]*backend\.status -eq 'HEALTHY'/)

  const canonicalFixture = join(fixture, 'canonical')
  const sourceFixture = join(fixture, 'runtime-source')
  await mkdir(join(canonicalFixture, '.runtime'), { recursive: true })
  await mkdir(sourceFixture, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: sourceFixture })
  execFileSync('git', ['config', 'user.email', 'synthetic@example.invalid'], { cwd: sourceFixture })
  execFileSync('git', ['config', 'user.name', 'Synthetic Test'], { cwd: sourceFixture })
  await writeFile(join(sourceFixture, 'approved.txt'), 'approved runtime source\n')
  execFileSync('git', ['add', '.'], { cwd: sourceFixture })
  execFileSync('git', ['commit', '-m', 'approved source'], { cwd: sourceFixture })
  const approvedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceFixture, encoding: 'utf8' }).trim()
  execFileSync('git', ['update-ref', 'refs/remotes/origin/main', approvedSha], { cwd: sourceFixture })
  execFileSync('git', ['switch', '--detach', approvedSha], { cwd: sourceFixture })
  await writeFile(join(canonicalFixture, '.runtime', 'approved-runtime-source.json'), JSON.stringify({ version: 'andalucia-approved-runtime-source-v1', approvedSha, sourceRoot: sourceFixture }))
  const resolverCommand = `. '${resolve('deployment/windows/Resolve-AndaluciaApprovedSource.ps1').replaceAll("'", "''")}'; Get-AndaluciaApprovedSourceState -ProjectRoot '${sourceFixture.replaceAll("'", "''")}' -CanonicalProjectRoot '${canonicalFixture.replaceAll("'", "''")}' | ConvertTo-Json -Compress`
  const isolatedSource = JSON.parse(execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', resolverCommand], { encoding: 'utf8' }))
  assert.equal(isolatedSource.Mode, 'verified_isolated_main')
  assert.equal(isolatedSource.Sha, approvedSha)

  const activation = await readFile(resolve('deployment/windows/Invoke-AndaluciaApprovedUiActivation.ps1'), 'utf8')
  const preflight = activation.indexOf('$preflightOutput = & powershell.exe @preflightArguments')
  const administratorGate = activation.indexOf('GUARDED_ACTIVATION_ADMINISTRATOR_REQUIRED_BEFORE_SHUTDOWN')
  const requiredPathsGate = activation.indexOf('GUARDED_ACTIVATION_REQUIRED_PATH_MISSING_BEFORE_SHUTDOWN')
  const taskGate = activation.indexOf('GUARDED_RUNTIME_TASK_NOT_READY_BEFORE_SHUTDOWN')
  const stop = activation.indexOf('& powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $stopScript')
  const start = activation.indexOf('Start-ScheduledTask -TaskName $runtimeTaskName')
  assert.ok(preflight > -1 && stop > preflight && start > stop, 'candidate preflight must finish before a healthy runtime can be stopped or replaced')
  assert.ok(administratorGate > preflight && administratorGate < stop, 'administrator privilege must be proven before a healthy runtime is stopped')
  assert.ok(requiredPathsGate > administratorGate && requiredPathsGate < stop, 'required activation files must be proven before a healthy runtime is stopped')
  assert.ok(taskGate > requiredPathsGate && taskGate < stop, 'scheduled-task readiness must be proven before a healthy runtime is stopped')
  assert.ok(activation.indexOf('STOPPED_RUNTIME_MAINTENANCE_AUTHORIZATION_REQUIRED_BEFORE_SHUTDOWN') < stop, 'stopped-runtime authorization availability must be proven before shutdown')
  assert.match(activation, /GUARDED_START_HEALTH_VERIFICATION_FAILED; guarded recovery authorization is required before any retry/)

  console.log(JSON.stringify({ latestAttemptFatalSelected: true, durableHealthAcknowledgement: true, canonicalStoreHealthBinding: true, nativeRuntimeOutputCaptured: true, preflightBeforeShutdown: true, administratorBeforeShutdown: true, requiredPathsBeforeShutdown: true, scheduledTaskBeforeShutdown: true, failedActivationRequiresGuardedRecovery: true, canonicalDatabaseTouched: false }, null, 2))
} finally {
  await rm(fixture, { recursive: true, force: true })
}
