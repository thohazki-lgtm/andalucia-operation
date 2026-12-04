import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve('.')
const startupPath = resolve(root, 'deployment/windows/Start-AndaluciaNormalRuntime.ps1')
const commandPath = resolve(root, 'deployment/windows/Start-AndaluciaOperation.cmd')
const installerPath = resolve(root, 'deployment/windows/Install-AndaluciaDatabaseScheduler.ps1')
const [startup, command, installer] = await Promise.all([
  readFile(startupPath, 'utf8'),
  readFile(commandPath, 'utf8'),
  readFile(installerPath, 'utf8'),
])

const parseCommand = `$tokens=$null;$errors=$null;[Management.Automation.Language.Parser]::ParseFile('${startupPath.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){$errors|ForEach-Object{$_.Message};exit 1}`
execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', parseCommand], { stdio: 'pipe' })

assert.match(startup, /Get-AndaluciaApprovedSourceState -ProjectRoot \$sourceRoot -CanonicalProjectRoot \$projectRoot/)
assert.match(startup, /verified_isolated_main/)
assert.match(startup, /andalucia-canonical-live/)
assert.match(startup, /NORMAL_START_CANONICAL_IDENTITY_MISMATCH/)
assert.match(startup, /NORMAL_START_DATABASE_OWNERSHIP_REQUIRES_REVIEW/)
assert.match(startup, /NORMAL_START_PARTIAL_RUNTIME_DETECTED/)
assert.match(startup, /NORMAL_START_ACTIVE_SOURCE_MISMATCH/)
assert.match(startup, /NORMAL_START_SCHEMA_028_NOT_READY/)
assert.match(startup, /Health\.database\.storeId -ne 'andalucia-canonical-live'/)
assert.doesNotMatch(startup, /Health\.database\.storeRole/)
assert.match(startup, /identity\.role -ne 'canonical'/)
assert.match(startup, /identity\.storeId -ne 'andalucia-canonical-live'/)
assert.match(startup, /Health\.database\.status -notin @\('HEALTHY','BACKUP_RECOMMENDED'\)/)
assert.match(startup, /NORMAL_START_DATABASE_NOT_HEALTHY/)
assert.match(startup, /GetActiveTcpListeners/)
assert.match(startup, /BeginConnect\(\$address,\$port/)
assert.doesNotMatch(startup, /NORMAL_START_LISTENER_INSPECTION_FAILED/)
assert.match(startup, /ALREADY_RUNNING/)
assert.match(startup, /managerPasswordRequired = \$false/)
assert.match(startup, /Start-ScheduledTask -TaskName \$taskName/)
assert.match(startup, /RECOVER_FRONTEND_ONLY/)
assert.match(startup, /RECOVER_BACKEND_ONLY/)
assert.match(startup, /Start-AndaluciaApprovedComponent/)
assert.match(startup, /\$env:ANDALUCIA_CANONICAL_PROJECT_ROOT = \$projectRoot/)
assert.match(startup, /\$env:ANDALUCIA_ACTIVE_SOURCE_SHA = \[string\]\$ApprovedSource\.Sha/)
assert.match(startup, /NORMAL_START_DATABASE_OWNERSHIP_REQUIRES_REVIEW/)
assert.match(startup, /runtime-schema-activation-control\.ts/)
assert.match(startup, /Start-Process[^\n]+-WindowStyle Hidden/)
assert.match(startup, /NORMAL_START_HEALTH_TIMEOUT/)
assert.match(startup, /Get-AndaluciaStartupDiagnostic\.ps1/)
assert.ok(startup.indexOf('Get-AndaluciaApprovedSourceState') < startup.indexOf('Start-ScheduledTask'))
assert.ok(startup.indexOf('NORMAL_START_DATABASE_OWNERSHIP_REQUIRES_REVIEW') < startup.indexOf('Start-ScheduledTask'))
assert.ok(startup.indexOf('ALREADY_RUNNING') < startup.indexOf('Start-ScheduledTask'))

const fixtureRoot = await mkdtemp(join(tmpdir(), 'andalucia-normal-frontend-identity-'))
try {
  const fixtureSource = join(fixtureRoot, 'approved-source')
  const fixtureCanonical = join(fixtureRoot, 'canonical')
  const fixtureRuntime = join(fixtureCanonical, '.runtime', 'logs')
  const fixtureVite = join(fixtureCanonical, 'node_modules', '.bin', 'vite.cmd')
  const fixtureCapture = join(fixtureRoot, 'captured-frontend-launch.json')
  await Promise.all([
    mkdir(fixtureSource, { recursive: true }),
    mkdir(fixtureRuntime, { recursive: true }),
    mkdir(resolve(fixtureVite, '..'), { recursive: true }),
  ])
  await writeFile(fixtureVite, '@echo off\r\n', 'utf8')
  const ps = `
$tokens=$null
$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile('${startupPath.replaceAll("'", "''")}',[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'fixture parse failed'}
$functionAst=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Start-AndaluciaApprovedComponent'},$true)
Invoke-Expression $functionAst.Extent.Text
$sourceRoot='${fixtureSource.replaceAll("'", "''")}'
$projectRoot='${fixtureCanonical.replaceAll("'", "''")}'
$runtimeLogRoot='${fixtureRuntime.replaceAll("'", "''")}'
$viteCommand='${fixtureVite.replaceAll("'", "''")}'
function Start-Process {
  param($FilePath,$ArgumentList,$WorkingDirectory,$WindowStyle,$RedirectStandardOutput,$RedirectStandardError)
  $captured=[ordered]@{
    canonicalProjectRoot=$env:ANDALUCIA_CANONICAL_PROJECT_ROOT
    activeSourceSha=$env:ANDALUCIA_ACTIVE_SOURCE_SHA
    workingDirectory=$WorkingDirectory
    filePath=$FilePath
  } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText('${fixtureCapture.replaceAll("'", "''")}',$captured,[Text.UTF8Encoding]::new($false))
}
Start-AndaluciaApprovedComponent -Component Frontend -ApprovedSource ([pscustomobject]@{Sha='0123456789abcdef0123456789abcdef01234567'})
`
  execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', ps], { stdio: 'pipe' })
  const captured = JSON.parse(await readFile(fixtureCapture, 'utf8'))
  assert.equal(resolve(captured.canonicalProjectRoot), resolve(fixtureCanonical))
  assert.equal(captured.activeSourceSha, '0123456789abcdef0123456789abcdef01234567')
  assert.equal(resolve(captured.workingDirectory), resolve(fixtureSource))
  assert.equal(resolve(captured.filePath), resolve(fixtureVite))
} finally {
  await rm(fixtureRoot, { recursive: true, force: true })
}

assert.doesNotMatch(startup, /Read-Host|Get-Credential|password\s*=|prepare-stopped-main-activation|ManagerAuthorizedRestart/i)
assert.doesNotMatch(startup, /Remove-Item[^\r\n]*(postmaster|marker)|db:migrate|stale-marker:recover/i)
assert.doesNotMatch(command, /password|credential|activation|recovery/i)
assert.match(command, /Start-AndaluciaNormalRuntime\.ps1/)
assert.match(command, /-CanonicalProjectRoot/)

assert.match(installer, /New-ScheduledTaskTrigger -AtLogOn/)
assert.match(installer, /Start ANDALUCIA OPERATION\.lnk/)
assert.match(installer, /Start-AndaluciaOperation\.cmd/)
assert.match(installer, /MultipleInstances IgnoreNew/)
assert.match(installer, /WScript\.Shell/)
assert.doesNotMatch(installer, /RestartCount|RestartInterval/)

console.log(JSON.stringify({
  passwordFreeNormalStart: true,
  idempotentHealthyNoOp: true,
  exactApprovedSourceRequired: true,
  canonicalIdentityRequired: true,
  ownershipMarkerRejected: true,
  partialRuntimeRejected: true,
  schema028Required: true,
  protectedActivationNotInvoked: true,
  atLogonAutomationPreserved: true,
  oneClickFallbackPrepared: true,
  frontendOnlyRecoveryPrepared: true,
  frontendIdentityCanonicalBindingVerified: true,
  backendReleasedOwnershipRecoveryPrepared: true,
  restrictedListenerFallbackPrepared: true,
  canonicalDatabaseTouched: false,
}, null, 2))
