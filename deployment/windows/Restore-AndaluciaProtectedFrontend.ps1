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
if (-not (Test-Path -LiteralPath $sessionPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_SESSION_MISSING' }
Import-Module $modulePath -Force
try { $session = Get-Content -LiteralPath $sessionPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_SESSION_INVALID' }
$source = Resolve-AndaluciaFastUiDevelopmentSource -EditableSourceRoot ([string]$session.editableSourceRoot) -ApprovedSourceRoot $approvedRoot -CanonicalProjectRoot $canonicalRoot
if ([string]$session.version -ne 'andalucia-fast-ui-development-v1' -or [string]$session.approvedSha -ne $source.ApprovedSha -or [string]$session.baselineTreeSha -ne $source.BaselineTreeSha) {
  throw 'ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID'
}
Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $source.ApprovedSha
$backendBefore = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha
if ($backendBefore.Pid -ne [int]$session.backendPid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }

Stop-AndaluciaFastUiOwnedFrontend -CanonicalProjectRoot $canonicalRoot -ExpectedSourceRoot $source.EditableSourceRoot -ExpectedSourceSha $source.ApprovedSha
$protectedRuntime = Start-AndaluciaFastUiViteProcess -WorkingDirectory $source.ApprovedSourceRoot -ApprovedSourceRoot $source.ApprovedSourceRoot -CanonicalProjectRoot $canonicalRoot -ApprovedSha $source.ApprovedSha -BaselineTreeSha $source.BaselineTreeSha -BackendPid $backendBefore.Pid -ProtectedFrontend
try {
  Wait-AndaluciaFastUiFrontend
  $backendAfter = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha
  if ($backendAfter.Pid -ne $backendBefore.Pid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
  $identityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
  $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
  $frontendListeners = @(Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction Stop | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1') })
  $frontendOwners = @($frontendListeners | Select-Object -ExpandProperty OwningProcess -Unique)
  $expectedApprovedRoot = [IO.Path]::GetFullPath($source.ApprovedSourceRoot).TrimEnd('\')
  if ($protectedRuntime.Process.HasExited -or
      $frontendOwners.Count -ne 1 -or
      [int]$identity.pid -ne [int]$frontendOwners[0] -or
      [IO.Path]::GetFullPath([string]$identity.sourceRoot).TrimEnd('\') -ne $expectedApprovedRoot -or
      [string]$identity.sourceSha -ne $source.ApprovedSha -or
      [int]$identity.port -ne 5173) {
    throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_MISMATCH'
  }
  $frontendProcess = Get-Process -Id ([int]$identity.pid) -ErrorAction Stop
  $recordedFrontendStart = [DateTime]::Parse([string]$identity.startedAt).ToUniversalTime()
  if ([Math]::Abs(($frontendProcess.StartTime.ToUniversalTime() - $recordedFrontendStart).TotalSeconds) -gt 5) {
    throw 'ANDALUCIA_FAST_UI_PROTECTED_START_TIME_MISMATCH'
  }
  $frontendProcessRecord = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$identity.pid)" -ErrorAction Stop
  if (-not $frontendProcessRecord -or
      [int]$frontendProcessRecord.ParentProcessId -ne $protectedRuntime.Process.Id -or
      [IO.Path]::GetFileName([string]$frontendProcessRecord.ExecutablePath) -ne 'node.exe' -or
      [string]$frontendProcessRecord.CommandLine -notlike "*$expectedApprovedRoot*") {
    throw 'ANDALUCIA_FAST_UI_PROTECTED_PROCESS_RELATIONSHIP_MISMATCH'
  }
  Remove-Item -LiteralPath $sessionPath -Force
  Write-Output 'ANDALUCIA_PROTECTED_FRONTEND_RESTORED'
} catch {
  throw
}
