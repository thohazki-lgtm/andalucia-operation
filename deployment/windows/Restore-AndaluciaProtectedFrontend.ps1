[CmdletBinding()]
param(
  [string]$ApprovedSourceRoot,
  [string]$CanonicalProjectRoot
)

$ErrorActionPreference = 'Stop'
$scriptRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$canonicalRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $scriptRoot }
$approvedRoot = if ($ApprovedSourceRoot) { [IO.Path]::GetFullPath($ApprovedSourceRoot) } else { [IO.Path]::GetFullPath((Join-Path $canonicalRoot '.runtime\live-main-source')) }
$modulePath = Join-Path $approvedRoot 'deployment\windows\AndaluciaFastUiDevelopment.psm1'
$sessionPath = Join-Path $canonicalRoot '.runtime\fast-ui-development.json'
if (-not (Test-Path -LiteralPath $modulePath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_CONTROL_MODULE_MISSING' }
Import-Module $modulePath -Force

function Assert-AndaluciaProtectedFrontendIdentity {
  param(
    [Parameter(Mandatory)][string]$ExpectedSourceRoot,
    [Parameter(Mandatory)][string]$ExpectedSourceSha,
    [int]$ExpectedLauncherPid = 0
  )
  $identityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
  if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_MISSING' }
  try { $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_INVALID' }
  $frontendListeners = @(Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction Stop | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1') })
  $frontendOwners = @($frontendListeners | Select-Object -ExpandProperty OwningProcess -Unique)
  $expectedRoot = [IO.Path]::GetFullPath($ExpectedSourceRoot).TrimEnd('\')
  if ([string]$identity.version -ne 'andalucia-frontend-runtime-v1' -or
      [string]$identity.mode -eq 'fast_ui_development' -or
      $frontendOwners.Count -ne 1 -or
      [int]$identity.pid -ne [int]$frontendOwners[0] -or
      [IO.Path]::GetFullPath([string]$identity.sourceRoot).TrimEnd('\') -ne $expectedRoot -or
      [string]$identity.sourceSha -ne $ExpectedSourceSha -or
      [IO.Path]::GetFullPath([string]$identity.canonicalProjectRoot).TrimEnd('\') -ne $canonicalRoot.TrimEnd('\') -or
      [int]$identity.port -ne 5173) {
    throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_MISMATCH'
  }
  $frontendProcess = Get-Process -Id ([int]$identity.pid) -ErrorAction Stop
  $recordedFrontendStart = [DateTime]::Parse([string]$identity.startedAt).ToUniversalTime()
  if ([Math]::Abs(($frontendProcess.StartTime.ToUniversalTime() - $recordedFrontendStart).TotalSeconds) -gt 5) {
    throw 'ANDALUCIA_FAST_UI_PROTECTED_START_TIME_MISMATCH'
  }
  $frontendProcessRecord = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$identity.pid)" -ErrorAction Stop
  $frontendParentRecord = if ($frontendProcessRecord) { Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$frontendProcessRecord.ParentProcessId)" -ErrorAction Stop } else { $null }
  if (-not $frontendProcessRecord -or -not $frontendParentRecord -or
      ($ExpectedLauncherPid -gt 0 -and [int]$frontendProcessRecord.ParentProcessId -ne $ExpectedLauncherPid) -or
      [IO.Path]::GetFileName([string]$frontendProcessRecord.ExecutablePath) -ne 'node.exe' -or
      [string]$frontendProcessRecord.CommandLine -notlike "*$expectedRoot*" -or
      [IO.Path]::GetFileName([string]$frontendParentRecord.ExecutablePath) -ne 'cmd.exe' -or
      [string]$frontendParentRecord.CommandLine -notlike '*vite.cmd*' -or
      [string]$frontendParentRecord.CommandLine -notlike "*$expectedRoot*") {
    throw 'ANDALUCIA_FAST_UI_PROTECTED_PROCESS_RELATIONSHIP_MISMATCH'
  }
  return [pscustomobject]@{ Identity=$identity; Process=$frontendProcess; ProcessRecord=$frontendProcessRecord; ParentRecord=$frontendParentRecord }
}

if (-not (Test-Path -LiteralPath $sessionPath -PathType Leaf)) {
  $approvalPath = Join-Path $canonicalRoot '.runtime\approved-runtime-source.json'
  if (-not (Test-Path -LiteralPath $approvalPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_MISSING' }
  try { $approval = Get-Content -LiteralPath $approvalPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' }
  if ([string]$approval.version -ne 'andalucia-approved-runtime-source-v1' -or
      [IO.Path]::GetFullPath([string]$approval.sourceRoot).TrimEnd('\') -ne $approvedRoot.TrimEnd('\') -or
      [string]$approval.approvedSha -notmatch '^[0-9a-f]{40}$') { throw 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' }
  Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha ([string]$approval.approvedSha)
  [void](Get-AndaluciaFastUiBackendState -ExpectedSha ([string]$approval.approvedSha))
  [void](Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $approvedRoot -ExpectedSourceSha ([string]$approval.approvedSha))
  Write-Output 'ANDALUCIA_FAST_UI_SESSION_ALREADY_RECONCILED'
  exit 0
}

try { $session = Get-Content -LiteralPath $sessionPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_SESSION_INVALID' }
$source = Resolve-AndaluciaFastUiDevelopmentSource -EditableSourceRoot ([string]$session.editableSourceRoot) -ApprovedSourceRoot $approvedRoot -CanonicalProjectRoot $canonicalRoot
if ([string]$session.version -ne 'andalucia-fast-ui-development-v1' -or [string]$session.approvedSha -ne $source.ApprovedSha -or [string]$session.baselineTreeSha -ne $source.BaselineTreeSha) {
  throw 'ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID'
}
Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $source.ApprovedSha
$backendBefore = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha
if ($backendBefore.Pid -ne [int]$session.backendPid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }

$currentIdentityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
try { $currentIdentity = Get-Content -LiteralPath $currentIdentityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_INVALID' }
$currentSourceRoot = [IO.Path]::GetFullPath([string]$currentIdentity.sourceRoot).TrimEnd('\')
if ($currentSourceRoot -eq $source.ApprovedSourceRoot.TrimEnd('\') -and [string]$currentIdentity.mode -ne 'fast_ui_development') {
  foreach ($recordedPid in @([int]$session.frontendPid,[int]$session.frontendLauncherPid)) {
    if ($recordedPid -gt 0 -and (Get-CimInstance Win32_Process -Filter "ProcessId=$recordedPid" -ErrorAction SilentlyContinue)) {
      throw 'ANDALUCIA_FAST_UI_RECORDED_EDITABLE_PROCESS_STILL_ACTIVE'
    }
  }
  [void](Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $source.ApprovedSourceRoot -ExpectedSourceSha $source.ApprovedSha)
  $backendAfter = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha
  if ($backendAfter.Pid -ne $backendBefore.Pid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
  Remove-Item -LiteralPath $sessionPath -Force
  Write-Output 'ANDALUCIA_FAST_UI_STALE_SESSION_RECONCILED'
  exit 0
}

Stop-AndaluciaFastUiOwnedFrontend -CanonicalProjectRoot $canonicalRoot -ExpectedSourceRoot $source.EditableSourceRoot -ExpectedSourceSha $source.ApprovedSha
$protectedRuntime = Start-AndaluciaFastUiViteProcess -WorkingDirectory $source.ApprovedSourceRoot -ApprovedSourceRoot $source.ApprovedSourceRoot -CanonicalProjectRoot $canonicalRoot -ApprovedSha $source.ApprovedSha -BaselineTreeSha $source.BaselineTreeSha -BackendPid $backendBefore.Pid -ProtectedFrontend
try {
  Wait-AndaluciaFastUiFrontend
  $backendAfter = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha
  if ($backendAfter.Pid -ne $backendBefore.Pid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
  if ($protectedRuntime.Process.HasExited) { throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_MISMATCH' }
  [void](Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $source.ApprovedSourceRoot -ExpectedSourceSha $source.ApprovedSha -ExpectedLauncherPid $protectedRuntime.Process.Id)
  Remove-Item -LiteralPath $sessionPath -Force
  Write-Output 'ANDALUCIA_PROTECTED_FRONTEND_RESTORED'
} catch {
  throw
}
