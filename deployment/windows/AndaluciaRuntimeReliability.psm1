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

Export-ModuleMember -Function Test-AndaluciaScheduledTaskRunning,Get-AndaluciaRuntimeState,Get-AndaluciaRuntimeRecoveryDecision,Get-AndaluciaJobFailureDetail
