[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$EditableSourceRoot,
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

$source = Resolve-AndaluciaFastUiDevelopmentSource -EditableSourceRoot $EditableSourceRoot -ApprovedSourceRoot $approvedRoot -CanonicalProjectRoot $canonicalRoot
Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $source.ApprovedSha
$backendBefore = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha

if (Test-Path -LiteralPath $sessionPath -PathType Leaf) {
  try { $existing = Get-Content -LiteralPath $sessionPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_SESSION_INVALID' }
  if ([IO.Path]::GetFullPath([string]$existing.editableSourceRoot).TrimEnd('\') -eq $source.EditableSourceRoot -and
      [int]$existing.backendPid -eq $backendBefore.Pid) {
    try { $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173/' -TimeoutSec 3 } catch { throw 'ANDALUCIA_FAST_UI_SESSION_FRONTEND_UNHEALTHY' }
    if ([int]$response.StatusCode -eq 200) { Write-Output 'ANDALUCIA_FAST_UI_ALREADY_RUNNING'; exit 0 }
  }
  throw 'ANDALUCIA_FAST_UI_CONFLICTING_SESSION'
}

$developmentRuntime = $null
try {
  Stop-AndaluciaFastUiOwnedFrontend -CanonicalProjectRoot $canonicalRoot -ExpectedSourceRoot $source.ApprovedSourceRoot -ExpectedSourceSha $source.ApprovedSha
  $developmentRuntime = Start-AndaluciaFastUiViteProcess -WorkingDirectory $source.EditableSourceRoot -ApprovedSourceRoot $source.ApprovedSourceRoot -CanonicalProjectRoot $canonicalRoot -ApprovedSha $source.ApprovedSha -BaselineTreeSha $source.BaselineTreeSha -BackendPid $backendBefore.Pid
  Wait-AndaluciaFastUiFrontend
  $backendAfter = Get-AndaluciaFastUiBackendState -ExpectedSha $source.ApprovedSha
  if ($backendAfter.Pid -ne $backendBefore.Pid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
  $identityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
  $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
  if ([int]$identity.pid -ne $developmentRuntime.Process.Id -or [string]$identity.mode -ne 'fast_ui_development') { throw 'ANDALUCIA_FAST_UI_DEVELOPMENT_IDENTITY_MISMATCH' }
  [ordered]@{
    version = 'andalucia-fast-ui-development-v1'
    activatedAt = [DateTime]::UtcNow.ToString('o')
    approvedSourceRoot = $source.ApprovedSourceRoot
    approvedSha = $source.ApprovedSha
    editableSourceRoot = $source.EditableSourceRoot
    editableHeadSha = $source.EditableHeadSha
    baselineTreeSha = $source.BaselineTreeSha
    changedPaths = @($source.ChangedPaths)
    backendPid = $backendBefore.Pid
    frontendPid = $developmentRuntime.Process.Id
    port = 5173
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $sessionPath -Encoding UTF8
  Write-Output 'ANDALUCIA_FAST_UI_STARTED'
} catch {
  try {
    if ($developmentRuntime -and -not $developmentRuntime.Process.HasExited) {
      Stop-AndaluciaFastUiOwnedFrontend -CanonicalProjectRoot $canonicalRoot -ExpectedSourceRoot $source.EditableSourceRoot -ExpectedSourceSha $source.ApprovedSha
    }
  } catch { }
  try {
    if (@(Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction SilentlyContinue).Count -eq 0) {
      [void](Start-AndaluciaFastUiViteProcess -WorkingDirectory $source.ApprovedSourceRoot -ApprovedSourceRoot $source.ApprovedSourceRoot -CanonicalProjectRoot $canonicalRoot -ApprovedSha $source.ApprovedSha -BaselineTreeSha $source.BaselineTreeSha -BackendPid $backendBefore.Pid -ProtectedFrontend)
      Wait-AndaluciaFastUiFrontend
    }
  } catch { }
  throw
}
