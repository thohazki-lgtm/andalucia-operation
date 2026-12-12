[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$SourceRoot,
  [Parameter(Mandatory = $true)][string]$CanonicalProjectRoot,
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{40}$')][string]$ExpectedSourceSha,
  [string]$LoginIdentifier
)

$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $SourceRoot -ErrorAction Stop).Path
$canonicalRoot = (Resolve-Path -LiteralPath $CanonicalProjectRoot -ErrorAction Stop).Path
$controlRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..') -ErrorAction Stop).Path
$expectedSource = Join-Path $canonicalRoot '.runtime\live-main-source'
$expectedControl = Join-Path $canonicalRoot '.runtime\approved-main-source'
if (-not [StringComparer]::OrdinalIgnoreCase.Equals($source, $expectedSource)) { throw 'DB3_SOURCE_DATA_ROOT_BINDING_INVALID' }
if (-not [StringComparer]::OrdinalIgnoreCase.Equals($controlRoot, $expectedControl)) { throw 'DB3_CONTROL_SOURCE_BINDING_INVALID' }
if ([string]::IsNullOrWhiteSpace($LoginIdentifier)) { $LoginIdentifier = Read-Host 'Manager username or email' }
$securePassword = Read-Host 'Manager password' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
try {
  $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  $payload = @{ identifier = $LoginIdentifier; password = $plainPassword } | ConvertTo-Json -Compress
  $nativeControl = Join-Path $controlRoot 'deployment\windows\Invoke-AndaluciaNativeJsonControl.ps1'
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $tsx = Join-Path $canonicalRoot 'node_modules\tsx\dist\cli.mjs'
  $control = Join-Path $controlRoot 'server\database-stale-marker-recovery.ts'
  if (-not (Test-Path -LiteralPath $nativeControl -PathType Leaf) -or -not (Test-Path -LiteralPath $tsx -PathType Leaf) -or -not (Test-Path -LiteralPath $control -PathType Leaf)) { throw 'DB3_STALE_MARKER_CONTROL_UNAVAILABLE' }
  . $nativeControl
  $output = Invoke-AndaluciaNativeJsonControl -ExecutablePath $node -ArgumentList @($tsx, $control, '--control-root', $controlRoot, '--source-root', $source, '--canonical-project-root', $canonicalRoot, '--expected-source-sha', $ExpectedSourceSha.ToLowerInvariant()) -Payload $payload
  $result = $output | ConvertFrom-Json
  if ($result.state -ne 'RECOVERY_HEALTHY' -or $result.schema -notin @('027', '028')) { throw 'DB3_STALE_MARKER_RECOVERY_NOT_HEALTHY' }
  [pscustomobject]@{ AuthorizationId=$result.authorizationId; State=$result.state; SourceSha=$result.sourceSha; BackupId=$result.backupId; Schema=$result.schema }
} finally {
  if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
  $plainPassword = $null; $payload = $null; $securePassword = $null
}
