Set-StrictMode -Version Latest

function Get-AndaluciaFastUiSessionMutexName {
  param([Parameter(Mandatory)][string]$CanonicalProjectRoot)
  $canonical = [IO.Path]::GetFullPath($CanonicalProjectRoot).TrimEnd('\').ToLowerInvariant()
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try {
    $digest = ([BitConverter]::ToString($sha256.ComputeHash([Text.Encoding]::UTF8.GetBytes($canonical)))).Replace('-','').ToLowerInvariant()
  } finally {
    $sha256.Dispose()
  }
  return "Global\AndaluciaFastUiSession-$digest"
}

function Enter-AndaluciaFastUiSessionLock {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$CanonicalProjectRoot,
    [ValidateRange(100,30000)][int]$TimeoutMilliseconds = 5000
  )
  $name = Get-AndaluciaFastUiSessionMutexName -CanonicalProjectRoot $CanonicalProjectRoot
  try { $mutex = [Threading.Mutex]::new($false,$name) } catch { throw 'ANDALUCIA_FAST_UI_SESSION_LOCK_UNAVAILABLE' }
  $acquired = $false
  $abandoned = $false
  try {
    try { $acquired = $mutex.WaitOne($TimeoutMilliseconds) }
    catch [Threading.AbandonedMutexException] { $acquired = $true; $abandoned = $true }
    if (-not $acquired) { throw 'ANDALUCIA_FAST_UI_SESSION_LOCK_TIMEOUT' }
    return [pscustomobject]@{ Mutex=$mutex; Name=$name; Abandoned=$abandoned }
  } catch {
    if (-not $acquired) { $mutex.Dispose() }
    throw
  }
}

function Exit-AndaluciaFastUiSessionLock {
  [CmdletBinding()]
  param([Parameter(Mandatory)]$Lock)
  if ($null -eq $Lock.Mutex) { throw 'ANDALUCIA_FAST_UI_SESSION_LOCK_INVALID' }
  try { $Lock.Mutex.ReleaseMutex() }
  catch { throw 'ANDALUCIA_FAST_UI_SESSION_LOCK_RELEASE_FAILED' }
  finally { $Lock.Mutex.Dispose() }
}

function Invoke-AndaluciaFastUiGit {
  param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string[]]$Arguments)
  $output = @(& git -C $Root @Arguments 2>$null)
  if ($LASTEXITCODE -ne 0) { throw "ANDALUCIA_FAST_UI_GIT_FAILED:$($Arguments -join ' ')" }
  return @($output | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
}

function Test-AndaluciaFastUiAllowedPath {
  param([Parameter(Mandatory)][string]$RelativePath)
  $path = $RelativePath.Replace('\','/').TrimStart('/')
  if (-not $path -or $path -match '(^|/)\.\.(/|$)' -or [IO.Path]::IsPathRooted($path)) { return $false }
  if ($path -match '^src/(auth|api|domain|main|permissions?|security)([./-]|$)') { return $false }
  if ($path -match '^src/.+\.css$') { return $true }
  if ($path -match '^src/.+\.tsx$') { return $true }
  if ($path -match '^(src/assets|public)/.+\.(svg|png|jpe?g|webp|gif|ico|woff2?|ttf|otf)$') { return $true }
  return $false
}

function Get-AndaluciaFastUiChangedPaths {
  param([Parameter(Mandatory)][string]$EditableRoot)
  $paths = @()
  $paths += Invoke-AndaluciaFastUiGit $EditableRoot @('diff','--name-only','HEAD')
  $paths += Invoke-AndaluciaFastUiGit $EditableRoot @('diff','--cached','--name-only','HEAD')
  $paths += Invoke-AndaluciaFastUiGit $EditableRoot @('ls-files','--others','--exclude-standard')
  return @($paths | ForEach-Object { $_.Replace('\','/') } | Sort-Object -Unique)
}

function Resolve-AndaluciaFastUiDevelopmentSource {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$EditableSourceRoot,
    [Parameter(Mandatory)][string]$ApprovedSourceRoot,
    [Parameter(Mandatory)][string]$CanonicalProjectRoot
  )
  $editable = [IO.Path]::GetFullPath($EditableSourceRoot).TrimEnd('\')
  $approved = [IO.Path]::GetFullPath($ApprovedSourceRoot).TrimEnd('\')
  $canonical = [IO.Path]::GetFullPath($CanonicalProjectRoot).TrimEnd('\')
  foreach ($path in @($editable,$approved,$canonical)) {
    if (-not (Test-Path -LiteralPath $path -PathType Container)) { throw "ANDALUCIA_FAST_UI_ROOT_MISSING:$path" }
  }
  if ($editable -eq $approved -or $editable -eq $canonical -or $editable.StartsWith("$canonical\",[StringComparison]::OrdinalIgnoreCase)) {
    throw 'ANDALUCIA_FAST_UI_EDITABLE_ROOT_NOT_ISOLATED'
  }
  foreach ($root in @($editable,$approved)) {
    $gitRoot = (Invoke-AndaluciaFastUiGit $root @('rev-parse','--show-toplevel') | Select-Object -Last 1)
    if ([IO.Path]::GetFullPath($gitRoot).TrimEnd('\') -ne $root) { throw "ANDALUCIA_FAST_UI_GIT_ROOT_MISMATCH:$root" }
  }
  $approvalPath = Join-Path $canonical '.runtime\approved-runtime-source.json'
  if (-not (Test-Path -LiteralPath $approvalPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_RUNTIME_APPROVAL_MISSING' }
  try { $approval = Get-Content -LiteralPath $approvalPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_RUNTIME_APPROVAL_INVALID' }
  $approvedHead = Invoke-AndaluciaFastUiGit $approved @('rev-parse','HEAD') | Select-Object -Last 1
  $editableHead = Invoke-AndaluciaFastUiGit $editable @('rev-parse','HEAD') | Select-Object -Last 1
  if ($approval.version -ne 'andalucia-approved-runtime-source-v1' -or
      [IO.Path]::GetFullPath([string]$approval.sourceRoot).TrimEnd('\') -ne $approved -or
      [string]$approval.approvedSha -ne $approvedHead -or $approvedHead -notmatch '^[0-9a-f]{40}$') {
    throw 'ANDALUCIA_FAST_UI_RUNTIME_APPROVAL_INVALID'
  }
  $approvedTree = Invoke-AndaluciaFastUiGit $approved @('rev-parse',"$approvedHead`^{tree}") | Select-Object -Last 1
  $editableTree = Invoke-AndaluciaFastUiGit $editable @('rev-parse',"$editableHead`^{tree}") | Select-Object -Last 1
  if ($approvedTree -ne $editableTree) { throw 'ANDALUCIA_FAST_UI_BASELINE_TREE_MISMATCH' }
  $changedPaths = @(Get-AndaluciaFastUiChangedPaths $editable)
  $rejected = @($changedPaths | Where-Object { -not (Test-AndaluciaFastUiAllowedPath $_) })
  if ($rejected.Count -gt 0) { throw "ANDALUCIA_FAST_UI_PROTECTED_PATH_CHANGED:$($rejected -join ',')" }
  foreach ($relativePath in $changedPaths) {
    $candidate = [IO.Path]::GetFullPath((Join-Path $editable $relativePath))
    if (-not $candidate.StartsWith("$editable\",[StringComparison]::OrdinalIgnoreCase)) { throw 'ANDALUCIA_FAST_UI_PATH_TRAVERSAL_REJECTED' }
    if (Test-Path -LiteralPath $candidate) {
      $item = Get-Item -LiteralPath $candidate -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "ANDALUCIA_FAST_UI_REPARSE_POINT_REJECTED:$relativePath" }
    }
  }
  [pscustomobject]@{
    EditableSourceRoot = $editable
    EditableHeadSha = $editableHead
    BaselineTreeSha = $editableTree
    ApprovedSourceRoot = $approved
    ApprovedSha = $approvedHead
    CanonicalProjectRoot = $canonical
    ChangedPaths = $changedPaths
  }
}

function Get-AndaluciaFastUiBackendState {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$ExpectedSha)
  try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/api/health' -Method Get -TimeoutSec 5 } catch { throw "ANDALUCIA_FAST_UI_BACKEND_UNHEALTHY:$($_.Exception.Message)" }
  if (-not $health.ok -or [string]$health.application.sha -ne $ExpectedSha -or [string]$health.database.storeId -ne 'andalucia-canonical-live' -or [string]$health.database.status -ne 'HEALTHY' -or [string]$health.database.migrationVersion -ne '028') {
    throw 'ANDALUCIA_FAST_UI_BACKEND_IDENTITY_MISMATCH'
  }
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 3001 -ErrorAction Stop | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1') })
  $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
  if ($owners.Count -ne 1) { throw 'ANDALUCIA_FAST_UI_BACKEND_OWNER_AMBIGUOUS' }
  [pscustomobject]@{ Pid=[int]$owners[0]; Health=$health }
}

function Assert-AndaluciaFastUiShutdownGuard {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$CanonicalProjectRoot,[Parameter(Mandatory)][string]$ExpectedSha)
  try { $service = Get-Service -Name 'AndaluciaShutdownGuard' -ErrorAction Stop } catch { throw 'ANDALUCIA_FAST_UI_SHUTDOWN_GUARD_UNVERIFIED' }
  if ([string]$service.Status -ne 'Running') { throw 'ANDALUCIA_FAST_UI_SHUTDOWN_GUARD_NOT_RUNNING' }
  $logPath = Join-Path $CanonicalProjectRoot '.runtime\logs\windows-shutdown-service.jsonl'
  if (-not (Test-Path -LiteralPath $logPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_SHUTDOWN_GUARD_LOG_MISSING' }
  $last = Get-Content -LiteralPath $logPath -Tail 1 | ConvertFrom-Json
  if ([string]$last.state -ne 'ARMED' -or [string]$last.detail -notmatch [regex]::Escape("sha=$ExpectedSha")) { throw 'ANDALUCIA_FAST_UI_SHUTDOWN_GUARD_NOT_ARMED' }
}

function Stop-AndaluciaFastUiOwnedFrontend {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$CanonicalProjectRoot,
    [Parameter(Mandatory)][string]$ExpectedSourceRoot,
    [Parameter(Mandatory)][string]$ExpectedSourceSha,
    [int]$TimeoutSeconds = 20
  )
  $identityPath = Join-Path $CanonicalProjectRoot '.runtime\frontend-runtime-identity.json'
  if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_MISSING' }
  try { $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_INVALID' }
  $expectedRoot = [IO.Path]::GetFullPath($ExpectedSourceRoot).TrimEnd('\')
  if ($identity.version -ne 'andalucia-frontend-runtime-v1' -or [int]$identity.port -ne 5173 -or
      [IO.Path]::GetFullPath([string]$identity.sourceRoot).TrimEnd('\') -ne $expectedRoot -or
      [string]$identity.sourceSha -ne $ExpectedSourceSha) { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_MISMATCH' }
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction Stop | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1') })
  $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
  if ($owners.Count -ne 1 -or [int]$owners[0] -ne [int]$identity.pid) { throw 'ANDALUCIA_FAST_UI_FRONTEND_PORT_OWNER_MISMATCH' }
  $process = Get-Process -Id ([int]$identity.pid) -ErrorAction Stop
  $recordedStart = [DateTime]::Parse([string]$identity.startedAt).ToUniversalTime()
  if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $recordedStart).TotalSeconds) -gt 5) { throw 'ANDALUCIA_FAST_UI_FRONTEND_START_TIME_MISMATCH' }
  $requestPath = Join-Path $CanonicalProjectRoot '.runtime\frontend-shutdown.request'
  Set-Content -LiteralPath $requestPath -Value ([DateTime]::UtcNow.ToString('o')) -Encoding ASCII
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    Start-Sleep -Milliseconds 250
    $open = @(Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction SilentlyContinue).Count -gt 0
  } while ($open -and [DateTime]::UtcNow -lt $deadline)
  if ($open) { throw 'ANDALUCIA_FAST_UI_FRONTEND_RELEASE_TIMEOUT' }
}

function Start-AndaluciaFastUiViteProcess {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$WorkingDirectory,
    [Parameter(Mandatory)][string]$ApprovedSourceRoot,
    [Parameter(Mandatory)][string]$CanonicalProjectRoot,
    [Parameter(Mandatory)][string]$ApprovedSha,
    [Parameter(Mandatory)][string]$BaselineTreeSha,
    [Parameter(Mandatory)][int]$BackendPid,
    [switch]$ProtectedFrontend
  )
  $processModule = Join-Path $ApprovedSourceRoot 'deployment\windows\AndaluciaRuntimeProcessIsolation.psm1'
  $viteCommand = Join-Path $CanonicalProjectRoot 'node_modules\.bin\vite.cmd'
  $fastConfig = Join-Path $ApprovedSourceRoot 'vite.fast-ui.config.ts'
  foreach ($path in @($processModule,$viteCommand)) { if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "ANDALUCIA_FAST_UI_DEPENDENCY_MISSING:$path" } }
  Import-Module $processModule -Force
  $logRoot = Join-Path $CanonicalProjectRoot '.runtime\logs'
  $stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
  $stdout = Join-Path $logRoot "fast-ui-frontend-$stamp.out.log"
  $stderr = Join-Path $logRoot "fast-ui-frontend-$stamp.err.log"
  $saved = @{}
  foreach ($name in @('ANDALUCIA_FAST_UI_MODE','ANDALUCIA_FAST_UI_EDITABLE_ROOT','ANDALUCIA_FAST_UI_APPROVED_ROOT','ANDALUCIA_FAST_UI_BASELINE_TREE','ANDALUCIA_FAST_UI_BACKEND_PID','ANDALUCIA_CANONICAL_PROJECT_ROOT','ANDALUCIA_ACTIVE_SOURCE_SHA','API_PORT','CI')) {
    $saved[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
  }
  try {
    $env:ANDALUCIA_CANONICAL_PROJECT_ROOT = $CanonicalProjectRoot
    $env:ANDALUCIA_ACTIVE_SOURCE_SHA = $ApprovedSha
    $env:API_PORT = '3001'
    $env:CI = 'true'
    if ($ProtectedFrontend) {
      Remove-Item Env:ANDALUCIA_FAST_UI_MODE,Env:ANDALUCIA_FAST_UI_EDITABLE_ROOT,Env:ANDALUCIA_FAST_UI_APPROVED_ROOT,Env:ANDALUCIA_FAST_UI_BASELINE_TREE,Env:ANDALUCIA_FAST_UI_BACKEND_PID -ErrorAction SilentlyContinue
      $arguments = @('--host','127.0.0.1','--port','5173','--strictPort',$ApprovedSourceRoot)
    } else {
      if (-not (Test-Path -LiteralPath $fastConfig -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_IMMUTABLE_CONFIG_MISSING' }
      $env:ANDALUCIA_FAST_UI_MODE = '1'
      $env:ANDALUCIA_FAST_UI_EDITABLE_ROOT = $WorkingDirectory
      $env:ANDALUCIA_FAST_UI_APPROVED_ROOT = $ApprovedSourceRoot
      $env:ANDALUCIA_FAST_UI_BASELINE_TREE = $BaselineTreeSha
      $env:ANDALUCIA_FAST_UI_BACKEND_PID = [string]$BackendPid
      $arguments = @('--config',$fastConfig,'--host','127.0.0.1','--port','5173','--strictPort',$WorkingDirectory)
    }
    return Start-AndaluciaIsolatedRuntimeProcess -Name client -FilePath $viteCommand -ArgumentList $arguments -WorkingDirectory $WorkingDirectory -StandardOutputPath $stdout -StandardErrorPath $stderr
  } finally {
    foreach ($name in $saved.Keys) {
      if ($null -eq $saved[$name]) { [Environment]::SetEnvironmentVariable($name,$null,'Process') }
      else { [Environment]::SetEnvironmentVariable($name,[string]$saved[$name],'Process') }
    }
  }
}

function Wait-AndaluciaFastUiFrontend {
  [CmdletBinding()]
  param([int]$TimeoutSeconds = 25)
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  do {
    try { $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173/' -TimeoutSec 2; if ([int]$response.StatusCode -eq 200) { return } } catch { }
    Start-Sleep -Milliseconds 350
  } while ([DateTime]::UtcNow -lt $deadline)
  throw 'ANDALUCIA_FAST_UI_FRONTEND_HEALTH_TIMEOUT'
}

Export-ModuleMember -Function Resolve-AndaluciaFastUiDevelopmentSource,Get-AndaluciaFastUiBackendState,Assert-AndaluciaFastUiShutdownGuard,Stop-AndaluciaFastUiOwnedFrontend,Start-AndaluciaFastUiViteProcess,Wait-AndaluciaFastUiFrontend,Test-AndaluciaFastUiAllowedPath,Enter-AndaluciaFastUiSessionLock,Exit-AndaluciaFastUiSessionLock
