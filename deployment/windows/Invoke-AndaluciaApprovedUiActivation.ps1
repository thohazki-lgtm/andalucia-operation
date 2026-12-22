[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ExpectedSha,
    [string]$RepositoryRoot,
    [string]$SourceRoot,
    [string]$CanonicalProjectRoot,
    [switch]$AllowReviewedNonUiPaths,
    [switch]$ManagerAuthorizedRestart,
    [string]$MaintenanceAuthorizationId
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$defaultRoot = if ($RepositoryRoot) { [IO.Path]::GetFullPath($RepositoryRoot) } else { [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')) }
$sourceRoot = if ($SourceRoot) { [IO.Path]::GetFullPath($SourceRoot) } else { $defaultRoot }
$projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $defaultRoot }
$preflightScript = Join-Path $sourceRoot 'deployment\windows\Test-AndaluciaGuardedUiActivation.ps1'
$stopScript = Join-Path $sourceRoot 'deployment\windows\Stop-AndaluciaGuardedApplication.ps1'
$runtimeTaskName = 'ANDALUCIA OPERATION - Guarded Application'
$canonicalMarker = Join-Path $projectRoot '.data\postgres\postmaster.pid'
$startupLog = Join-Path $projectRoot '.runtime\logs\guarded-startup.jsonl'
$runtimeApprovalPath = Join-Path $projectRoot '.runtime\approved-runtime-source.json'
$expectedRuntimeRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.runtime\live-main-source'))
$controlScript = Join-Path $sourceRoot 'server\requested-backup-activation-control.ts'
$tsxCommand = Join-Path $projectRoot 'node_modules\.bin\tsx.cmd'
$schedulerInstaller = Join-Path $sourceRoot 'deployment\windows\Install-AndaluciaDatabaseScheduler.ps1'

$resolverPath = Join-Path $sourceRoot 'deployment\windows\Resolve-AndaluciaApprovedSource.ps1'
if (-not (Test-Path -LiteralPath $resolverPath -PathType Leaf)) { throw 'APPROVED_SOURCE_RESOLVER_MISSING' }
. $resolverPath
$approvedSource = Get-AndaluciaApprovedSourceState -ProjectRoot $sourceRoot -CanonicalProjectRoot $projectRoot
$isApprovedLocalCheckpoint = $approvedSource.Mode -in @('approved_local_reviewed_ui_checkpoint', 'approved_local_reviewed_backend_checkpoint')
if ($approvedSource.Sha -ne $ExpectedSha) { throw "APPROVED_SOURCE_SHA_MISMATCH:$($approvedSource.Sha):$ExpectedSha" }

$preflightArguments = @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',$preflightScript,'-ExpectedSha',$ExpectedSha,'-SourceRoot',$sourceRoot,'-CanonicalProjectRoot',$projectRoot)
if ($AllowReviewedNonUiPaths -or $isApprovedLocalCheckpoint) { $preflightArguments += '-AllowReviewedNonUiPaths' }
if ($isApprovedLocalCheckpoint) { $preflightArguments += '-AllowApprovedLocalCheckpoint' }
if ($MaintenanceAuthorizationId) {
    $preflightArguments += @('-MaintenanceAuthorizationId',$MaintenanceAuthorizationId)
}
$preflightOutput = & powershell.exe @preflightArguments
if ($LASTEXITCODE -ne 0) { $preflightOutput; exit $LASTEXITCODE }
$preflight = ($preflightOutput -join [Environment]::NewLine) | ConvertFrom-Json

if ($preflight.status -eq 'ALREADY_ACTIVE') {
    [ordered]@{ status='HEALTH_VERIFIED'; targetSha=$preflight.targetSha; runtimeSha=$preflight.runtimeSha; browserVerificationRequired=$true; restartPerformed=$false } | ConvertTo-Json -Compress
    exit 0
}
if (-not $ManagerAuthorizedRestart) {
    [ordered]@{ status='READY_AWAITING_RESTART_AUTHORIZATION'; targetSha=$preflight.targetSha; runtimeSha=$preflight.runtimeSha; backupId=$preflight.backupId; browserVerificationRequired=$true; restartPerformed=$false } | ConvertTo-Json -Compress
    exit 0
}

$currentIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$currentPrincipal = [Security.Principal.WindowsPrincipal]::new($currentIdentity)
if (-not $currentPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'GUARDED_ACTIVATION_ADMINISTRATOR_REQUIRED_BEFORE_SHUTDOWN'
}

$requiredActivationPaths = @($preflightScript,$stopScript,$schedulerInstaller)
if ($preflight.status -eq 'READY_STOPPED_RUNTIME') {
    if (-not $MaintenanceAuthorizationId) { throw 'STOPPED_RUNTIME_MAINTENANCE_AUTHORIZATION_REQUIRED_BEFORE_SHUTDOWN' }
    $requiredActivationPaths += @($controlScript,$tsxCommand)
}
foreach ($requiredActivationPath in $requiredActivationPaths) {
    if (-not (Test-Path -LiteralPath $requiredActivationPath -PathType Leaf)) { throw "GUARDED_ACTIVATION_REQUIRED_PATH_MISSING_BEFORE_SHUTDOWN:$requiredActivationPath" }
}

$runtimeTaskBeforeShutdown = Get-ScheduledTask -TaskName $runtimeTaskName -ErrorAction Stop
if ([string]$runtimeTaskBeforeShutdown.State -notin @('Ready','Running')) {
    throw "GUARDED_RUNTIME_TASK_NOT_READY_BEFORE_SHUTDOWN:$($runtimeTaskBeforeShutdown.State)"
}

if ($preflight.status -ne 'READY_STOPPED_RUNTIME') {
    & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $stopScript -CanonicalProjectRoot $projectRoot
    if ($LASTEXITCODE -ne 0) { throw "GUARDED_STOP_FAILED:$LASTEXITCODE" }
}

$released = $false
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $activePorts = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 3001,5173,5174 })
    if ($activePorts.Count -eq 0 -and -not (Test-Path -LiteralPath $canonicalMarker)) { $released = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $released) { throw 'GUARDED_SHUTDOWN_RELEASE_NOT_VERIFIED; marker and processes were left untouched.' }

# The guarded launcher supervises the database-free production origin alongside
# the API and Vite processes. The graceful stop releases the canonical owner
# and frontend first; the origin can legitimately keep the scheduled task in
# Running state after those protected components have exited. At this point the
# database marker and every data-owning/frontend listener have been proven
# absent, so stop only the approved scheduled-task remainder before installing
# the new source. This avoids terminating any PID directly and prevents the
# activation from deadlocking on an origin-only task instance.
$runtimeTask = Get-ScheduledTask -TaskName $runtimeTaskName -ErrorAction Stop
if ([string]$runtimeTask.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $runtimeTaskName -ErrorAction Stop
    Write-Output 'ANDALUCIA_GUARDED_TASK_REMAINDER_STOP_REQUESTED'
}

$runtimeTaskReady = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    $runtimeTask = Get-ScheduledTask -TaskName $runtimeTaskName -ErrorAction Stop
    if ([string]$runtimeTask.State -eq 'Ready') { $runtimeTaskReady = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $runtimeTaskReady) { throw 'GUARDED_RUNTIME_TASK_NOT_READY_AFTER_SHUTDOWN' }

# Runtime process isolation intentionally detaches the stateless production
# origin from the launcher console. Older installed launchers therefore leave
# its 8080 listener alive even after the approved task becomes Ready. Bind that
# one listener back to the exact approved runtime source and Node command line
# before stopping it. Never target an ambiguous listener or a data owner.
$originListeners = @(Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue)
if ($originListeners.Count -gt 0) {
    if ($originListeners.Count -ne 1) { throw 'GUARDED_PRODUCTION_ORIGIN_LISTENER_AMBIGUOUS' }
    if (-not (Test-Path -LiteralPath $runtimeApprovalPath -PathType Leaf)) { throw 'GUARDED_PRODUCTION_ORIGIN_APPROVAL_MISSING' }
    try { $runtimeApproval = Get-Content -LiteralPath $runtimeApprovalPath -Raw | ConvertFrom-Json } catch { throw 'GUARDED_PRODUCTION_ORIGIN_APPROVAL_INVALID' }
    $approvedRuntimeRoot = try { [IO.Path]::GetFullPath([string]$runtimeApproval.sourceRoot) } catch { '' }
    if ($runtimeApproval.version -ne 'andalucia-approved-runtime-source-v1' -or $approvedRuntimeRoot -ne $expectedRuntimeRoot -or [string]$runtimeApproval.approvedSha -ne [string]$preflight.runtimeSha) { throw 'GUARDED_PRODUCTION_ORIGIN_APPROVAL_INVALID' }
    $originPid = [int]$originListeners[0].OwningProcess
    $originProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$originPid" -ErrorAction Stop
    $expectedOriginEntry = Join-Path $approvedRuntimeRoot 'deployment\windows\andalucia-production-origin.mjs'
    if ([IO.Path]::GetFileName([string]$originProcess.ExecutablePath) -ne 'node.exe' -or [string]$originProcess.CommandLine -notlike "*$expectedOriginEntry*") { throw 'GUARDED_PRODUCTION_ORIGIN_PROCESS_IDENTITY_MISMATCH' }
    Stop-Process -Id $originPid -ErrorAction Stop
    $originReleased = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (@(Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue).Count -eq 0) { $originReleased = $true; break }
        Start-Sleep -Milliseconds 250
    }
    if (-not $originReleased) { throw 'GUARDED_PRODUCTION_ORIGIN_RELEASE_NOT_VERIFIED' }
    Write-Output 'ANDALUCIA_GUARDED_PRODUCTION_ORIGIN_RELEASED'
}

if ($preflight.status -eq 'READY_STOPPED_RUNTIME') {
    $claimOutput = & $tsxCommand $controlScript claim-target --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId
    if ($LASTEXITCODE -ne 0) { throw "STOPPED_RUNTIME_AUTHORIZATION_CLAIM_FAILED:$($claimOutput -join [Environment]::NewLine)" }
}

$previousErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$schedulerInstallerOutput = @(& powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $schedulerInstaller -SourceRoot $sourceRoot -CanonicalProjectRoot $projectRoot -ApprovedSha $ExpectedSha 2>&1)
$schedulerInstallerExitCode = $LASTEXITCODE
$ErrorActionPreference = $previousErrorActionPreference
if ($schedulerInstallerExitCode -ne 0) {
    if ($MaintenanceAuthorizationId) { & $tsxCommand $controlScript target-failed --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId --failure "GUARDED_RUNTIME_SOURCE_INSTALL_FAILED:$schedulerInstallerExitCode" | Out-Null }
    $schedulerInstallerOutput | Write-Output
    throw "GUARDED_RUNTIME_SOURCE_INSTALL_FAILED:$schedulerInstallerExitCode"
}
$runtimeTask = Get-ScheduledTask -TaskName $runtimeTaskName -ErrorAction Stop
if ([string]$runtimeTask.State -ne 'Ready') {
    if ($MaintenanceAuthorizationId) { & $tsxCommand $controlScript target-failed --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId --failure 'GUARDED_RUNTIME_TASK_NOT_READY_AFTER_SOURCE_INSTALL' | Out-Null }
    throw 'GUARDED_RUNTIME_TASK_NOT_READY_AFTER_SOURCE_INSTALL'
}

$launchRequestedAtUtc = [DateTime]::UtcNow
Start-ScheduledTask -TaskName $runtimeTaskName
$launcherStarted = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if (Test-Path -LiteralPath $startupLog -PathType Leaf) {
        $recentStartupRecords = @(Get-Content -LiteralPath $startupLog -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object {
            try { $_ | ConvertFrom-Json } catch { $null }
        })
        $launcherStarted = @($recentStartupRecords | Where-Object {
            if (-not $_ -or $_.state -ne 'STARTING') { return $false }
            try { return [DateTime]::Parse([string]$_.recordedAt).ToUniversalTime() -ge $launchRequestedAtUtc } catch { return $false }
        }).Count -gt 0
        if ($launcherStarted) { break }
    }
    Start-Sleep -Seconds 1
}
if (-not $launcherStarted) {
    if ($MaintenanceAuthorizationId) { & $tsxCommand $controlScript target-failed --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId --failure 'GUARDED_RUNTIME_TASK_START_NOT_OBSERVED' | Out-Null }
    throw 'GUARDED_RUNTIME_TASK_START_NOT_OBSERVED'
}

$healthy = $null
for ($attempt = 0; $attempt -lt 90; $attempt++) {
    try {
        $candidate = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/api/health' -Method Get -TimeoutSec 3
        if ($candidate.ok -and $candidate.application.sha -eq $preflight.targetSha -and $candidate.application.branch -eq $preflight.branch -and $candidate.database.status -eq 'HEALTHY' -and $candidate.database.migrationVersion -eq $preflight.targetSchema -and -not $candidate.database.migrationRequired -and -not $candidate.database.recoveryRequired) { $healthy = $candidate; break }
    } catch {}
    Start-Sleep -Seconds 1
}
if (-not $healthy) {
    if ($MaintenanceAuthorizationId) { & $tsxCommand $controlScript target-failed --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId --failure 'GUARDED_START_HEALTH_VERIFICATION_FAILED' | Out-Null }
    throw 'GUARDED_START_HEALTH_VERIFICATION_FAILED; guarded recovery authorization is required before any retry.'
}

if ($MaintenanceAuthorizationId) {
    $completeOutput = & $tsxCommand $controlScript target-healthy --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId
    if ($LASTEXITCODE -ne 0) { throw "STOPPED_RUNTIME_AUTHORIZATION_COMPLETION_FAILED:$($completeOutput -join [Environment]::NewLine)" }
}

[ordered]@{
    status = 'HEALTH_VERIFIED'
    targetSha = [string]$healthy.application.sha
    runtimeSha = [string]$healthy.application.sha
    schema = [string]$healthy.database.migrationVersion
    database = [string]$healthy.database.status
    browserVerificationRequired = $true
    restartPerformed = $true
} | ConvertTo-Json -Compress
