[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [ValidateSet('DailyBackup', 'WeeklyRestoreRehearsal')]
  [string]$Job,
  [string]$SourceRoot,
  [string]$CanonicalProjectRoot
)

$ErrorActionPreference = 'Stop'
$sourceRoot = if ($SourceRoot) { [IO.Path]::GetFullPath($SourceRoot) } else { [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')) }
$projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $sourceRoot }
$canonicalData = [IO.Path]::GetFullPath((Join-Path $projectRoot '.data\postgres'))
$backupRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.backups'))
$schedulerRoot = Join-Path $backupRoot '.db2\scheduler'
$logRoot = Join-Path $schedulerRoot 'logs'
$runtimeTask = 'ANDALUCIA OPERATION - Guarded Application'
$stopScript = Join-Path $sourceRoot 'deployment\windows\Stop-AndaluciaGuardedApplication.ps1'
$identityPath = Join-Path (Split-Path $canonicalData -Parent) 'andalucia-store-identity.json'
$runtimeApprovalPath = Join-Path $projectRoot '.runtime\approved-runtime-source.json'
$reliabilityModule = Join-Path $sourceRoot 'deployment\windows\AndaluciaRuntimeReliability.psm1'
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
$logPath = Join-Path $logRoot ("windows-{0}-{1}.log" -f $Job.ToLowerInvariant(), $stamp)
$runningBefore = $false
$restartResult = 'NOT_REQUIRED'
$jobMutex = $null
$ownsJobMutex = $false

function Write-JobLog([string]$Message) {
  $line = "{0} {1}" -f [DateTime]::UtcNow.ToString('o'), $Message
  Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
}
function Write-MachineEvent([string]$State, [string]$Classification, [int]$ExitCode) {
  $entry = [ordered]@{ version='andalucia-windows-scheduler-event-v1'; event='windows_task_finished'; task=$Job; finishedAt=[DateTime]::UtcNow.ToString('o'); result=$State; exitCode=$ExitCode; classification=$Classification; restartResult=$restartResult }
  Add-Content -LiteralPath (Join-Path $logRoot 'windows-task-events.jsonl') -Value ($entry | ConvertTo-Json -Compress) -Encoding UTF8
}
function Test-LocalPort([int]$Port) {
  foreach ($hostName in @('localhost', '127.0.0.1', '::1')) {
    $client = [Net.Sockets.TcpClient]::new()
    try { $pending = $client.ConnectAsync($hostName, $Port); if ($pending.Wait(1000) -and $client.Connected) { return $true } }
    catch { }
    finally { $client.Dispose() }
  }
  $listeners = & (Join-Path $env:SystemRoot 'System32\netstat.exe') -ano
  return [bool]($listeners | Select-String -Pattern ("^\s*TCP\s+\S+:{0}\s+\S+\s+LISTENING\s+\d+\s*$" -f $Port) -Quiet)
}
function Wait-PortsClosed([int]$TimeoutSeconds) {
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    if (-not (Test-LocalPort 3001) -and -not (Test-LocalPort 5173) -and -not (Test-LocalPort 5174)) { return $true }
    Start-Sleep -Milliseconds 500
  } while ([DateTime]::UtcNow -lt $deadline)
  return $false
}
function Invoke-LocalHttpGet([string]$Uri) {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Uri -TimeoutSec 5 -Proxy $null
    if ([int]$response.StatusCode -ne 200) { return $null }
    return [string]$response.Content
  } catch { return $null }
}
function Test-ApplicationReadyOnce {
  if (-not (Test-LocalPort 3001) -or (-not (Test-LocalPort 5173) -and -not (Test-LocalPort 5174))) { return $false }
  $healthBody = Invoke-LocalHttpGet 'http://127.0.0.1:3001/api/health'
  try { $health = $healthBody | ConvertFrom-Json } catch { return $false }
  if (-not $health.ok -or $health.application.sha -ne $sourceSha -or
      $health.database.storeId -ne 'andalucia-canonical-live' -or $health.database.migrationVersion -ne '028' -or
      $health.database.status -notin @('HEALTHY','BACKUP_RECOMMENDED') -or
      $health.database.recoveryRequired -or $health.database.migrationRequired) { return $false }
  try { $originHealth = (Invoke-LocalHttpGet 'http://127.0.0.1:8080/api/health') | ConvertFrom-Json } catch { return $false }
  if (-not $originHealth.ok -or $originHealth.application.sha -ne $sourceSha) { return $false }
  $frontendBase = if (Test-LocalPort 5173) { 'http://localhost:5173' } else { 'http://localhost:5174' }
  $indexBody = Invoke-LocalHttpGet "$frontendBase/"
  $mainBody = Invoke-LocalHttpGet "$frontendBase/src/main.tsx"
  $appBody = Invoke-LocalHttpGet "$frontendBase/src/App.tsx"
  return [bool]($indexBody -match 'id=["'']root["'']' -and $mainBody -match 'createRoot' -and $appBody -match 'function App')
}
function Wait-ApplicationReady([int]$TimeoutSeconds) {
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  $consecutiveReadyChecks = 0
  do {
    if (Test-ApplicationReadyOnce) { $consecutiveReadyChecks += 1 } else { $consecutiveReadyChecks = 0 }
    if ($consecutiveReadyChecks -ge 3) { return $true }
    Start-Sleep -Seconds 2
  } while ([DateTime]::UtcNow -lt $deadline)
  return $false
}
function Start-GuardedApplicationIfRequired {
  if (-not $runningBefore) { return }
  try {
    $script:restartResult = 'WAITING_FOR_TASK'
    $taskDeadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
      $runtimeTaskState = [string](Get-ScheduledTask -TaskName $runtimeTask -ErrorAction Stop).State
      if ($runtimeTaskState -eq 'Ready') { break }
      if ($runtimeTaskState -ne 'Running') { throw "ANDALUCIA_GUARDED_RUNTIME_TASK_NOT_READY:$runtimeTaskState" }
      Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $taskDeadline)
    if ($runtimeTaskState -ne 'Ready') { throw 'ANDALUCIA_GUARDED_RUNTIME_TASK_STOP_TIMEOUT' }
    if (-not (Wait-PortsClosed 1) -or (Test-Path -LiteralPath (Join-Path $canonicalData 'postmaster.pid'))) { throw 'ANDALUCIA_GUARDED_RESTART_OWNERSHIP_NOT_RELEASED' }
    $script:restartResult = 'STARTING'
    Start-ScheduledTask -TaskName $runtimeTask
    if (-not (Wait-ApplicationReady 120)) { throw 'ANDALUCIA_GUARDED_RESTART_FAILED' }
    $script:restartResult = 'SUCCEEDED'
    Write-JobLog 'restartResult=SUCCEEDED apiHealth=HTTP_200 frontendHealth=HTTP_200 reactModule=HTTP_200 stabilityChecks=3'
  } catch {
    $script:restartResult = 'FAILED'
    throw
  }
}

try {
  New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
  if (-not (Test-Path -LiteralPath $reliabilityModule -PathType Leaf)) { throw 'ANDALUCIA_RUNTIME_RELIABILITY_MODULE_MISSING' }
  Import-Module $reliabilityModule -Force
  Write-JobLog "task=$Job state=STARTED"
  if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'package.json') -PathType Leaf)) { throw 'ANDALUCIA_PROJECT_DIRECTORY_INVALID' }
  $gitRoot = ((@(& git -C $sourceRoot rev-parse --show-toplevel 2>$null)) -join '').Trim()
  $sourceSha = ((@(& git -C $sourceRoot rev-parse HEAD 2>$null)) -join '').Trim().ToLowerInvariant()
  if (-not $gitRoot -or [IO.Path]::GetFullPath($gitRoot) -ne $sourceRoot -or $sourceSha -notmatch '^[0-9a-f]{40}$' -or @(& git -C $sourceRoot status --porcelain).Count -gt 0) { throw 'BACKUP_SOURCE_NOT_APPROVED_CLEAN_RUNTIME' }
  if (-not (Test-Path -LiteralPath $runtimeApprovalPath -PathType Leaf)) { throw 'BACKUP_APPROVED_RUNTIME_BINDING_MISSING' }
  $runtimeApproval = Get-Content -LiteralPath $runtimeApprovalPath -Raw | ConvertFrom-Json
  if ($runtimeApproval.version -ne 'andalucia-approved-runtime-source-v1' -or [string]$runtimeApproval.approvedSha -ne $sourceSha -or [IO.Path]::GetFullPath([string]$runtimeApproval.sourceRoot) -ne $sourceRoot) { throw 'BACKUP_APPROVED_RUNTIME_BINDING_MISMATCH' }
  if (-not (Test-Path -LiteralPath (Join-Path $canonicalData 'PG_VERSION') -PathType Leaf)) { throw 'ANDALUCIA_CANONICAL_STORE_MISSING' }
  if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { throw 'ANDALUCIA_CANONICAL_IDENTITY_MISSING' }
  $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
  if ($identity.role -ne 'canonical' -or [string]$identity.storeId -ne 'andalucia-canonical-live' -or [IO.Path]::GetFullPath([string]$identity.databaseDirectory) -ne $canonicalData) { throw 'ANDALUCIA_CANONICAL_IDENTITY_MISMATCH' }
  if ($sourceRoot.StartsWith("$canonicalData\", [StringComparison]::OrdinalIgnoreCase) -or $sourceRoot.StartsWith("$backupRoot\", [StringComparison]::OrdinalIgnoreCase) -or $canonicalData.StartsWith("$sourceRoot\", [StringComparison]::OrdinalIgnoreCase) -or $backupRoot.StartsWith("$sourceRoot\", [StringComparison]::OrdinalIgnoreCase)) { throw 'BACKUP_SOURCE_DATA_ROOT_OVERLAP' }

  # The Node lease begins after the guarded stop. Both Windows jobs also
  # need to coordinate before the stop and through application recovery.
  $hashAlgorithm = [Security.Cryptography.SHA256]::Create()
  try { $storeHash = [BitConverter]::ToString($hashAlgorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($canonicalData.ToUpperInvariant()))).Replace('-', '') }
  finally { $hashAlgorithm.Dispose() }
  $jobMutex = [Threading.Mutex]::new($false, "Global\AndaluciaDatabaseMaintenance-$storeHash")
  try { $ownsJobMutex = $jobMutex.WaitOne(0) }
  catch [Threading.AbandonedMutexException] {
    $ownsJobMutex = $true
    throw 'ANDALUCIA_DATABASE_MAINTENANCE_ABANDONED_REQUIRES_REVIEW'
  }
  if (-not $ownsJobMutex) { throw 'ANDALUCIA_DATABASE_MAINTENANCE_ALREADY_RUNNING' }

  Set-Location -LiteralPath $sourceRoot
  $env:PATH = "$(Join-Path $projectRoot 'node_modules\.bin');$env:PATH"
  $env:ANDALUCIA_DATA_DIR = $canonicalData
  $env:ANDALUCIA_STORE_ROLE = 'canonical'
  $env:ANDALUCIA_CANONICAL_PROJECT_ROOT = $projectRoot
  $env:ANDALUCIA_CANONICAL_STARTUP_AUTHORIZATION = 'YES_I_APPROVE_GUARDED_CANONICAL_STARTUP'

  if ($Job -eq 'DailyBackup') {
    $apiOpen = Test-LocalPort 3001
    $frontOpen = (Test-LocalPort 5173) -or (Test-LocalPort 5174)
    Write-JobLog "apiOpen=$apiOpen frontendOpen=$frontOpen"
    if ($apiOpen -xor $frontOpen) { throw 'ANDALUCIA_APPLICATION_PARTIAL_RUNTIME_STATE' }
    $runningBefore = $apiOpen -and $frontOpen
    Write-JobLog "applicationRunningBefore=$runningBefore"
    if ($runningBefore) {
      if (-not (Test-Path -LiteralPath $stopScript -PathType Leaf)) { throw 'ANDALUCIA_GUARDED_STOP_SCRIPT_MISSING' }
      & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $stopScript -CanonicalProjectRoot $projectRoot
      if ($LASTEXITCODE -ne 0 -or -not (Wait-PortsClosed 30)) { throw 'ANDALUCIA_GRACEFUL_SHUTDOWN_NOT_CONFIRMED' }
      Write-JobLog 'gracefulShutdown=CONFIRMED'
    } elseif (-not (Wait-PortsClosed 1)) { throw 'ANDALUCIA_LIVE_STORE_NOT_EXCLUSIVE' }

    $env:ANDALUCIA_CONFIRM_LIVE_STORE_EXCLUSIVE = 'YES_I_CONFIRM_ANDALUCIA_APP_IS_STOPPED'
    $previousErrorPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $jobOutput = @(& npm.cmd run db:backup:job -- daily 2>&1)
    $jobExit = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorPreference
    $jobOutput | ForEach-Object { Add-Content -LiteralPath $logPath -Value ([string]$_) -Encoding UTF8 }
    if ($jobExit -ne 0) { $detail = Get-AndaluciaJobFailureDetail -Output $jobOutput; throw "ANDALUCIA_DAILY_BACKUP_FAILED:${jobExit}:$detail" }
    Write-JobLog 'verificationResult=VERIFIED restoreRehearsal=RESTORE_TEST_PASSED exitCode=0'
    Start-GuardedApplicationIfRequired
  } else {
    $previousErrorPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $jobOutput = @(& npm.cmd run db:restore:rehearse 2>&1)
    $jobExit = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorPreference
    $jobOutput | ForEach-Object { Add-Content -LiteralPath $logPath -Value ([string]$_) -Encoding UTF8 }
    if ($jobExit -ne 0) { $detail = Get-AndaluciaJobFailureDetail -Output $jobOutput; throw "ANDALUCIA_RESTORE_REHEARSAL_FAILED:${jobExit}:$detail" }
    Write-JobLog 'restoreRehearsalResult=RESTORE_TEST_PASSED exitCode=0'
  }
  Write-JobLog "task=$Job state=SUCCEEDED restartResult=$restartResult exitCode=0"
  Write-MachineEvent 'SUCCEEDED' '' 0
  exit 0
} catch {
  $failure = $_.Exception.Message.Replace("`r", ' ').Replace("`n", ' ')
  Write-JobLog "task=$Job state=FAILED classification=$failure restartResult=$restartResult exitCode=1"
  if ($Job -eq 'DailyBackup' -and $runningBefore -and $restartResult -eq 'NOT_REQUIRED' -and -not (Test-ApplicationReadyOnce)) {
    try { Start-GuardedApplicationIfRequired } catch { Write-JobLog "restartResult=FAILED classification=$($_.Exception.Message)" }
  }
  Write-MachineEvent 'FAILED' $failure 1
  Write-Error $failure
  exit 1
} finally {
  Remove-Item Env:\ANDALUCIA_CONFIRM_LIVE_STORE_EXCLUSIVE -ErrorAction SilentlyContinue
  Remove-Item Env:\ANDALUCIA_CANONICAL_PROJECT_ROOT -ErrorAction SilentlyContinue
  if ($jobMutex) {
    try { if ($ownsJobMutex) { $jobMutex.ReleaseMutex() } }
    finally { $jobMutex.Dispose() }
  }
}
