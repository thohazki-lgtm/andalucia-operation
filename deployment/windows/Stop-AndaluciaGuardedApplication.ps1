[CmdletBinding()]
param(
  [string]$CanonicalProjectRoot
)

$ErrorActionPreference = 'Stop'
$projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')) }
$canonicalData = [IO.Path]::GetFullPath((Join-Path $projectRoot '.data\postgres'))
$identityPath = Join-Path (Split-Path $canonicalData -Parent) 'andalucia-store-identity.json'
$markerPath = Join-Path $canonicalData 'postmaster.pid'
$schedulerRoot = Join-Path $projectRoot '.backups\.db2\scheduler'
$runtimeApprovalPath = Join-Path $projectRoot '.runtime\approved-runtime-source.json'
$expectedIsolatedRuntimeRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.runtime\live-main-source'))
$frontendShutdownRequest = Join-Path $projectRoot '.runtime\frontend-shutdown.request'
$frontendShutdownRequests = @($frontendShutdownRequest)
$frontendRuntimeIdentityPath = Join-Path $projectRoot '.runtime\frontend-runtime-identity.json'
$approvedRuntimeRoot = $null
$approvedRuntimeSha = $null
$runtimeReliabilityModule = Join-Path $PSScriptRoot 'AndaluciaRuntimeReliability.psm1'
if (-not (Test-Path -LiteralPath $runtimeReliabilityModule -PathType Leaf)) { throw 'ANDALUCIA_RUNTIME_RELIABILITY_MODULE_MISSING' }
Import-Module $runtimeReliabilityModule -Force

function Test-LoopbackEndpoint([string]$LoopbackHost, [int]$Port) {
  try { $addresses = @([Net.IPAddress]::Parse($LoopbackHost)) }
  catch { $addresses = @([Net.Dns]::GetHostAddresses($LoopbackHost)) }
  foreach ($address in $addresses) {
    $client = [Net.Sockets.TcpClient]::new($address.AddressFamily)
    try {
      $pending = $client.ConnectAsync($address, $Port)
      if ($pending.Wait(300) -and $client.Connected) { return $true }
    } catch { }
    finally { $client.Dispose() }
  }
  return $false
}

function Test-LocalPort([int]$Port, [int]$Attempts = 3) {
  for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
    foreach ($loopbackHost in @('127.0.0.1', '::1', 'localhost')) {
      if (Test-LoopbackEndpoint $loopbackHost $Port) { return $true }
    }
    if ($attempt -lt $Attempts) { Start-Sleep -Milliseconds 150 }
  }
  return $false
}

function Get-AndaluciaFrontendListeners {
  try {
    return @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -in @(5173,5174) })
  } catch {
    $netstatPath = Join-Path $env:SystemRoot 'System32\netstat.exe'
    if (-not (Test-Path -LiteralPath $netstatPath -PathType Leaf)) { throw 'ANDALUCIA_FRONTEND_PORT_OWNERSHIP_UNAVAILABLE' }
    $netstatLines = @(& $netstatPath -ano -p tcp 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'ANDALUCIA_FRONTEND_PORT_OWNERSHIP_UNAVAILABLE' }
    $listeners = @()
    foreach ($line in $netstatLines) {
      if ([string]$line -match '^\s*TCP\s+\S+:(?<port>\d+)\s+\S+\s+LISTENING\s+(?<pid>\d+)\s*$') {
        $port = [int]$Matches.port
        if ($port -in @(5173,5174)) {
          $listeners += [pscustomobject]@{ LocalPort=$port; OwningProcess=[int]$Matches.pid }
        }
      }
    }
    return @($listeners)
  }
}

if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { throw 'ANDALUCIA_CANONICAL_IDENTITY_MISSING' }
$identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
if ($identity.role -ne 'canonical' -or [IO.Path]::GetFullPath([string]$identity.databaseDirectory) -ne $canonicalData) { throw 'ANDALUCIA_CANONICAL_IDENTITY_MISMATCH' }

$apiOpen = Test-LocalPort 3001
$frontOpen = (Test-LocalPort 5173) -or (Test-LocalPort 5174)
$controlRoots = @((Join-Path $schedulerRoot 'control'))
if (Test-Path -LiteralPath $runtimeApprovalPath -PathType Leaf) {
  try { $runtimeApproval = Get-Content -LiteralPath $runtimeApprovalPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_RUNTIME_APPROVAL_INVALID' }
  $approvedRuntimeRoot = [IO.Path]::GetFullPath([string]$runtimeApproval.sourceRoot)
  $approvedRuntimeSha = [string]$runtimeApproval.approvedSha
  $approvedRuntimeHead = ((@(& git -C $approvedRuntimeRoot rev-parse HEAD 2>$null)) -join '').Trim()
  if ($runtimeApproval.version -ne 'andalucia-approved-runtime-source-v1' -or $approvedRuntimeRoot -ne $expectedIsolatedRuntimeRoot -or $approvedRuntimeSha -notmatch '^[0-9a-f]{40}$' -or $approvedRuntimeHead -ne $approvedRuntimeSha) { throw 'ANDALUCIA_RUNTIME_APPROVAL_INVALID' }
  $controlRoots += Join-Path $approvedRuntimeRoot '.backups\.db2\scheduler\control'
  # Compatibility for the already-approved launcher that started Vite with
  # its source root as the working directory. The corrected Vite hook listens
  # at the canonical request path; the legacy path is retained only after the
  # isolated source root and exact Git SHA have passed the approval checks.
  $frontendShutdownRequests += Join-Path $approvedRuntimeRoot '.runtime\frontend-shutdown.request'
}
$controlRoots = @($controlRoots | Select-Object -Unique)
$frontendShutdownRequests = @($frontendShutdownRequests | Select-Object -Unique)

# New isolated runtimes publish PID-bound ownership evidence. Validate the full
# identity before sending a request or stopping a stranded frontend. Unknown or
# unrelated listeners are never targeted.
$frontendRuntimeIdentity = $null
$frontendProcess = $null
$frontendPid = 0
if ($frontOpen) {
  if (-not (Test-Path -LiteralPath $frontendRuntimeIdentityPath -PathType Leaf)) { throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_MISSING' }
  if (-not $approvedRuntimeRoot -or -not $approvedRuntimeSha) { throw 'ANDALUCIA_FRONTEND_RUNTIME_APPROVAL_MISSING' }
  try { $frontendRuntimeIdentity = Get-Content -LiteralPath $frontendRuntimeIdentityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_INVALID' }
  $frontendPid = [int]$frontendRuntimeIdentity.pid
  $frontendSourceRoot = [IO.Path]::GetFullPath([string]$frontendRuntimeIdentity.sourceRoot)
  $frontendCanonicalRoot = [IO.Path]::GetFullPath([string]$frontendRuntimeIdentity.canonicalProjectRoot)
  if ($frontendRuntimeIdentity.version -ne 'andalucia-frontend-runtime-v1' -or $frontendPid -le 0 -or $frontendSourceRoot -ne $approvedRuntimeRoot -or [string]$frontendRuntimeIdentity.sourceSha -ne $approvedRuntimeSha -or $frontendCanonicalRoot -ne $projectRoot -or [int]$frontendRuntimeIdentity.port -notin @(5173,5174)) { throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_INVALID' }
  $frontendProcess = Get-Process -Id $frontendPid -ErrorAction SilentlyContinue
  if (-not $frontendProcess -or $frontendProcess.HasExited -or [IO.Path]::GetFileName([string]$frontendProcess.Path) -ne 'node.exe') { throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH' }
  try { $identityStartedAt = [DateTimeOffset]::Parse([string]$frontendRuntimeIdentity.startedAt).UtcDateTime } catch { throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_INVALID' }
  if ([Math]::Abs(($frontendProcess.StartTime.ToUniversalTime() - $identityStartedAt).TotalSeconds) -gt 5) { throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH' }
  $frontendListeners = @(Get-AndaluciaFrontendListeners)
  $ownedFrontendListeners = @($frontendListeners | Where-Object { [int]$_.LocalPort -eq [int]$frontendRuntimeIdentity.port -and [int]$_.OwningProcess -eq $frontendPid })
  $foreignFrontendListeners = @($frontendListeners | Where-Object { [int]$_.OwningProcess -ne $frontendPid })
  if ($ownedFrontendListeners.Count -eq 0 -or $foreignFrontendListeners.Count -gt 0) { throw 'ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH' }
}

$runtimeState = Get-AndaluciaRuntimeState `
  -FrontendPresent $frontOpen `
  -BackendPresent $apiOpen `
  -FrontendOwnershipVerified (-not $frontOpen -or $null -ne $frontendProcess) `
  -BackendOwnershipVerified $true
if ($runtimeState -eq 'UNKNOWN_OR_AMBIGUOUS_OWNERSHIP') { throw 'ANDALUCIA_APPLICATION_RUNTIME_OWNERSHIP_AMBIGUOUS' }

function Send-ApprovedFrontendShutdownRequest([string]$RequestId) {
  foreach ($frontendShutdownRequest in $frontendShutdownRequests) {
    $frontendRuntime = Split-Path $frontendShutdownRequest -Parent
    New-Item -ItemType Directory -Path $frontendRuntime -Force | Out-Null
    $temporaryFrontendRequest = "$frontendShutdownRequest.tmp"
    [IO.File]::WriteAllText($temporaryFrontendRequest, $RequestId, [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporaryFrontendRequest -Destination $frontendShutdownRequest -Force
  }
}

function Test-ApprovedFrontendReleased {
  return -not (Test-LocalPort 5173 1) -and -not (Test-LocalPort 5174 1)
}

# A backend startup failure can leave the approved frontend and guarded launcher
# alive. Request graceful frontend shutdown first. If the verified process does
# not respond, revalidate its immutable identity and port ownership immediately
# before stopping that PID only. The database marker remains untouched for the
# separate protected DB3 ownership review.
if ($runtimeState -eq 'FRONTEND_ONLY_RUNTIME') {
  $partialRequestId = [Guid]::NewGuid().ToString('N')
  Send-ApprovedFrontendShutdownRequest $partialRequestId
  $gracefulDeadline = [DateTime]::UtcNow.AddSeconds(5)
  do {
    if (Test-ApprovedFrontendReleased) {
      Remove-Item -LiteralPath $frontendRuntimeIdentityPath -Force -ErrorAction SilentlyContinue
      Write-Output 'ANDALUCIA_GUARDED_PARTIAL_FRONTEND_SHUTDOWN_CONFIRMED'
      exit 0
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $gracefulDeadline)

  $verifiedFrontendProcess = Get-Process -Id $frontendPid -ErrorAction SilentlyContinue
  if (-not $verifiedFrontendProcess -or $verifiedFrontendProcess.HasExited -or [IO.Path]::GetFileName([string]$verifiedFrontendProcess.Path) -ne 'node.exe') { throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH' }
  if ([Math]::Abs(($verifiedFrontendProcess.StartTime.ToUniversalTime() - $identityStartedAt).TotalSeconds) -gt 5) { throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH' }
  $remainingFrontendListeners = @(Get-AndaluciaFrontendListeners)
  if (@($remainingFrontendListeners | Where-Object { [int]$_.OwningProcess -ne $frontendPid }).Count -gt 0 -or @($remainingFrontendListeners | Where-Object { [int]$_.OwningProcess -eq $frontendPid }).Count -eq 0) { throw 'ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH' }
  Stop-Process -Id $frontendPid -ErrorAction Stop

  $releaseDeadline = [DateTime]::UtcNow.AddSeconds(15)
  do {
    if (Test-ApprovedFrontendReleased) {
      Remove-Item -LiteralPath $frontendRuntimeIdentityPath -Force -ErrorAction SilentlyContinue
      Write-Output 'ANDALUCIA_GUARDED_PARTIAL_FRONTEND_SHUTDOWN_CONFIRMED'
      exit 0
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $releaseDeadline)
  throw 'ANDALUCIA_GUARDED_PARTIAL_FRONTEND_SHUTDOWN_TIMEOUT'
}

if ($runtimeState -eq 'FULLY_STOPPED_RUNTIME') {
  if (Test-Path -LiteralPath $markerPath) { throw 'ANDALUCIA_STOPPED_RUNTIME_MARKER_REQUIRES_DB3_REVIEW' }
  Write-Output 'ANDALUCIA_GUARDED_RUNTIME_ALREADY_STOPPED'
  exit 0
}

if ($runtimeState -notin @('FULLY_HEALTHY_RUNTIME','BACKEND_ONLY_RUNTIME')) { throw "ANDALUCIA_APPLICATION_RUNTIME_STATE_UNSUPPORTED:$runtimeState" }

$requestId = [Guid]::NewGuid().ToString('N')
$requestPaths = @()
$responsePaths = @()
$request = @{ version='andalucia-scheduler-shutdown-v1'; requestId=$requestId; requestedAt=[DateTime]::UtcNow.ToString('o'); action='graceful_shutdown'; source='guarded_operator' } | ConvertTo-Json -Compress
foreach ($controlRoot in $controlRoots) {
  $requestRoot = Join-Path $controlRoot 'requests'
  New-Item -ItemType Directory -Path $requestRoot -Force | Out-Null
  $temporaryRequest = Join-Path $requestRoot (".{0}.tmp" -f $requestId)
  $requestPath = Join-Path $requestRoot ("{0}.json" -f $requestId)
  [IO.File]::WriteAllText($temporaryRequest, $request, [Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temporaryRequest -Destination $requestPath
  $requestPaths += $requestPath
  $responsePaths += Join-Path $controlRoot ("responses\{0}.json" -f $requestId)
}

$deadline = [DateTime]::UtcNow.AddSeconds(90)
$completedResponsePath = $null
do {
  foreach ($responsePath in $responsePaths) {
    if (Test-Path -LiteralPath $responsePath) {
      $response = Get-Content -LiteralPath $responsePath -Raw | ConvertFrom-Json
      if ($response.state -eq 'failed') { throw "ANDALUCIA_GUARDED_SHUTDOWN_FAILED:$($response.error)" }
      if ($response.state -eq 'completed') { $completedResponsePath = $responsePath; break }
    }
  }
  if ($completedResponsePath) { break }
  Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $deadline)

if (-not $completedResponsePath) { throw 'ANDALUCIA_GUARDED_SHUTDOWN_TIMEOUT' }
$response = Get-Content -LiteralPath $completedResponsePath -Raw | ConvertFrom-Json
if ($response.state -ne 'completed') { throw 'ANDALUCIA_GUARDED_SHUTDOWN_NOT_CONFIRMED' }
foreach ($requestPath in $requestPaths) { Remove-Item -LiteralPath $requestPath -Force -ErrorAction SilentlyContinue }

if ($frontOpen) {
  Send-ApprovedFrontendShutdownRequest $requestId
}

$releaseDeadline = [DateTime]::UtcNow.AddSeconds(30)
do {
  $portsClosed = -not (Test-LocalPort 3001 1) -and -not (Test-LocalPort 5173 1) -and -not (Test-LocalPort 5174 1)
  $markerReleased = -not (Test-Path -LiteralPath $markerPath)
  if ($portsClosed -and $markerReleased) { Write-Output 'ANDALUCIA_GUARDED_SHUTDOWN_CONFIRMED'; exit 0 }
  Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $releaseDeadline)

throw 'ANDALUCIA_GUARDED_SHUTDOWN_MARKER_OR_PORTS_REMAIN'
