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

function Invoke-AndaluciaFastUiReadOnlyGit {
  param(
    [Parameter(Mandatory)][string]$RepositoryRoot,
    [Parameter(Mandatory)][string[]]$Arguments,
    [Parameter(Mandatory)][string]$FailureCode
  )
  $previousErrorActionPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $output = @(& git -C $RepositoryRoot @Arguments 2>$null)
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previousErrorActionPreference
  }
  if ($exitCode -ne 0) { throw $FailureCode }
  return @($output | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
}

function Resolve-AndaluciaFastUiApprovedSource {
  $approvalPath = Join-Path $canonicalRoot '.runtime\approved-runtime-source.json'
  if (-not (Test-Path -LiteralPath $approvalPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_MISSING' }
  try { $approval = Get-Content -LiteralPath $approvalPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' }
  $approvedGitRoot = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $approvedRoot -Arguments @('rev-parse','--show-toplevel') -FailureCode 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' | Select-Object -Last 1)
  $approvedSha = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $approvedRoot -Arguments @('rev-parse','HEAD') -FailureCode 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' | Select-Object -Last 1)
  $approvedTree = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $approvedRoot -Arguments @('rev-parse',"$approvedSha`^{tree}") -FailureCode 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' | Select-Object -Last 1)
  $commonGitDir = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $approvedRoot -Arguments @('rev-parse','--git-common-dir') -FailureCode 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID' | Select-Object -Last 1)
  if (-not [IO.Path]::IsPathRooted($commonGitDir)) { $commonGitDir = Join-Path $approvedRoot $commonGitDir }
  if ([string]$approval.version -ne 'andalucia-approved-runtime-source-v1' -or
      [IO.Path]::GetFullPath([string]$approval.sourceRoot).TrimEnd('\') -ne $approvedRoot.TrimEnd('\') -or
      [IO.Path]::GetFullPath($approvedGitRoot).TrimEnd('\') -ne $approvedRoot.TrimEnd('\') -or
      [string]$approval.approvedSha -ne $approvedSha -or
      $approvedSha -notmatch '^[0-9a-f]{40}$' -or $approvedTree -notmatch '^[0-9a-f]{40}$') {
    throw 'ANDALUCIA_FAST_UI_APPROVED_SOURCE_INVALID'
  }
  return [pscustomobject]@{
    ApprovedSourceRoot = $approvedRoot.TrimEnd('\')
    ApprovedSha = $approvedSha
    ApprovedTreeSha = $approvedTree
    CommonGitDir = [IO.Path]::GetFullPath($commonGitDir).TrimEnd('\')
  }
}

function Assert-AndaluciaFastUiSessionShape {
  param([Parameter(Mandatory)]$Session,[Parameter(Mandatory)]$CurrentSource)
  try {
    $sessionApprovedRoot = [IO.Path]::GetFullPath([string]$Session.approvedSourceRoot).TrimEnd('\')
    $sessionEditableRoot = [IO.Path]::GetFullPath([string]$Session.editableSourceRoot).TrimEnd('\')
    $activatedAt = [DateTime]::Parse([string]$Session.activatedAt).ToUniversalTime()
    $sessionPort = [int]$Session.port
    $sessionBackendPid = [int]$Session.backendPid
    $sessionFrontendPid = [int]$Session.frontendPid
    $sessionLauncherPid = [int]$Session.frontendLauncherPid
  } catch { throw 'ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID' }
  $recordedPids = @($sessionBackendPid,$sessionFrontendPid,$sessionLauncherPid)
  if ([string]$Session.version -ne 'andalucia-fast-ui-development-v1' -or
      [string]$Session.approvedSha -notmatch '^[0-9a-f]{40}$' -or
      [string]$Session.baselineTreeSha -notmatch '^[0-9a-f]{40}$' -or
      [string]$Session.editableHeadSha -notmatch '^[0-9a-f]{40}$' -or
      $sessionApprovedRoot -ne $CurrentSource.ApprovedSourceRoot -or
      $sessionEditableRoot -eq $CurrentSource.ApprovedSourceRoot -or
      $sessionEditableRoot -eq $canonicalRoot.TrimEnd('\') -or
      $sessionEditableRoot.StartsWith("$($canonicalRoot.TrimEnd('\'))\",[StringComparison]::OrdinalIgnoreCase) -or
      -not (Test-Path -LiteralPath $sessionEditableRoot -PathType Container) -or
      $sessionPort -ne 5173 -or $activatedAt -gt [DateTime]::UtcNow.AddMinutes(5) -or
      @($recordedPids | Where-Object { $_ -le 0 }).Count -gt 0 -or
      @($recordedPids | Sort-Object -Unique).Count -ne 3) {
    throw 'ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID'
  }
  $editableGitRoot = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $sessionEditableRoot -Arguments @('rev-parse','--show-toplevel') -FailureCode 'ANDALUCIA_FAST_UI_SESSION_EDITABLE_ROOT_INVALID' | Select-Object -Last 1)
  $editableCommonGitDir = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $sessionEditableRoot -Arguments @('rev-parse','--git-common-dir') -FailureCode 'ANDALUCIA_FAST_UI_SESSION_EDITABLE_ROOT_INVALID' | Select-Object -Last 1)
  if (-not [IO.Path]::IsPathRooted($editableCommonGitDir)) { $editableCommonGitDir = Join-Path $sessionEditableRoot $editableCommonGitDir }
  if ([IO.Path]::GetFullPath($editableGitRoot).TrimEnd('\') -ne $sessionEditableRoot -or
      [IO.Path]::GetFullPath($editableCommonGitDir).TrimEnd('\') -ne $CurrentSource.CommonGitDir) {
    throw 'ANDALUCIA_FAST_UI_SESSION_EDITABLE_ROOT_INVALID'
  }
}

function Assert-AndaluciaFastUiHistoricalBinding {
  param([Parameter(Mandatory)]$Session,[Parameter(Mandatory)]$CurrentSource)
  $oldSha = [string]$Session.approvedSha
  $oldTree = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $CurrentSource.ApprovedSourceRoot -Arguments @('rev-parse',"$oldSha`^{tree}") -FailureCode 'ANDALUCIA_FAST_UI_SESSION_APPROVED_SHA_UNKNOWN' | Select-Object -Last 1)
  if ($oldTree -ne [string]$Session.baselineTreeSha) { throw 'ANDALUCIA_FAST_UI_SESSION_BASELINE_TREE_MISMATCH' }
  [void](Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $CurrentSource.ApprovedSourceRoot -Arguments @('merge-base','--is-ancestor',$oldSha,$CurrentSource.ApprovedSha) -FailureCode 'ANDALUCIA_FAST_UI_SESSION_APPROVED_SHA_NOT_ANCESTOR')
  $editableTree = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $CurrentSource.ApprovedSourceRoot -Arguments @('rev-parse',"$([string]$Session.editableHeadSha)`^{tree}") -FailureCode 'ANDALUCIA_FAST_UI_SESSION_EDITABLE_SHA_UNKNOWN' | Select-Object -Last 1)
  if ($editableTree -ne $oldTree) { throw 'ANDALUCIA_FAST_UI_SESSION_EDITABLE_TREE_MISMATCH' }
}

function Assert-AndaluciaFastUiActiveEditableState {
  param([Parameter(Mandatory)]$Session,[Parameter(Mandatory)]$CurrentSource)
  $editableRoot = [IO.Path]::GetFullPath([string]$Session.editableSourceRoot).TrimEnd('\')
  $currentHead = (Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $editableRoot -Arguments @('rev-parse','HEAD') -FailureCode 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_HEAD_INVALID' | Select-Object -Last 1)
  if ($currentHead -notmatch '^[0-9a-f]{40}$') { throw 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_HEAD_INVALID' }
  [void](Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $editableRoot -Arguments @('merge-base','--is-ancestor',[string]$Session.editableHeadSha,$currentHead) -FailureCode 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_HEAD_NOT_DESCENDANT')

  $changedPaths = @()
  $changedPaths += Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $editableRoot -Arguments @('diff','--name-only',"$([string]$Session.editableHeadSha)..$currentHead") -FailureCode 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_DIFF_INVALID'
  $changedPaths += Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $editableRoot -Arguments @('diff','--name-only','HEAD') -FailureCode 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_DIFF_INVALID'
  $changedPaths += Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $editableRoot -Arguments @('diff','--cached','--name-only','HEAD') -FailureCode 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_DIFF_INVALID'
  $changedPaths += Invoke-AndaluciaFastUiReadOnlyGit -RepositoryRoot $editableRoot -Arguments @('ls-files','--others','--exclude-standard') -FailureCode 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_DIFF_INVALID'
  $changedPaths = @($changedPaths | ForEach-Object { ([string]$_).Replace('\','/').TrimStart('/') } | Where-Object { $_ } | Sort-Object -Unique)
  $rejected = @($changedPaths | Where-Object { -not (Test-AndaluciaFastUiAllowedPath -RelativePath $_) })
  if ($rejected.Count -gt 0) { throw "ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_PROTECTED_PATH_CHANGED:$($rejected -join ',')" }
  foreach ($relativePath in $changedPaths) {
    $candidate = [IO.Path]::GetFullPath((Join-Path $editableRoot $relativePath))
    if (-not $candidate.StartsWith("$editableRoot\",[StringComparison]::OrdinalIgnoreCase)) { throw 'ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_PATH_TRAVERSAL_REJECTED' }
    if (Test-Path -LiteralPath $candidate) {
      $item = Get-Item -LiteralPath $candidate -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "ANDALUCIA_FAST_UI_ACTIVE_EDITABLE_REPARSE_POINT_REJECTED:$relativePath" }
    }
  }
  return [pscustomobject]@{ HeadSha=$currentHead; ChangedPaths=$changedPaths }
}

function Assert-AndaluciaFastUiActiveFrontendIdentity {
  param([Parameter(Mandatory)]$Session)
  $identityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
  if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_MISSING' }
  try { $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_INVALID' }
  $editableRoot = [IO.Path]::GetFullPath([string]$Session.editableSourceRoot).TrimEnd('\')
  $approvedSessionRoot = [IO.Path]::GetFullPath([string]$Session.approvedSourceRoot).TrimEnd('\')
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction Stop | Where-Object { $_.LocalAddress -in @('127.0.0.1','::1') })
  $owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
  if ([string]$identity.version -ne 'andalucia-frontend-runtime-v1' -or
      [string]$identity.mode -ne 'fast_ui_development' -or
      $owners.Count -ne 1 -or [int]$owners[0] -ne [int]$Session.frontendPid -or
      [int]$identity.pid -ne [int]$Session.frontendPid -or
      [IO.Path]::GetFullPath([string]$identity.sourceRoot).TrimEnd('\') -ne $editableRoot -or
      [string]$identity.sourceSha -ne [string]$Session.approvedSha -or
      [string]$identity.baselineTree -ne [string]$Session.baselineTreeSha -or
      [IO.Path]::GetFullPath([string]$identity.approvedSourceRoot).TrimEnd('\') -ne $approvedSessionRoot -or
      [IO.Path]::GetFullPath([string]$identity.canonicalProjectRoot).TrimEnd('\') -ne $canonicalRoot.TrimEnd('\') -or
      [int]$identity.backendPid -ne [int]$Session.backendPid -or [int]$identity.port -ne 5173) {
    throw 'ANDALUCIA_FAST_UI_ACTIVE_FRONTEND_IDENTITY_MISMATCH'
  }
  $process = Get-Process -Id ([int]$Session.frontendPid) -ErrorAction Stop
  try { $recordedStart = [DateTime]::Parse([string]$identity.startedAt).ToUniversalTime() } catch { throw 'ANDALUCIA_FAST_UI_ACTIVE_FRONTEND_IDENTITY_MISMATCH' }
  if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $recordedStart).TotalSeconds) -gt 5) { throw 'ANDALUCIA_FAST_UI_ACTIVE_FRONTEND_START_TIME_MISMATCH' }
  $processRecord = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$Session.frontendPid)" -ErrorAction Stop
  $parentRecord = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$Session.frontendLauncherPid)" -ErrorAction Stop
  if (-not $processRecord -or -not $parentRecord -or
      [int]$processRecord.ParentProcessId -ne [int]$Session.frontendLauncherPid -or
      [IO.Path]::GetFileName([string]$processRecord.ExecutablePath) -ne 'node.exe' -or
      [string]$processRecord.CommandLine -notlike '*vite.fast-ui.config.ts*' -or
      [string]$processRecord.CommandLine -notlike "*$editableRoot*" -or
      [IO.Path]::GetFileName([string]$parentRecord.ExecutablePath) -ne 'cmd.exe' -or
      [string]$parentRecord.CommandLine -notlike '*vite.cmd*' -or
      [string]$parentRecord.CommandLine -notlike '*vite.fast-ui.config.ts*' -or
      [string]$parentRecord.CommandLine -notlike "*$editableRoot*") {
    throw 'ANDALUCIA_FAST_UI_ACTIVE_FRONTEND_PROCESS_RELATIONSHIP_MISMATCH'
  }
  return [pscustomobject]@{ Identity=$identity; Process=$process; ProcessRecord=$processRecord; ParentRecord=$parentRecord }
}

function Assert-AndaluciaFastUiRecordedProcessesRetired {
  param([Parameter(Mandatory)]$Session,[Parameter(Mandatory)][int]$CurrentBackendPid,[Parameter(Mandatory)][bool]$CrossVersion)
  foreach ($recordedPid in @([int]$Session.frontendPid,[int]$Session.frontendLauncherPid)) {
    if (Get-CimInstance Win32_Process -Filter "ProcessId=$recordedPid" -ErrorAction SilentlyContinue) {
      throw 'ANDALUCIA_FAST_UI_RECORDED_EDITABLE_PROCESS_STILL_ACTIVE'
    }
  }
  if ($CrossVersion) {
    if (Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$Session.backendPid)" -ErrorAction SilentlyContinue) {
      throw 'ANDALUCIA_FAST_UI_RECORDED_BACKEND_PROCESS_STILL_ACTIVE'
    }
  } elseif ([int]$Session.backendPid -ne $CurrentBackendPid) {
    throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED'
  }
}

function Add-AndaluciaFastUiDurableAuditRecord {
  param([Parameter(Mandatory)][string]$Path,[Parameter(Mandatory)]$Record)
  $encoding = [Text.UTF8Encoding]::new($false)
  $bytes = $encoding.GetBytes(($Record | ConvertTo-Json -Compress -Depth 10) + [Environment]::NewLine)
  $stream = [IO.File]::Open($Path,[IO.FileMode]::Append,[IO.FileAccess]::Write,[IO.FileShare]::Read)
  try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
}

function Get-AndaluciaFastUiFileSha256 {
  param([Parameter(Mandatory)][string]$Path)
  $stream = [IO.File]::OpenRead($Path)
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-','').ToLowerInvariant() }
  finally { $sha256.Dispose(); $stream.Dispose() }
}

function Read-AndaluciaFastUiSessionRecord {
  $sessionItem = Get-Item -LiteralPath $sessionPath -Force
  if (($sessionItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'ANDALUCIA_FAST_UI_SESSION_REPARSE_POINT_REJECTED' }
  $bytes = [IO.File]::ReadAllBytes($sessionPath)
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try { $markerHash = ([BitConverter]::ToString($sha256.ComputeHash($bytes))).Replace('-','').ToLowerInvariant() }
  finally { $sha256.Dispose() }
  try {
    $sessionText = ([Text.UTF8Encoding]::new($false,$true)).GetString($bytes).TrimStart([char]0xfeff)
    $session = $sessionText | ConvertFrom-Json
  }
  catch { throw 'ANDALUCIA_FAST_UI_SESSION_INVALID' }
  return [pscustomobject]@{ Session=$session; MarkerHash=$markerHash }
}

function Complete-AndaluciaFastUiSessionReconciliation {
  param(
    [Parameter(Mandatory)]$Session,
    [Parameter(Mandatory)]$CurrentSource,
    [Parameter(Mandatory)][int]$ProtectedFrontendPid,
    [Parameter(Mandatory)][int]$BackendPid,
    [Parameter(Mandatory)][string]$ExpectedMarkerHash,
    [Parameter(Mandatory)][string]$Reason
  )
  $markerHash = Get-AndaluciaFastUiFileSha256 -Path $sessionPath
  if ($markerHash -ne $ExpectedMarkerHash) { throw 'ANDALUCIA_FAST_UI_SESSION_CHANGED_DURING_RECONCILIATION' }
  $archiveRoot = Join-Path $canonicalRoot '.runtime\fast-ui-session-history'
  if (Test-Path -LiteralPath $archiveRoot) {
    $archiveRootItem = Get-Item -LiteralPath $archiveRoot -Force
    if (-not $archiveRootItem.PSIsContainer -or ($archiveRootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw 'ANDALUCIA_FAST_UI_SESSION_HISTORY_ROOT_INVALID'
    }
  } else {
    [void](New-Item -ItemType Directory -Path $archiveRoot)
  }
  $archiveName = 'fast-ui-development.{0}.{1}.json' -f [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ'),$markerHash.Substring(0,16)
  $archivePath = Join-Path $archiveRoot $archiveName
  if (Test-Path -LiteralPath $archivePath) { throw 'ANDALUCIA_FAST_UI_SESSION_ARCHIVE_CONFLICT' }
  $markerBytes = [IO.File]::ReadAllBytes($sessionPath)
  $archiveStream = [IO.File]::Open($archivePath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::Read)
  try { $archiveStream.Write($markerBytes,0,$markerBytes.Length); $archiveStream.Flush($true) } finally { $archiveStream.Dispose() }
  if ((Get-AndaluciaFastUiFileSha256 -Path $archivePath) -ne $markerHash) {
    throw 'ANDALUCIA_FAST_UI_SESSION_ARCHIVE_HASH_MISMATCH'
  }
  $audit = [ordered]@{
    version = 'andalucia-fast-ui-session-reconciliation-v1'
    recordedAt = [DateTime]::UtcNow.ToString('o')
    event = 'retirement_authorized'
    reason = $Reason
    markerSha256 = $markerHash
    archivePath = $archivePath
    previousApprovedSha = [string]$Session.approvedSha
    currentApprovedSha = $CurrentSource.ApprovedSha
    protectedFrontendPid = $ProtectedFrontendPid
    backendPid = $BackendPid
    session = $Session
  }
  $auditPath = Join-Path $canonicalRoot '.runtime\fast-ui-session-history.jsonl'
  if (Test-Path -LiteralPath $auditPath) {
    $auditItem = Get-Item -LiteralPath $auditPath -Force
    if ($auditItem.PSIsContainer -or ($auditItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw 'ANDALUCIA_FAST_UI_SESSION_HISTORY_AUDIT_INVALID'
    }
  }
  try { Add-AndaluciaFastUiDurableAuditRecord -Path $auditPath -Record $audit } catch { throw 'ANDALUCIA_FAST_UI_SESSION_RECONCILIATION_AUDIT_FAILED' }
  if ((Get-AndaluciaFastUiFileSha256 -Path $sessionPath) -ne $ExpectedMarkerHash) {
    throw 'ANDALUCIA_FAST_UI_SESSION_CHANGED_DURING_RECONCILIATION'
  }
  Remove-Item -LiteralPath $sessionPath -Force
  if (Test-Path -LiteralPath $sessionPath) { throw 'ANDALUCIA_FAST_UI_SESSION_RETIREMENT_FAILED' }
}

$sessionLock = Enter-AndaluciaFastUiSessionLock -CanonicalProjectRoot $canonicalRoot
try {
$currentSource = Resolve-AndaluciaFastUiApprovedSource

if (-not (Test-Path -LiteralPath $sessionPath -PathType Leaf)) {
  Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $currentSource.ApprovedSha
  [void](Get-AndaluciaFastUiBackendState -ExpectedSha $currentSource.ApprovedSha)
  [void](Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $approvedRoot -ExpectedSourceSha $currentSource.ApprovedSha)
  Write-Output 'ANDALUCIA_FAST_UI_SESSION_ALREADY_RECONCILED'
  exit 0
}

$sessionRecord = Read-AndaluciaFastUiSessionRecord
$session = $sessionRecord.Session
$sessionMarkerHash = $sessionRecord.MarkerHash
$currentIdentityPath = Join-Path $canonicalRoot '.runtime\frontend-runtime-identity.json'
try { $currentIdentity = Get-Content -LiteralPath $currentIdentityPath -Raw | ConvertFrom-Json } catch { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_INVALID' }
try { $currentSourceRoot = [IO.Path]::GetFullPath([string]$currentIdentity.sourceRoot).TrimEnd('\') } catch { throw 'ANDALUCIA_FAST_UI_FRONTEND_IDENTITY_INVALID' }
if ($currentSourceRoot -eq $currentSource.ApprovedSourceRoot -and [string]$currentIdentity.mode -ne 'fast_ui_development') {
  [void](Assert-AndaluciaFastUiSessionShape -Session $session -CurrentSource $currentSource)
  [void](Assert-AndaluciaFastUiHistoricalBinding -Session $session -CurrentSource $currentSource)
  Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $currentSource.ApprovedSha
  $backendBefore = Get-AndaluciaFastUiBackendState -ExpectedSha $currentSource.ApprovedSha
  $crossVersion = [string]$session.approvedSha -ne $currentSource.ApprovedSha
  Assert-AndaluciaFastUiRecordedProcessesRetired -Session $session -CurrentBackendPid $backendBefore.Pid -CrossVersion $crossVersion
  $protectedBefore = Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $currentSource.ApprovedSourceRoot -ExpectedSourceSha $currentSource.ApprovedSha
  $backendAfter = Get-AndaluciaFastUiBackendState -ExpectedSha $currentSource.ApprovedSha
  if ($backendAfter.Pid -ne $backendBefore.Pid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
  Assert-AndaluciaFastUiRecordedProcessesRetired -Session $session -CurrentBackendPid $backendAfter.Pid -CrossVersion $crossVersion
  Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $currentSource.ApprovedSha
  $protectedAfter = Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $currentSource.ApprovedSourceRoot -ExpectedSourceSha $currentSource.ApprovedSha
  if ([int]$protectedAfter.Identity.pid -ne [int]$protectedBefore.Identity.pid) { throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_CHANGED' }
  Complete-AndaluciaFastUiSessionReconciliation -Session $session -CurrentSource $currentSource -ProtectedFrontendPid ([int]$protectedAfter.Identity.pid) -BackendPid $backendAfter.Pid -ExpectedMarkerHash $sessionMarkerHash -Reason $(if ($crossVersion) { 'approved_runtime_upgrade' } else { 'protected_frontend_already_active' })
  Write-Output 'ANDALUCIA_FAST_UI_STALE_SESSION_RECONCILED'
  exit 0
}

$null = Assert-AndaluciaFastUiSessionShape -Session $session -CurrentSource $currentSource
$null = Assert-AndaluciaFastUiHistoricalBinding -Session $session -CurrentSource $currentSource
if ([string]$session.approvedSha -ne $currentSource.ApprovedSha) { throw 'ANDALUCIA_FAST_UI_ACTIVE_SESSION_APPROVED_SOURCE_MISMATCH' }
$null = Assert-AndaluciaFastUiActiveEditableState -Session $session -CurrentSource $currentSource
$null = Assert-AndaluciaFastUiActiveFrontendIdentity -Session $session
Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $currentSource.ApprovedSha
$backendBefore = Get-AndaluciaFastUiBackendState -ExpectedSha $currentSource.ApprovedSha
if ($backendBefore.Pid -ne [int]$session.backendPid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
$null = Assert-AndaluciaFastUiActiveFrontendIdentity -Session $session
if ((Get-AndaluciaFastUiFileSha256 -Path $sessionPath) -ne $sessionMarkerHash) { throw 'ANDALUCIA_FAST_UI_SESSION_CHANGED_DURING_RECONCILIATION' }

Stop-AndaluciaFastUiOwnedFrontend -CanonicalProjectRoot $canonicalRoot -ExpectedSourceRoot ([string]$session.editableSourceRoot) -ExpectedSourceSha ([string]$session.approvedSha)
$protectedRuntime = Start-AndaluciaFastUiViteProcess -WorkingDirectory $currentSource.ApprovedSourceRoot -ApprovedSourceRoot $currentSource.ApprovedSourceRoot -CanonicalProjectRoot $canonicalRoot -ApprovedSha $currentSource.ApprovedSha -BaselineTreeSha $currentSource.ApprovedTreeSha -BackendPid $backendBefore.Pid -ProtectedFrontend
try {
  Wait-AndaluciaFastUiFrontend
  $backendAfter = Get-AndaluciaFastUiBackendState -ExpectedSha $currentSource.ApprovedSha
  if ($backendAfter.Pid -ne $backendBefore.Pid) { throw 'ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED' }
  if ($protectedRuntime.Process.HasExited) { throw 'ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_MISMATCH' }
  $protectedIdentity = Assert-AndaluciaProtectedFrontendIdentity -ExpectedSourceRoot $currentSource.ApprovedSourceRoot -ExpectedSourceSha $currentSource.ApprovedSha -ExpectedLauncherPid $protectedRuntime.Process.Id
  Assert-AndaluciaFastUiShutdownGuard -CanonicalProjectRoot $canonicalRoot -ExpectedSha $currentSource.ApprovedSha
  Complete-AndaluciaFastUiSessionReconciliation -Session $session -CurrentSource $currentSource -ProtectedFrontendPid ([int]$protectedIdentity.Identity.pid) -BackendPid $backendAfter.Pid -ExpectedMarkerHash $sessionMarkerHash -Reason 'fast_ui_rollback'
  Write-Output 'ANDALUCIA_PROTECTED_FRONTEND_RESTORED'
} catch {
  throw
}
} finally {
  Exit-AndaluciaFastUiSessionLock -Lock $sessionLock
}
