[CmdletBinding()]
param(
  [string]$SourceRoot,
  [string]$CanonicalProjectRoot,
  [ValidatePattern('^[0-9a-fA-F]{40}$')][string]$ApprovedSha
)

$ErrorActionPreference = 'Stop'
$sourceRoot = if ($SourceRoot) { [IO.Path]::GetFullPath($SourceRoot) } else { [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')) }
$projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $sourceRoot }
$runtimeSourceRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.runtime\live-main-source'))
$jobScript = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Invoke-AndaluciaDatabaseJob.ps1'))
$runtimeScript = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Start-AndaluciaGuardedApplication.ps1'))
$shutdownScript = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Stop-AndaluciaGuardedApplication.ps1'))
$shutdownSignalScript = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Signal-AndaluciaWindowsShutdown.cmd'))
$shutdownServiceInstaller = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Install-AndaluciaWindowsShutdownService.ps1'))
$sourceResolver = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Resolve-AndaluciaApprovedSource.ps1'))
$normalStartupCommand = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Start-AndaluciaOperation.cmd'))
$reliabilityModule = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\AndaluciaRuntimeReliability.psm1'))
$processIsolationModule = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\AndaluciaRuntimeProcessIsolation.psm1'))
$productionConfigurationModule = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\AndaluciaProductionRuntimeConfiguration.psm1'))
$productionConfigurationPath = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\andalucia-production-runtime.json'))
$exportRoot = Join-Path $projectRoot '.backups\.db2\scheduler\task-exports'
$currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$runtimeName = 'ANDALUCIA OPERATION - Guarded Application'
$dailyName = 'ANDALUCIA OPERATION - Daily Verified Backup'
$rehearsalName = 'ANDALUCIA OPERATION - Weekly Restore Rehearsal'

function Assert-ApprovedCheckout {
  if (-not (Test-Path -LiteralPath $sourceResolver -PathType Leaf)) { throw 'SCHEDULER_INSTALL_SOURCE_RESOLVER_MISSING' }
  . $sourceResolver
  return Get-AndaluciaApprovedSourceState -ProjectRoot $sourceRoot -CanonicalProjectRoot $projectRoot
}

function Initialize-ApprovedRuntimeSource([string]$ApprovedSha) {
  $runtimeParent = Split-Path $runtimeSourceRoot -Parent
  New-Item -ItemType Directory -Path $runtimeParent -Force | Out-Null
  if (-not (Test-Path -LiteralPath $runtimeSourceRoot)) {
    & git -C $sourceRoot worktree add --quiet --detach $runtimeSourceRoot $ApprovedSha
    if ($LASTEXITCODE -ne 0) { throw 'RUNTIME_SOURCE_WORKTREE_CREATE_FAILED' }
  } else {
    $runtimeGitRoot = ((@(& git -C $runtimeSourceRoot rev-parse --show-toplevel 2>$null)) -join '').Trim()
    if (-not $runtimeGitRoot -or [IO.Path]::GetFullPath($runtimeGitRoot) -ne $runtimeSourceRoot) { throw 'RUNTIME_SOURCE_PATH_NOT_ISOLATED_WORKTREE' }
    if (@(& git -C $runtimeSourceRoot status --porcelain).Count -gt 0) { throw 'RUNTIME_SOURCE_WORKTREE_DIRTY' }
    & git -C $runtimeSourceRoot switch --quiet --detach $ApprovedSha
    if ($LASTEXITCODE -ne 0) { throw 'RUNTIME_SOURCE_WORKTREE_UPDATE_FAILED' }
  }
  $runtimeHead = ((@(& git -C $runtimeSourceRoot rev-parse HEAD)) -join '').Trim()
  if ($runtimeHead -ne $ApprovedSha) { throw 'RUNTIME_SOURCE_WORKTREE_SHA_MISMATCH' }
  $runtimeApprovalPath = Join-Path $projectRoot '.runtime\approved-runtime-source.json'
  $runtimeApprovalTemporary = "$runtimeApprovalPath.tmp"
  [IO.File]::WriteAllText($runtimeApprovalTemporary, (([ordered]@{ version='andalucia-approved-runtime-source-v1'; approvedSha=$ApprovedSha; sourceRoot=$runtimeSourceRoot; approvedAt=[DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Compress)), [Text.UTF8Encoding]::new($false))
  if (Test-Path -LiteralPath $runtimeApprovalPath -PathType Leaf) {
    $runtimeApprovalBackup = "$runtimeApprovalPath.$([Guid]::NewGuid().ToString('N')).bak"
    [IO.File]::Replace($runtimeApprovalTemporary, $runtimeApprovalPath, $runtimeApprovalBackup)
    Remove-Item -LiteralPath $runtimeApprovalBackup -Force
  } else {
    Move-Item -LiteralPath $runtimeApprovalTemporary -Destination $runtimeApprovalPath
  }
  . (Join-Path $runtimeSourceRoot 'deployment\windows\Resolve-AndaluciaApprovedSource.ps1')
  $resolved = Get-AndaluciaApprovedSourceState -ProjectRoot $runtimeSourceRoot -CanonicalProjectRoot $projectRoot
  if ($resolved.Mode -ne 'verified_isolated_main' -or $resolved.Sha -ne $ApprovedSha) { throw 'RUNTIME_SOURCE_WORKTREE_APPROVAL_FAILED' }
  return $resolved
}

function Assert-RuntimeTaskSafety {
  [xml]$definition = Export-ScheduledTask -TaskName $runtimeName
  $namespace = [Xml.XmlNamespaceManager]::new($definition.NameTable)
  $namespace.AddNamespace('t', 'http://schemas.microsoft.com/windows/2004/02/mit/task')
  $stopOnIdleEnd = $definition.SelectSingleNode('//t:Settings/t:IdleSettings/t:StopOnIdleEnd', $namespace).InnerText
  $allowHardTerminate = $definition.SelectSingleNode('//t:Settings/t:AllowHardTerminate', $namespace).InnerText
  $executionLimit = $definition.SelectSingleNode('//t:Settings/t:ExecutionTimeLimit', $namespace).InnerText
  $workingDirectory = $definition.SelectSingleNode('//t:Actions/t:Exec/t:WorkingDirectory', $namespace).InnerText
  if ($stopOnIdleEnd -ne 'false') { throw 'RUNTIME_TASK_SAFETY_DRIFT:StopOnIdleEnd' }
  if ($allowHardTerminate -ne 'false') { throw 'RUNTIME_TASK_SAFETY_DRIFT:AllowHardTerminate' }
  if ($executionLimit -ne 'PT0S') { throw 'RUNTIME_TASK_SAFETY_DRIFT:ExecutionTimeLimit' }
  if ([IO.Path]::GetFullPath($workingDirectory) -ne $runtimeSourceRoot) { throw 'RUNTIME_TASK_SAFETY_DRIFT:WorkingDirectory' }
}

function Set-RuntimeTaskHardTerminateProtection {
  # On this Windows Task Scheduler provider, New-ScheduledTaskSettingsSet
  # accepts -DisallowHardTerminate but does not serialize the setting. The
  # supported COM API exposes the inverse AllowHardTerminate property.
  $service = New-Object -ComObject 'Schedule.Service'
  $service.Connect()
  $folder = $service.GetFolder('\')
  $task = $folder.GetTask($runtimeName)
  $definition = $task.Definition
  $definition.Settings.AllowHardTerminate = $false
  $taskCreateOrUpdate = 6
  $taskLogonInteractiveToken = 3
  $folder.RegisterTaskDefinition($runtimeName, $definition, $taskCreateOrUpdate, $currentUser, $null, $taskLogonInteractiveToken, $null) | Out-Null
}

foreach ($path in @($jobScript, $runtimeScript, $shutdownScript, $shutdownSignalScript, $shutdownServiceInstaller, $sourceResolver,$normalStartupCommand,$reliabilityModule,$processIsolationModule,$productionConfigurationModule,$productionConfigurationPath)) { if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "SCHEDULER_SCRIPT_MISSING:$path" } }
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot '.data\postgres\PG_VERSION') -PathType Leaf)) { throw 'ANDALUCIA_CANONICAL_STORE_MISSING' }
$approvedSource = Assert-ApprovedCheckout
if ($ApprovedSha -and $approvedSource.Sha -ne $ApprovedSha.ToLowerInvariant()) { throw "SCHEDULER_APPROVED_SOURCE_SHA_MISMATCH:$($approvedSource.Sha):$($ApprovedSha.ToLowerInvariant())" }
$activeRuntimeListeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 3001,5173 })
if ($activeRuntimeListeners.Count -gt 0 -or (Test-Path -LiteralPath (Join-Path $projectRoot '.data\postgres\postmaster.pid'))) { throw 'RUNTIME_SOURCE_INSTALL_REQUIRES_GUARDED_STOP' }
$runtimeSource = Initialize-ApprovedRuntimeSource -ApprovedSha $approvedSource.Sha
$runtimeScript = Join-Path $runtimeSourceRoot 'deployment\windows\Start-AndaluciaGuardedApplication.ps1'
$runtimeJobScript = Join-Path $runtimeSourceRoot 'deployment\windows\Invoke-AndaluciaDatabaseJob.ps1'
$runtimeShutdownServiceInstaller = Join-Path $runtimeSourceRoot 'deployment\windows\Install-AndaluciaWindowsShutdownService.ps1'
$runtimeNormalStartupCommand = Join-Path $runtimeSourceRoot 'deployment\windows\Start-AndaluciaOperation.cmd'
$runtimeReliabilityModule = Join-Path $runtimeSourceRoot 'deployment\windows\AndaluciaRuntimeReliability.psm1'
$runtimeProcessIsolationModule = Join-Path $runtimeSourceRoot 'deployment\windows\AndaluciaRuntimeProcessIsolation.psm1'
$runtimeProductionConfigurationModule = Join-Path $runtimeSourceRoot 'deployment\windows\AndaluciaProductionRuntimeConfiguration.psm1'
$runtimeProductionConfigurationPath = Join-Path $runtimeSourceRoot 'deployment\windows\andalucia-production-runtime.json'
foreach ($path in @($runtimeScript,$runtimeJobScript,$runtimeShutdownServiceInstaller,$runtimeNormalStartupCommand,$runtimeReliabilityModule,$runtimeProcessIsolationModule,$runtimeProductionConfigurationModule,$runtimeProductionConfigurationPath)) { if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "RUNTIME_SOURCE_SCRIPT_MISSING:$path" } }

$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$commonSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
# A successful daily backup already rehearses its restore. Only the daily
# backup should catch up after downtime, when both schedules could be overdue.
$rehearsalSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
$runtimeSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd -DisallowHardTerminate -ExecutionTimeLimit ([TimeSpan]::Zero)
$powerShell = Join-Path $PSHOME 'powershell.exe'
$commandPrompt = Join-Path $env:SystemRoot 'System32\cmd.exe'
$runtimeAction = New-ScheduledTaskAction -Execute $powerShell -Argument ("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"{0}`" -SourceRoot `"{1}`" -CanonicalProjectRoot `"{2}`"" -f $runtimeScript,$runtimeSourceRoot,$projectRoot) -WorkingDirectory $runtimeSourceRoot
$dailyAction = New-ScheduledTaskAction -Execute $powerShell -Argument ("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"{0}`" -Job DailyBackup -SourceRoot `"{1}`" -CanonicalProjectRoot `"{2}`"" -f $runtimeJobScript,$runtimeSourceRoot,$projectRoot) -WorkingDirectory $runtimeSourceRoot
$rehearsalAction = New-ScheduledTaskAction -Execute $powerShell -Argument ("-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"{0}`" -Job WeeklyRestoreRehearsal -SourceRoot `"{1}`" -CanonicalProjectRoot `"{2}`"" -f $runtimeJobScript,$runtimeSourceRoot,$projectRoot) -WorkingDirectory $runtimeSourceRoot
$dailyTrigger = New-ScheduledTaskTrigger -Daily -At '02:00'
$rehearsalTrigger = New-ScheduledTaskTrigger -Weekly -WeeksInterval 1 -DaysOfWeek Sunday -At '03:30'
$runtimeTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$runtimeTrigger.Delay = 'PT45S'

Register-ScheduledTask -TaskName $runtimeName -Action $runtimeAction -Trigger $runtimeTrigger -Principal $principal -Settings $runtimeSettings -Description 'Guarded ANDALUCÍA OPERATION runtime started after Windows logon and used to restore the pre-backup running state.' -Force | Out-Null
Register-ScheduledTask -TaskName $dailyName -Action $dailyAction -Trigger $dailyTrigger -Principal $principal -Settings $commonSettings -Description 'Creates an offline DB-2 verified DAILY backup and applies protected seven-generation retention.' -Force | Out-Null
Register-ScheduledTask -TaskName $rehearsalName -Action $rehearsalAction -Trigger $rehearsalTrigger -Principal $principal -Settings $rehearsalSettings -Description 'Runs the DB-2 restore rehearsal against the latest suitable verified backup without promotion.' -Force | Out-Null
Set-RuntimeTaskHardTerminateProtection
Assert-RuntimeTaskSafety
& $runtimeShutdownServiceInstaller -SourceRoot $runtimeSourceRoot -CanonicalProjectRoot $projectRoot

$programsRoot = [Environment]::GetFolderPath('Programs')
$shortcutRoot = Join-Path $programsRoot 'ANDALUCIA OPERATION'
$shortcutPath = Join-Path $shortcutRoot 'Start ANDALUCIA OPERATION.lnk'
New-Item -ItemType Directory -Path $shortcutRoot -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $commandPrompt
$shortcut.Arguments = ('/c ""{0}" "{1}""' -f $runtimeNormalStartupCommand,$projectRoot)
$shortcut.WorkingDirectory = $runtimeSourceRoot
$shortcut.Description = 'Start the unchanged approved ANDALUCÍA OPERATION runtime without deployment or recovery authorization.'
$shortcut.Save()

New-Item -ItemType Directory -Path $exportRoot -Force | Out-Null
foreach ($name in @($runtimeName,$dailyName,$rehearsalName)) {
  $safeName = ($name -replace '[^A-Za-z0-9.-]', '_') + '.xml'
  Export-ScheduledTask -TaskName $name | Set-Content -LiteralPath (Join-Path $exportRoot $safeName) -Encoding Unicode
}

Get-ScheduledTask -TaskName $runtimeName,$dailyName,$rehearsalName | Select-Object TaskName,State,TaskPath
