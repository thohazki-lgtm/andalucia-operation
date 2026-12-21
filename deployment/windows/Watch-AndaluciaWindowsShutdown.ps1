[CmdletBinding()]
param(
  [string]$ProjectRoot,
  [string]$SimulationEventPath,
  [switch]$PreshutdownOnce,
  [string]$ScmValidatedSourceSha,
  [int]$TimeoutSeconds = 45
)

$ErrorActionPreference = 'Stop'
$rootInput = if ($ProjectRoot) { $ProjectRoot } else { Join-Path $PSScriptRoot '..\..' }
$root = (Resolve-Path -LiteralPath $rootInput -ErrorAction Stop).Path
$canonicalData = (Resolve-Path -LiteralPath (Join-Path $root '.data\postgres') -ErrorAction Stop).Path
$identityPath = Join-Path $root '.data\andalucia-store-identity.json'
$markerPath = Join-Path $canonicalData 'postmaster.pid'
$controlRoot = Join-Path $root '.backups\.db2\scheduler\control'
$signalPath = Join-Path $controlRoot 'windows-shutdown.signal'
$responseRoot = Join-Path $controlRoot 'responses'
$logPath = Join-Path $root '.runtime\logs\windows-shutdown-watcher.jsonl'

function Write-WatcherLog([string]$State, [string]$Detail) {
  New-Item -ItemType Directory -Path (Split-Path $logPath -Parent) -Force | Out-Null
  Add-Content -LiteralPath $logPath -Encoding UTF8 -Value (([ordered]@{ version='andalucia-windows-shutdown-watcher-v1'; recordedAt=(Get-Date).ToUniversalTime().ToString('o'); state=$State; detail=($Detail -replace '[\r\n]+',' ') } | ConvertTo-Json -Compress))
}

if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { throw 'SHUTDOWN_WATCHER_CANONICAL_IDENTITY_MISSING' }
$identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
if ($SimulationEventPath) {
  if ($identity.role -notin @('test','development','disposable')) { throw 'SHUTDOWN_WATCHER_SIMULATION_CANONICAL_FORBIDDEN' }
} else {
  $identityDatabase = try { (Resolve-Path -LiteralPath ([string]$identity.databaseDirectory) -ErrorAction Stop).Path } catch { '' }
  if ($identity.role -ne 'canonical' -or $identityDatabase -ne $canonicalData) { throw 'SHUTDOWN_WATCHER_CANONICAL_IDENTITY_MISMATCH' }
  # The Windows service validates the approved source and the installed watcher
  # hash before launching this one-shot handshake. Do not import repository
  # scripts here: LocalService can run PowerShell in ConstrainedLanguage mode,
  # where cross-language-mode dot-sourcing is rejected during preshutdown.
  if (-not $PreshutdownOnce) { throw 'SHUTDOWN_WATCHER_SCM_PRESHUTDOWN_REQUIRED' }
  if ($ScmValidatedSourceSha -notmatch '^[0-9a-f]{40}$') { throw 'SHUTDOWN_WATCHER_SCM_SOURCE_BINDING_MISSING' }
  Write-WatcherLog 'ARMED' "sha=$ScmValidatedSourceSha;source=SCM_VALIDATED_MAIN"
}

function Invoke-GuardedShutdownSignal([string]$Reason) {
  $started = (Get-Date).ToUniversalTime()
  if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) { Write-WatcherLog 'NO_OWNER' "reason=$Reason"; return }
  New-Item -ItemType Directory -Path $controlRoot -Force | Out-Null
  # The backend reacts to the fixed control path's presence and immediately
  # claims it with an atomic rename; it never consumes the file contents.
  # Write that path directly. Under the restricted LocalService token,
  # Set-Content is permitted by the reviewed control-directory ACL while the
  # PowerShell provider can reject Move-Item even for a same-directory rename.
  Set-Content -LiteralPath $signalPath -Value 'ANDALUCIA_WINDOWS_SHUTDOWN' -Encoding UTF8 -NoNewline
  Write-WatcherLog 'SIGNALLED' "reason=$Reason"
  $deadline = (Get-Date).ToUniversalTime().AddSeconds($TimeoutSeconds)
  do {
    $response = Get-ChildItem -LiteralPath $responseRoot -Filter '*.json' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | ForEach-Object {
      try { Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json } catch { $null }
    } | Where-Object { $_.source -eq 'windows_shutdown_signal' -and $_.state -eq 'completed' -and (Get-Date ([string]$_.completedAt)).ToUniversalTime() -ge $started } | Select-Object -First 1
    if ($response -and -not (Test-Path -LiteralPath $markerPath)) { Write-WatcherLog 'ACKNOWLEDGED' "reason=$Reason;requestId=$($response.requestId)"; return }
    Start-Sleep -Milliseconds 200
  } while ((Get-Date).ToUniversalTime() -lt $deadline)
  Write-WatcherLog 'FAILED' "reason=$Reason;error=SHUTDOWN_WATCHER_ACKNOWLEDGEMENT_TIMEOUT"
  throw 'SHUTDOWN_WATCHER_ACKNOWLEDGEMENT_TIMEOUT'
}

if ($SimulationEventPath) {
  $deadline = (Get-Date).ToUniversalTime().AddSeconds($TimeoutSeconds)
  while (-not (Test-Path -LiteralPath $SimulationEventPath) -and (Get-Date).ToUniversalTime() -lt $deadline) { Start-Sleep -Milliseconds 100 }
  if (-not (Test-Path -LiteralPath $SimulationEventPath)) { throw 'SHUTDOWN_WATCHER_SIMULATION_EVENT_TIMEOUT' }
  Invoke-GuardedShutdownSignal 'DISPOSABLE_SIMULATION'
  exit 0
}

if (-not $PreshutdownOnce) { throw 'SHUTDOWN_WATCHER_SCM_PRESHUTDOWN_REQUIRED' }
Invoke-GuardedShutdownSignal 'WINDOWS_SCM_PRESHUTDOWN'
