Set-StrictMode -Version Latest

function Test-AndaluciaScheduledTaskRunning {
  param(
    [Parameter(Mandatory)][string]$State,
    [Parameter(Mandatory)][long]$LastTaskResult
  )
  return $State -eq 'Running' -or $LastTaskResult -eq 267009
}

function Get-AndaluciaRuntimeState {
  param(
    [Parameter(Mandatory)][bool]$FrontendPresent,
    [Parameter(Mandatory)][bool]$BackendPresent,
    [Parameter(Mandatory)][bool]$FrontendOwnershipVerified,
    [Parameter(Mandatory)][bool]$BackendOwnershipVerified
  )

  if (($FrontendPresent -and -not $FrontendOwnershipVerified) -or ($BackendPresent -and -not $BackendOwnershipVerified)) {
    return 'UNKNOWN_OR_AMBIGUOUS_OWNERSHIP'
  }
  if ($FrontendPresent -and $BackendPresent) { return 'FULLY_HEALTHY_RUNTIME' }
  if ($FrontendPresent) { return 'FRONTEND_ONLY_RUNTIME' }
  if ($BackendPresent) { return 'BACKEND_ONLY_RUNTIME' }
  return 'FULLY_STOPPED_RUNTIME'
}

function Get-AndaluciaRuntimeRecoveryDecision {
  param(
    [Parameter(Mandatory)][bool]$FrontendHealthy,
    [Parameter(Mandatory)][bool]$BackendHealthy,
    [Parameter(Mandatory)][bool]$MarkerPresent,
    [int[]]$ActivePorts = @(),
    [Parameter(Mandatory)][string]$TaskState
  )

  $frontendPortPresent = $ActivePorts -contains 5173 -or $ActivePorts -contains 5174
  $backendPortPresent = $ActivePorts -contains 3001
  $state = Get-AndaluciaRuntimeState `
    -FrontendPresent ($FrontendHealthy -or $frontendPortPresent) `
    -BackendPresent ($BackendHealthy -or $backendPortPresent) `
    -FrontendOwnershipVerified ($FrontendHealthy -or -not $frontendPortPresent) `
    -BackendOwnershipVerified ($BackendHealthy -or -not $backendPortPresent)

  switch ($state) {
    'FULLY_HEALTHY_RUNTIME' { return 'ALREADY_RUNNING' }
    'BACKEND_ONLY_RUNTIME' { return 'RECOVER_FRONTEND_ONLY' }
    'FRONTEND_ONLY_RUNTIME' {
      if ($MarkerPresent) { return 'BLOCKED_DATABASE_OWNERSHIP_REVIEW' }
      return 'RECOVER_BACKEND_ONLY'
    }
    'UNKNOWN_OR_AMBIGUOUS_OWNERSHIP' {
      if ($BackendHealthy -and $frontendPortPresent) { return 'BLOCKED_FRONTEND_PORT_OCCUPIED' }
      if ($FrontendHealthy -and $backendPortPresent) { return 'BLOCKED_BACKEND_PORT_OCCUPIED' }
      return 'BLOCKED_PARTIAL_RUNTIME'
    }
    'FULLY_STOPPED_RUNTIME' {
      if ($MarkerPresent) { return 'BLOCKED_DATABASE_OWNERSHIP_REVIEW' }
      if ($TaskState -eq 'Ready') { return 'START_GUARDED_RUNTIME' }
      if ($TaskState -eq 'Running') { return 'WAIT_GUARDED_RUNTIME' }
      return 'BLOCKED_TASK_NOT_READY'
    }
    default { return 'BLOCKED_PARTIAL_RUNTIME' }
  }
}

function Get-AndaluciaJobFailureDetail {
  param([object[]]$Output)
  $lines = @($Output | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
  $specific = $lines | Where-Object {
    $_ -match '(?i)(?:^|\b)(?:Error:\s*)?(?:ANDALUCIA_|BACKUP_|DATABASE_|RESTORE_|CANONICAL_|SCHEMA_)'
  } | Select-Object -First 1
  if ($specific) { return (($specific -replace '^Error:\s*','') -replace '[\r\n;]+',' ').Trim() }
  $errorLine = $lines | Where-Object { $_ -match '(?i)(error|failed|exception|denied|mismatch|refused)' } | Select-Object -First 1
  if ($errorLine) { return (($errorLine -replace '[\r\n;]+',' ').Trim()) }
  if ($lines.Count) { return (($lines[-1] -replace '[\r\n;]+',' ').Trim()) }
  return 'UNKNOWN_JOB_FAILURE'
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

function Resolve-AndaluciaFrontendRuntimeIdentity {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$CanonicalProjectRoot,
    [Parameter(Mandatory)][string]$ExpectedSourceRoot,
    [Parameter(Mandatory)][string]$ExpectedSourceSha,
    [switch]$ReconcileMissing
  )

  $canonicalRoot = [IO.Path]::GetFullPath($CanonicalProjectRoot).TrimEnd('\')
  $sourceRoot = [IO.Path]::GetFullPath($ExpectedSourceRoot).TrimEnd('\')
  $sourceSha = $ExpectedSourceSha.Trim().ToLowerInvariant()
  if ($sourceSha -notmatch '^[0-9a-f]{40}$' -or -not (Test-Path -LiteralPath $sourceRoot -PathType Container)) {
    throw 'ANDALUCIA_FRONTEND_RUNTIME_APPROVAL_INVALID'
  }
  $sourceHead = ((@(& git -C $sourceRoot rev-parse HEAD 2>$null)) -join '').Trim().ToLowerInvariant()
  $sourceChanges = @(& git -C $sourceRoot status --porcelain 2>$null)
  if ($LASTEXITCODE -ne 0 -or $sourceHead -ne $sourceSha -or $sourceChanges.Count -gt 0) { throw 'ANDALUCIA_FRONTEND_RUNTIME_APPROVAL_INVALID' }

  $listeners = @(Get-AndaluciaFrontendListeners)
  $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
  $ports = @($listeners | Select-Object -ExpandProperty LocalPort -Unique)
  if ($owners.Count -ne 1 -or $ports.Count -ne 1) { throw 'ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH' }
  $frontendPid = [int]$owners[0]
  $frontendPort = [int]$ports[0]

  $process = Get-Process -Id $frontendPid -ErrorAction SilentlyContinue
  $processRecord = Get-CimInstance Win32_Process -Filter "ProcessId=$frontendPid" -ErrorAction SilentlyContinue
  if (-not $process -or $process.HasExited -or -not $processRecord -or
      [IO.Path]::GetFileName([string]$process.Path) -ne 'node.exe' -or
      [IO.Path]::GetFileName([string]$processRecord.ExecutablePath) -ne 'node.exe') {
    throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH'
  }
  $commandLine = [string]$processRecord.CommandLine
  if (-not $commandLine -or
      $commandLine.IndexOf($sourceRoot,[StringComparison]::OrdinalIgnoreCase) -lt 0 -or
      $commandLine -notmatch '(?i)[\\/]vite[\\/]bin[\\/]vite\.js(?:"|\s)' -or
      $commandLine -notmatch '(?i)--host\s+127\.0\.0\.1(?:\s|$)' -or
      $commandLine -notmatch "(?i)--port\s+$frontendPort(?:\s|$)" -or
      $commandLine -notmatch '(?i)--strictPort(?:\s|$)') {
    throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_MISMATCH'
  }

  $wrapperPid = [int]$processRecord.ParentProcessId
  $wrapper = if ($wrapperPid -gt 0) { Get-CimInstance Win32_Process -Filter "ProcessId=$wrapperPid" -ErrorAction SilentlyContinue } else { $null }
  $wrapperCommandLine = if ($wrapper) { [string]$wrapper.CommandLine } else { '' }
  if (-not $wrapper -or [IO.Path]::GetFileName([string]$wrapper.ExecutablePath) -ne 'cmd.exe' -or
      $wrapperCommandLine.IndexOf($sourceRoot,[StringComparison]::OrdinalIgnoreCase) -lt 0 -or
      $wrapperCommandLine -notmatch '(?i)[\\/]node_modules[\\/]\.bin[\\/]vite\.cmd(?:"|\s)' -or
      $wrapperCommandLine -notmatch "(?i)--port\s+$frontendPort(?:\s|$)") {
    throw 'ANDALUCIA_FRONTEND_RUNTIME_PARENT_MISMATCH'
  }

  Start-Sleep -Milliseconds 100
  $stableListeners = @(Get-AndaluciaFrontendListeners)
  if (@($stableListeners | Where-Object { [int]$_.OwningProcess -ne $frontendPid -or [int]$_.LocalPort -ne $frontendPort }).Count -gt 0 -or
      @($stableListeners | Where-Object { [int]$_.OwningProcess -eq $frontendPid -and [int]$_.LocalPort -eq $frontendPort }).Count -eq 0) {
    throw 'ANDALUCIA_FRONTEND_RUNTIME_PORT_OWNER_MISMATCH'
  }
  $stableProcess = Get-Process -Id $frontendPid -ErrorAction SilentlyContinue
  $stableProcessRecord = Get-CimInstance Win32_Process -Filter "ProcessId=$frontendPid" -ErrorAction SilentlyContinue
  $stableWrapper = Get-CimInstance Win32_Process -Filter "ProcessId=$wrapperPid" -ErrorAction SilentlyContinue
  if (-not $stableProcess -or $stableProcess.HasExited -or -not $stableProcessRecord -or -not $stableWrapper -or
      [int]$stableProcessRecord.ParentProcessId -ne $wrapperPid -or
      [string]$stableProcessRecord.CommandLine -ne $commandLine -or
      [string]$stableWrapper.CommandLine -ne $wrapperCommandLine -or
      [string]$stableWrapper.CreationDate -ne [string]$wrapper.CreationDate -or
      [Math]::Abs(($stableProcess.StartTime.ToUniversalTime() - $process.StartTime.ToUniversalTime()).TotalSeconds) -gt 1) {
    throw 'ANDALUCIA_FRONTEND_RUNTIME_PROCESS_REUSED'
  }

  $startedAt = $stableProcess.StartTime.ToUniversalTime()
  $identityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
  $identity = $null
  $state = 'VERIFIED'
  if (Test-Path -LiteralPath $identityPath -PathType Leaf) {
    try { $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_INVALID' }
    try { $identityStartedAt = [DateTimeOffset]::Parse([string]$identity.startedAt).UtcDateTime } catch { throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_INVALID' }
    if ($identity.version -ne 'andalucia-frontend-runtime-v1' -or [int]$identity.pid -ne $frontendPid -or
        [IO.Path]::GetFullPath([string]$identity.sourceRoot).TrimEnd('\') -ne $sourceRoot -or
        [string]$identity.sourceSha -ne $sourceSha -or
        [IO.Path]::GetFullPath([string]$identity.canonicalProjectRoot).TrimEnd('\') -ne $canonicalRoot -or
        [int]$identity.port -ne $frontendPort -or
        [Math]::Abs(($startedAt - $identityStartedAt).TotalSeconds) -gt 5) {
      throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_INVALID'
    }
  } else {
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$frontendPort/" -TimeoutSec 3
      if ([int]$response.StatusCode -ne 200) { throw 'not healthy' }
    } catch { throw 'ANDALUCIA_FRONTEND_RUNTIME_RECONCILIATION_HEALTH_REQUIRED' }
    $identity = [ordered]@{
      version = 'andalucia-frontend-runtime-v1'
      pid = $frontendPid
      startedAt = $startedAt.ToString('o')
      sourceRoot = $sourceRoot
      sourceSha = $sourceSha
      canonicalProjectRoot = $canonicalRoot
      port = $frontendPort
      wrapperPid = $wrapperPid
      wrapperStartedAt = ([DateTime]$stableWrapper.CreationDate).ToUniversalTime().ToString('o')
      reconciled = $true
    }
    $state = 'RECONCILIATION_READY'
    if ($ReconcileMissing) {
      $runtimeRoot = Split-Path $identityPath -Parent
      New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
      $temporaryPath = Join-Path $runtimeRoot ("frontend-runtime-identity.$([Guid]::NewGuid().ToString('N')).tmp")
      try {
        [IO.File]::WriteAllText($temporaryPath,($identity | ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $temporaryPath -Destination $identityPath -ErrorAction Stop
      } catch {
        Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue
        throw 'ANDALUCIA_FRONTEND_RUNTIME_IDENTITY_RECONCILIATION_FAILED'
      }
      $state = 'RECONCILED'
    }
  }

  [pscustomobject]@{
    State = $state
    Identity = $identity
    Process = $stableProcess
    ProcessRecord = $stableProcessRecord
    WrapperRecord = $stableWrapper
    Listeners = $stableListeners
  }
}

Export-ModuleMember -Function Test-AndaluciaScheduledTaskRunning,Get-AndaluciaRuntimeState,Get-AndaluciaRuntimeRecoveryDecision,Get-AndaluciaJobFailureDetail,Get-AndaluciaFrontendListeners,Resolve-AndaluciaFrontendRuntimeIdentity
