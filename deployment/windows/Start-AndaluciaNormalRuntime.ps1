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
    # Standard users can be denied access to the system-wide listener table on
    # hardened Windows installations.  A bounded loopback connection probe is
    # sufficient for normal startup: any process accepting one of our ports
    # still blocks startup, while an unavailable privileged diagnostic no
    # longer forces an unnecessary recovery or manager-password workflow.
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
          if ($waitHandle.WaitOne(250)) {
            $client.EndConnect($connect)
            $isReachable = $true
            break
          }
        } catch {
          # Connection refused and timeout mean that this loopback endpoint is
          # not occupied.  Source, marker, task, and health gates still follow.
        } finally {
          if ($waitHandle) { $waitHandle.Dispose() }
          if ($client) { $client.Dispose() }
        }
      }
      if ($isReachable) { $reachable += $port }
    }
    return @($reachable)
  }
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
  if ((Assert-AndaluciaRuntimeHealth $health $expectedSha) -and $frontendHealthy) {
    Write-AndaluciaNormalStartResult 'ALREADY_RUNNING' $expectedSha $false $health
    exit 0
  }

  $activePorts = @(Get-AndaluciaListenerPorts | Where-Object { $_ -in 3001,5173,5174 })
  if ($activePorts.Count -gt 0) { throw "NORMAL_START_PARTIAL_RUNTIME_DETECTED:$($activePorts -join ',')" }
  if (Test-Path -LiteralPath $markerPath) { throw 'NORMAL_START_DATABASE_OWNERSHIP_REQUIRES_REVIEW' }

  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
  if ([string]$task.State -notin @('Ready','Running')) { throw "NORMAL_START_TASK_NOT_READY:$($task.State)" }
  $startRequested = $false
  if ([string]$task.State -eq 'Ready') {
    Start-ScheduledTask -TaskName $taskName
    $startRequested = $true
  }

  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    Start-Sleep -Seconds 1
    $health = Get-AndaluciaEndpoint 'http://127.0.0.1:3001/api/health' -Json
    $frontendHealthy = [bool](Get-AndaluciaEndpoint 'http://127.0.0.1:5173/')
    if ((Assert-AndaluciaRuntimeHealth $health $expectedSha) -and $frontendHealthy) {
      Write-AndaluciaNormalStartResult 'STARTED' $expectedSha $startRequested $health
      exit 0
    }
  } while ([DateTime]::UtcNow -lt $deadline)

  Throw-AndaluciaNormalStartFailure 'NORMAL_START_HEALTH_TIMEOUT'
} catch {
  Throw-AndaluciaNormalStartFailure $_.Exception.Message
}
