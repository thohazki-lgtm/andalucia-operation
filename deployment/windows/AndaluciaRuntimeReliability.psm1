Set-StrictMode -Version Latest

function Test-AndaluciaScheduledTaskRunning {
  param(
    [Parameter(Mandatory)][string]$State,
    [Parameter(Mandatory)][long]$LastTaskResult
  )
  return $State -eq 'Running' -or $LastTaskResult -eq 267009
}

function Get-AndaluciaRuntimeRecoveryDecision {
  param(
    [Parameter(Mandatory)][bool]$FrontendHealthy,
    [Parameter(Mandatory)][bool]$BackendHealthy,
    [Parameter(Mandatory)][bool]$MarkerPresent,
    [int[]]$ActivePorts = @(),
    [Parameter(Mandatory)][string]$TaskState
  )

  if ($FrontendHealthy -and $BackendHealthy) { return 'ALREADY_RUNNING' }
  if ($BackendHealthy -and -not $FrontendHealthy) {
    if ($ActivePorts -contains 5173 -or $ActivePorts -contains 5174) { return 'BLOCKED_FRONTEND_PORT_OCCUPIED' }
    return 'RECOVER_FRONTEND_ONLY'
  }
  if ($FrontendHealthy -and -not $BackendHealthy) {
    if ($MarkerPresent) { return 'BLOCKED_DATABASE_OWNERSHIP_REVIEW' }
    if ($ActivePorts -contains 3001) { return 'BLOCKED_BACKEND_PORT_OCCUPIED' }
    return 'RECOVER_BACKEND_ONLY'
  }
  if ($ActivePorts.Count -gt 0) { return 'BLOCKED_PARTIAL_RUNTIME' }
  if ($MarkerPresent) { return 'BLOCKED_DATABASE_OWNERSHIP_REVIEW' }
  if ($TaskState -eq 'Ready') { return 'START_GUARDED_RUNTIME' }
  if ($TaskState -eq 'Running') { return 'WAIT_GUARDED_RUNTIME' }
  return 'BLOCKED_TASK_NOT_READY'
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

Export-ModuleMember -Function Test-AndaluciaScheduledTaskRunning,Get-AndaluciaRuntimeRecoveryDecision,Get-AndaluciaJobFailureDetail
