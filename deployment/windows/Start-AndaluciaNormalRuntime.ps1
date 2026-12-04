[CmdletBinding()]
param(
  [string]$CanonicalProjectRoot,
  [ValidateRange(15,300)][int]$TimeoutSeconds = 90
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$sourceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $sourceRoot }
$canonicalData = [IO.Path]::GetFullPath((Join-Path $projectRoot '.data\postgres'))
$identityPath = Join-Path (Split-Path $canonicalData -Parent) 'andalucia-store-identity.json'
$markerPath = Join-Path $canonicalData 'postmaster.pid'
$resolverPath = Join-Path $sourceRoot 'deployment\windows\Resolve-AndaluciaApprovedSource.ps1'
$diagnosticPath = Join-Path $sourceRoot 'deployment\windows\Get-AndaluciaStartupDiagnostic.ps1'
$taskName = 'ANDALUCIA OPERATION - Guarded Application'
$reliabilityModule = Join-Path $sourceRoot 'deployment\windows\AndaluciaRuntimeReliability.psm1'
$runtimeLogRoot = Join-Path $projectRoot '.runtime\logs'
$startupLog = Join-Path $runtimeLogRoot 'guarded-startup.jsonl'
$tsxCommand = Join-Path $projectRoot 'node_modules\.bin\tsx.cmd'
$viteCommand = Join-Path $projectRoot 'node_modules\.bin\vite.cmd'
$schemaActivationControl = Join-Path $sourceRoot 'server\runtime-schema-activation-control.ts'
$serverEntry = Join-Path $sourceRoot 'server\index.ts'

if (-not (Test-Path -LiteralPath $reliabilityModule -PathType Leaf)) { throw 'NORMAL_START_RELIABILITY_MODULE_MISSING' }
Import-Module $reliabilityModule -Force

function Get-AndaluciaEndpoint([string]$Uri, [switch]$Json) {
  try {
    if ($Json) { return Invoke-RestMethod -Uri $Uri -Method Get -TimeoutSec 3 }
    $response = Invoke-WebRequest -Uri $Uri -Method Get -UseBasicParsing -TimeoutSec 3
    if ($response.StatusCode -eq 200) { return $true }
  } catch {}
  return $null
}

function Get-AndaluciaListenerPorts {
  try {
    return @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object { [int]$_.Port })
  } catch {
    $reachable = @()
    foreach ($port in @(3001,5173,5174)) {
      $isReachable = $false
      foreach ($address in @('127.0.0.1','::1')) {
        $client = $null
        $waitHandle = $null
        try {
          $client = [Net.Sockets.TcpClient]::new()
          $connect = $client.BeginConnect($address,$port,$null,$null)
          $waitHandle = $connect.AsyncWaitHandle
          if ($waitHandle.WaitOne(250)) { $client.EndConnect($connect); $isReachable = $true; break }
        } catch { } finally {
          if ($waitHandle) { $waitHandle.Dispose() }
          if ($client) { $client.Dispose() }
        }
      }
      if ($isReachable) { $reachable += $port }
    }
    return @($reachable)
  }
}

function Start-AndaluciaApprovedComponent {
  param(
    [Parameter(Mandatory)][ValidateSet('Frontend','Backend')][string]$Component,
    [Parameter(Mandatory)]$ApprovedSource
  )
  New-Item -ItemType Directory -Path $runtimeLogRoot -Force | Out-Null
  $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
  if ($Component -eq 'Frontend') {
    if (-not (Test-Path -LiteralPath $viteCommand -PathType Leaf)) { throw 'NORMAL_START_FRONTEND_DEPENDENCY_MISSING' }
    $savedFrontendEnvironment = @{}
    foreach ($name in @('ANDALUCIA_CANONICAL_PROJECT_ROOT','ANDALUCIA_ACTIVE_SOURCE_SHA','CI')) {
      $savedFrontendEnvironment[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
    }
    try {
      # Vite's reviewed identity writer uses these bindings to publish the
      # protected frontend identity into the canonical runtime directory.
      $env:ANDALUCIA_CANONICAL_PROJECT_ROOT = $projectRoot
      $env:ANDALUCIA_ACTIVE_SOURCE_SHA = [string]$ApprovedSource.Sha
      $env:CI = 'true'
      Start-Process -FilePath $viteCommand -ArgumentList @('--host','127.0.0.1','--port','5173','--strictPort',$sourceRoot) -WorkingDirectory $sourceRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeLogRoot "normal-frontend-$stamp.log") -RedirectStandardError (Join-Path $runtimeLogRoot "normal-frontend-$stamp.err.log") | Out-Null
    } finally {
      foreach ($name in $savedFrontendEnvironment.Keys) {
        if ($null -eq $savedFrontendEnvironment[$name]) { [Environment]::SetEnvironmentVariable($name,$null,'Process') }
        else { [Environment]::SetEnvironmentVariable($name,[string]$savedFrontendEnvironment[$name],'Process') }
      }
    }
    return
  }

  foreach ($requiredPath in @($tsxCommand,$schemaActivationControl,$serverEntry)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) { throw "NORMAL_START_BACKEND_DEPENDENCY_MISSING:$requiredPath" }
  }
  if (Test-Path -LiteralPath $markerPath) { throw 'NORMAL_START_DATABASE_OWNERSHIP_REQUIRES_REVIEW' }
  $schemaOutput = & $tsxCommand $schemaActivationControl --source-root $sourceRoot --canonical-root $projectRoot --expected-sha ([string]$ApprovedSource.Sha)
  if ($LASTEXITCODE -ne 0) { throw "NORMAL_START_SCHEMA_ACTIVATION_CONTROL_FAILED:$($schemaOutput -join [Environment]::NewLine)" }
  try { $schemaResolution = ($schemaOutput -join [Environment]::NewLine) | ConvertFrom-Json } catch { throw 'NORMAL_START_SCHEMA_ACTIVATION_CONTROL_INVALID' }
  if ([string]$schemaResolution.requiredSchemaVersion -ne '028') { throw "NORMAL_START_SCHEMA_028_NOT_READY:$($schemaResolution.requiredSchemaVersion)" }
  $env:ANDALUCIA_DATA_DIR = $canonicalData
  $env:ANDALUCIA_EXPECTED_CANONICAL_DATA_DIR = $canonicalData
  $env:ANDALUCIA_STORE_ROLE = 'canonical'
  $env:ANDALUCIA_CANONICAL_PROJECT_ROOT = $projectRoot
  $env:ANDALUCIA_CANONICAL_STARTUP_AUTHORIZATION = 'YES_I_APPROVE_GUARDED_CANONICAL_STARTUP'
  $env:ANDALUCIA_ACTIVE_SOURCE_SHA = [string]$ApprovedSource.Sha
  $env:ANDALUCIA_ACTIVE_SOURCE_BRANCH = [string]$ApprovedSource.Branch
  $env:ANDALUCIA_ACTIVE_SOURCE_MODE = [string]$ApprovedSource.Mode
  $env:ANDALUCIA_GUARDED_STARTUP_LOG = $startupLog
  $env:ANDALUCIA_REQUIRED_SCHEMA_VERSION = '028'
  Start-Process -FilePath $tsxCommand -ArgumentList @($serverEntry) -WorkingDirectory $sourceRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $runtimeLogRoot "normal-backend-$stamp.log") -RedirectStandardError (Join-Path $runtimeLogRoot "normal-backend-$stamp.err.log") | Out-Null
}

function Assert-AndaluciaRuntimeHealth($Health, [string]$ExpectedSha) {
  if (-not $Health -or -not $Health.ok) { return $false }
  if ([string]$Health.application.sha -ne $ExpectedSha) { throw "NORMAL_START_ACTIVE_SOURCE_MISMATCH:$($Health.application.sha):$ExpectedSha" }
  if ([string]$Health.database.storeId -ne 'andalucia-canonical-live') { throw 'NORMAL_START_CANONICAL_STORE_MISMATCH' }
  if ([string]$Health.database.migrationVersion -ne '028' -or $Health.database.migrationRequired -or $Health.database.recoveryRequired) { throw 'NORMAL_START_SCHEMA_028_NOT_READY' }
  if ([string]$Health.database.status -notin @('HEALTHY','BACKUP_RECOMMENDED')) { throw "NORMAL_START_DATABASE_NOT_HEALTHY:$($Health.database.status)" }
  return $true
}

function Write-AndaluciaNormalStartResult([string]$Status, [string]$ExpectedSha, [bool]$StartRequested, $Health) {
  [ordered]@{
    status = $Status
    sourceSha = $ExpectedSha
    schema = if ($Health) { [string]$Health.database.migrationVersion } else { $null }
    database = if ($Health) { [string]$Health.database.status } else { $null }
    frontend = 'HEALTHY'
    backend = 'HEALTHY'
    startRequested = $StartRequested
    managerPasswordRequired = $false
  } | ConvertTo-Json -Compress
}

function Throw-AndaluciaNormalStartFailure([string]$Code) {
  $diagnostic = $null
  try {
    if (Test-Path -LiteralPath $diagnosticPath -PathType Leaf) {
      $diagnostic = & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $diagnosticPath -RepositoryRoot $projectRoot -RuntimeSourceRoot $sourceRoot
    }
  } catch {}
  if ($diagnostic) { $diagnostic | Write-Output }
  throw $Code
}

try {
  foreach ($requiredPath in @($resolverPath,$identityPath,(Join-Path $canonicalData 'PG_VERSION'))) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) { throw "NORMAL_START_REQUIRED_PATH_MISSING:$requiredPath" }
  }

  . $resolverPath
  $source = Get-AndaluciaApprovedSourceState -ProjectRoot $sourceRoot -CanonicalProjectRoot $projectRoot
  if ([string]$source.Mode -ne 'verified_isolated_main') { throw "NORMAL_START_SOURCE_MODE_NOT_APPROVED:$($source.Mode)" }
  $expectedSha = [string]$source.Sha

  $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
  if ([string]$identity.role -ne 'canonical' -or [string]$identity.storeId -ne 'andalucia-canonical-live' -or [IO.Path]::GetFullPath([string]$identity.databaseDirectory) -ne $canonicalData) { throw 'NORMAL_START_CANONICAL_IDENTITY_MISMATCH' }

  $health = Get-AndaluciaEndpoint 'http://127.0.0.1:3001/api/health' -Json
  $frontendHealthy = [bool](Get-AndaluciaEndpoint 'http://127.0.0.1:5173/')
  $backendHealthy = [bool](Assert-AndaluciaRuntimeHealth $health $expectedSha)
  if ($backendHealthy -and $frontendHealthy) {
    Write-AndaluciaNormalStartResult 'ALREADY_RUNNING' $expectedSha $false $health
    exit 0
  }

  $activePorts = @(Get-AndaluciaListenerPorts | Where-Object { $_ -in 3001,5173,5174 })
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
  if ([string]$task.State -notin @('Ready','Running')) { throw "NORMAL_START_TASK_NOT_READY:$($task.State)" }
  $decision = Get-AndaluciaRuntimeRecoveryDecision -FrontendHealthy $frontendHealthy -BackendHealthy $backendHealthy -MarkerPresent (Test-Path -LiteralPath $markerPath) -ActivePorts $activePorts -TaskState ([string]$task.State)
  $startRequested = $false
  $resultStatus = 'STARTED'
  switch ($decision) {
    'RECOVER_FRONTEND_ONLY' { Start-AndaluciaApprovedComponent -Component Frontend -ApprovedSource $source; $startRequested = $true; $resultStatus = 'FRONTEND_RECOVERED' }
    'RECOVER_BACKEND_ONLY' { Start-AndaluciaApprovedComponent -Component Backend -ApprovedSource $source; $startRequested = $true; $resultStatus = 'BACKEND_RECOVERED' }
    'START_GUARDED_RUNTIME' { Start-ScheduledTask -TaskName $taskName; $startRequested = $true }
    'WAIT_GUARDED_RUNTIME' {
      $taskDeadline = [DateTime]::UtcNow.AddSeconds(15)
      do {
        Start-Sleep -Milliseconds 500
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
        if ([string]$task.State -eq 'Ready') { Start-ScheduledTask -TaskName $taskName; $startRequested = $true; break }
      } while ([DateTime]::UtcNow -lt $taskDeadline)
    }
    'BLOCKED_FRONTEND_PORT_OCCUPIED' { throw 'NORMAL_START_PARTIAL_RUNTIME_DETECTED:5173' }
    'BLOCKED_BACKEND_PORT_OCCUPIED' { throw 'NORMAL_START_PARTIAL_RUNTIME_DETECTED:3001' }
    'BLOCKED_PARTIAL_RUNTIME' { throw "NORMAL_START_PARTIAL_RUNTIME_DETECTED:$($activePorts -join ',')" }
    'BLOCKED_DATABASE_OWNERSHIP_REVIEW' { throw 'NORMAL_START_DATABASE_OWNERSHIP_REQUIRES_REVIEW' }
    default { throw "NORMAL_START_TASK_NOT_READY:$($task.State)" }
  }

  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    Start-Sleep -Seconds 1
    $health = Get-AndaluciaEndpoint 'http://127.0.0.1:3001/api/health' -Json
    $frontendHealthy = [bool](Get-AndaluciaEndpoint 'http://127.0.0.1:5173/')
    if ((Assert-AndaluciaRuntimeHealth $health $expectedSha) -and $frontendHealthy) {
      Write-AndaluciaNormalStartResult $resultStatus $expectedSha $startRequested $health
      exit 0
    }
  } while ([DateTime]::UtcNow -lt $deadline)

  Throw-AndaluciaNormalStartFailure 'NORMAL_START_HEALTH_TIMEOUT'
} catch {
  Throw-AndaluciaNormalStartFailure $_.Exception.Message
}
