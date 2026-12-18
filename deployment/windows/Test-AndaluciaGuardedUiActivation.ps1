[CmdletBinding()]
param(
    [string]$ExpectedSha,
    [string]$RepositoryRoot,
    [string]$SourceRoot,
    [string]$CanonicalProjectRoot,
    [int]$MaximumBackupAgeHours = 24,
    [switch]$AllowReviewedNonUiPaths,
    [switch]$AllowApprovedLocalCheckpoint,
    [string]$MaintenanceAuthorizationId
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Stop-Readiness {
    param([string]$Code, [string]$Detail)
    throw "$Code`:$Detail"
}

try {
    $scriptProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
    $defaultRoot = if ($RepositoryRoot) { [IO.Path]::GetFullPath($RepositoryRoot) } else { $scriptProjectRoot }
    $sourceRoot = if ($SourceRoot) { [IO.Path]::GetFullPath($SourceRoot) } else { $defaultRoot }
    $projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $defaultRoot }
    $canonicalData = [IO.Path]::GetFullPath((Join-Path $projectRoot '.data\postgres'))
    $identityPath = Join-Path (Split-Path $canonicalData -Parent) 'andalucia-store-identity.json'
    $runtimeTaskName = 'ANDALUCIA OPERATION - Guarded Application'
    $stoppedRuntimeMode = [bool]$MaintenanceAuthorizationId
    $controlScript = Join-Path $sourceRoot 'server\requested-backup-activation-control.ts'
    $tsxCommand = Join-Path $projectRoot 'node_modules\.bin\tsx.cmd'
    $schemaActivationControl = Join-Path $sourceRoot 'server\runtime-schema-activation-control.ts'
    $listenerEvidenceModule = Join-Path $sourceRoot 'deployment\windows\AndaluciaRuntimeListenerEvidence.psm1'
    $runtimeReliabilityModule = Join-Path $sourceRoot 'deployment\windows\AndaluciaRuntimeReliability.psm1'
    $guardedStartupScript = Join-Path $sourceRoot 'deployment\windows\Start-AndaluciaGuardedApplication.ps1'

    $gitRoot = (& git -C $sourceRoot rev-parse --show-toplevel 2>$null).Trim()
    if (-not $gitRoot -or [IO.Path]::GetFullPath($gitRoot) -ne $sourceRoot) { Stop-Readiness 'SOURCE_NOT_AUTHORITATIVE' $sourceRoot }
    $branch = (& git -C $sourceRoot branch --show-current 2>$null).Trim()
    $approvedSource = $null
    $trackedChanges = @(& git -C $sourceRoot status --porcelain)
    if ($trackedChanges.Count -gt 0) { Stop-Readiness 'SOURCE_TRACKED_CHANGES_PRESENT' ($trackedChanges -join '; ') }
    $headSha = (& git -C $sourceRoot rev-parse HEAD 2>$null).Trim()
    $originSha = (& git -C $sourceRoot rev-parse refs/remotes/origin/main 2>$null).Trim()
    if ($branch -ne 'main') {
        if (-not $AllowApprovedLocalCheckpoint) { Stop-Readiness 'SOURCE_BRANCH_NOT_MAIN' $branch }
        $resolverPath = Join-Path $sourceRoot 'deployment\windows\Resolve-AndaluciaApprovedSource.ps1'
        if (-not (Test-Path -LiteralPath $resolverPath -PathType Leaf)) { Stop-Readiness 'APPROVED_SOURCE_RESOLVER_MISSING' $resolverPath }
        . $resolverPath
        try { $approvedSource = Get-AndaluciaApprovedSourceState -ProjectRoot $sourceRoot -CanonicalProjectRoot $projectRoot } catch { Stop-Readiness 'APPROVED_LOCAL_SOURCE_INVALID' $_.Exception.Message }
        if ($approvedSource.Mode -notin @('approved_local_reviewed_ui_checkpoint', 'approved_local_reviewed_backend_checkpoint') -or $approvedSource.Sha -ne $headSha) { Stop-Readiness 'APPROVED_LOCAL_SOURCE_MODE_MISMATCH' ([string]$approvedSource.Mode) }
    }
    if (-not $ExpectedSha) { $ExpectedSha = if ($branch -eq 'main') { $originSha } else { $headSha } }
    $expectedFullSha = (& git -C $sourceRoot rev-parse $ExpectedSha 2>$null).Trim()
    if (-not $headSha -or $headSha -ne $expectedFullSha -or ($branch -eq 'main' -and $headSha -ne $originSha)) { Stop-Readiness 'SOURCE_SHA_MISMATCH' "head=$headSha origin=$originSha expected=$expectedFullSha" }

    if (-not (Test-Path -LiteralPath $guardedStartupScript -PathType Leaf)) { Stop-Readiness 'GUARDED_STARTUP_SCRIPT_MISSING' $guardedStartupScript }
    $productionConfigurationOutput = @(& powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $guardedStartupScript -SourceRoot $sourceRoot -CanonicalProjectRoot $projectRoot -ValidateProductionConfigurationOnly 2>&1)
    if ($LASTEXITCODE -ne 0) { Stop-Readiness 'PRODUCTION_CONFIGURATION_INVALID' ($productionConfigurationOutput -join [Environment]::NewLine) }
    try { $productionConfiguration = ($productionConfigurationOutput -join [Environment]::NewLine) | ConvertFrom-Json } catch { Stop-Readiness 'PRODUCTION_CONFIGURATION_VALIDATION_OUTPUT_INVALID' $_.Exception.Message }
    if ([string]$productionConfiguration.status -ne 'PRODUCTION_CONFIGURATION_READY' -or -not [bool]$productionConfiguration.processEnvironmentVerified -or [string]$productionConfiguration.fingerprintSha256 -notmatch '^[0-9a-f]{64}$') { Stop-Readiness 'PRODUCTION_CONFIGURATION_VALIDATION_FAILED' ($productionConfiguration | ConvertTo-Json -Compress) }

    $targetSchema = '027'
    if ($branch -eq 'main') {
        if (-not (Test-Path -LiteralPath $tsxCommand -PathType Leaf) -or -not (Test-Path -LiteralPath $schemaActivationControl -PathType Leaf)) { Stop-Readiness 'SCHEMA_ACTIVATION_CONTROL_MISSING' $schemaActivationControl }
        $schemaOutput = & $tsxCommand $schemaActivationControl --source-root $sourceRoot --canonical-root $projectRoot --expected-sha $headSha
        if ($LASTEXITCODE -ne 0) { Stop-Readiness 'SCHEMA_ACTIVATION_CONTROL_FAILED' ($schemaOutput -join [Environment]::NewLine) }
        try { $schemaResolution = ($schemaOutput -join [Environment]::NewLine) | ConvertFrom-Json } catch { Stop-Readiness 'SCHEMA_ACTIVATION_CONTROL_INVALID' $_.Exception.Message }
        $targetSchema = [string]$schemaResolution.requiredSchemaVersion
        if ($targetSchema -notin @('027','028')) { Stop-Readiness 'SCHEMA_ACTIVATION_VERSION_UNSUPPORTED' $targetSchema }
    }

    if (-not (Test-Path -LiteralPath (Join-Path $canonicalData 'PG_VERSION') -PathType Leaf)) { Stop-Readiness 'CANONICAL_STORE_MISSING' $canonicalData }
    if (-not (Test-Path -LiteralPath $identityPath -PathType Leaf)) { Stop-Readiness 'CANONICAL_IDENTITY_MISSING' $identityPath }
    $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
    if ($identity.role -ne 'canonical' -or [IO.Path]::GetFullPath([string]$identity.databaseDirectory) -ne $canonicalData) { Stop-Readiness 'CANONICAL_IDENTITY_MISMATCH' ([string]$identity.storeId) }

    $health = $null
    $evidence = $null
    $frontendIdentityState = 'NOT_REQUIRED'
    $schemaMigrationActivation = $false
    $stoppedMainActivation = $false
    if ($stoppedRuntimeMode) {
        if (-not (Test-Path -LiteralPath $controlScript -PathType Leaf) -or -not (Test-Path -LiteralPath $tsxCommand -PathType Leaf)) { Stop-Readiness 'STOPPED_RUNTIME_CONTROL_MISSING' $controlScript }
        $controlOutput = & $tsxCommand $controlScript inspect-target --project-root $projectRoot --source-root $sourceRoot --authorization-id $MaintenanceAuthorizationId
        if ($LASTEXITCODE -ne 0) { Stop-Readiness 'STOPPED_RUNTIME_AUTHORIZATION_INVALID' ($controlOutput -join [Environment]::NewLine) }
        try { $evidence = ($controlOutput -join [Environment]::NewLine) | ConvertFrom-Json } catch { Stop-Readiness 'STOPPED_RUNTIME_AUTHORIZATION_INVALID' $_.Exception.Message }
        if ([string]$evidence.targetSha -ne $headSha -or [string]$evidence.targetSha -ne $expectedFullSha -or [string]$evidence.targetBranch -ne $branch) { Stop-Readiness 'STOPPED_RUNTIME_AUTHORIZATION_TARGET_MISMATCH' ([string]$evidence.targetSha) }
        $previousSchema = [string]$evidence.schema
        $validTransition = $previousSchema -eq $targetSchema -or ($previousSchema -eq '027' -and $targetSchema -eq '028')
        if (-not $validTransition -or [string]$evidence.databaseStatus -ne 'HEALTHY' -or [bool]$evidence.migrationRequired -or [bool]$evidence.recoveryRequired) { Stop-Readiness 'STOPPED_RUNTIME_EVIDENCE_DATABASE_INVALID' ($evidence | ConvertTo-Json -Compress) }
        $schemaMigrationActivation = [string]$evidence.authorizationMode -eq 'schema_028_migration_activation'
        $stoppedMainActivation = [string]$evidence.authorizationMode -eq 'stopped_main_runtime_activation'
        if ($schemaMigrationActivation) {
            if ($branch -ne 'main' -or $previousSchema -ne '027' -or $targetSchema -ne '028' -or -not [string]$evidence.historicalRuntimeEvidenceSha256 -or -not [string]$evidence.schemaEvidenceSha256) { Stop-Readiness 'SCHEMA_028_STOPPED_RUNTIME_EVIDENCE_INVALID' ($evidence | ConvertTo-Json -Compress) }
        } elseif ($stoppedMainActivation) {
            # inspect-target already verifies the exact reviewed source-successor
            # transition and every protected recovery binding. Preserve the
            # historical recovery SHA here; the ancestry gate below proves that
            # it is an ancestor of the exact authorized target SHA.
            $historicalRecoverySha = [string]$evidence.previousLiveSha
            if ($branch -ne 'main' -or $previousSchema -ne '028' -or $targetSchema -ne '028' -or $historicalRecoverySha -notmatch '^[0-9a-f]{40}$' -or -not [string]$evidence.historicalRuntimeEvidenceSha256 -or -not [string]$evidence.schemaEvidenceSha256) { Stop-Readiness 'STOPPED_MAIN_ACTIVATION_EVIDENCE_INVALID' ($evidence | ConvertTo-Json -Compress) }
        } elseif (-not $approvedSource -or [string]$approvedSource.PreviousLiveSha -ne [string]$evidence.previousLiveSha) { Stop-Readiness 'STOPPED_RUNTIME_EVIDENCE_PREVIOUS_LIVE_MISMATCH' ([string]$evidence.previousLiveSha) }
        $runtimeSha = [string]$evidence.previousLiveSha
    } else {
        try { $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/api/health' -Method Get -TimeoutSec 5 } catch { Stop-Readiness 'RUNTIME_HEALTH_UNAVAILABLE' $_.Exception.Message }
        if (-not $health.ok -or $health.database.status -notin @('HEALTHY','BACKUP_RECOMMENDED')) { Stop-Readiness 'DATABASE_NOT_HEALTHY' ([string]$health.database.status) }
        $previousSchema = [string]$health.database.migrationVersion
        if ($previousSchema -ne $targetSchema -or $health.database.migrationRequired -or $health.database.recoveryRequired) { Stop-Readiness 'SCHEMA_GATE_FAILED' ($health.database | ConvertTo-Json -Compress) }
        $runtimeSha = [string]$health.application.sha
        if (-not $runtimeSha) { Stop-Readiness 'RUNTIME_SHA_MISSING' 'The health response did not identify its source.' }
    }
    & git -C $sourceRoot merge-base --is-ancestor $runtimeSha $headSha 2>$null
    if ($LASTEXITCODE -ne 0) { Stop-Readiness 'RUNTIME_NOT_ANCESTOR_OF_TARGET' "runtime=$runtimeSha target=$headSha" }

    $changedFiles = @(& git -C $sourceRoot diff --name-only "$runtimeSha..$headSha")
    $uiSafePattern = '^(src/|public/|docs/|AGENTS\.md$|server/[^/]*(browser|responsive|ui|interface)[^/]*\.test\.(ts|tsx|mjs)$)'
    $reviewedNonUiFiles = @($changedFiles | Where-Object { $_ -notmatch $uiSafePattern })
    if ($reviewedNonUiFiles.Count -gt 0 -and -not $AllowReviewedNonUiPaths) { Stop-Readiness 'NON_UI_REVIEW_REQUIRED' ($reviewedNonUiFiles -join ', ') }

    $runtimeTask = Get-ScheduledTask -TaskName $runtimeTaskName -ErrorAction SilentlyContinue
    if (-not $runtimeTask) { Stop-Readiness 'RUNTIME_TASK_MISSING' $runtimeTaskName }
    [xml]$taskDefinition = Export-ScheduledTask -TaskName $runtimeTaskName
    $taskNamespace = [Xml.XmlNamespaceManager]::new($taskDefinition.NameTable)
    $taskNamespace.AddNamespace('t', 'http://schemas.microsoft.com/windows/2004/02/mit/task')
    $taskCommand = $taskDefinition.SelectSingleNode('//t:Actions/t:Exec/t:Command', $taskNamespace).InnerText
    $taskArguments = $taskDefinition.SelectSingleNode('//t:Actions/t:Exec/t:Arguments', $taskNamespace).InnerText
    $taskWorkingDirectory = $taskDefinition.SelectSingleNode('//t:Actions/t:Exec/t:WorkingDirectory', $taskNamespace).InnerText
    $allowHardTerminate = $taskDefinition.SelectSingleNode('//t:Settings/t:AllowHardTerminate', $taskNamespace).InnerText
    $stopOnIdleEnd = $taskDefinition.SelectSingleNode('//t:Settings/t:IdleSettings/t:StopOnIdleEnd', $taskNamespace).InnerText
    $executionTimeLimit = $taskDefinition.SelectSingleNode('//t:Settings/t:ExecutionTimeLimit', $taskNamespace).InnerText
    $legacyLauncher = [IO.Path]::GetFullPath((Join-Path $sourceRoot 'deployment\windows\Start-AndaluciaGuardedApplication.ps1'))
    $isolatedRuntimeRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot '.runtime\live-main-source'))
    $isolatedLauncher = [IO.Path]::GetFullPath((Join-Path $isolatedRuntimeRoot 'deployment\windows\Start-AndaluciaGuardedApplication.ps1'))
    $taskDirectory = [IO.Path]::GetFullPath($taskWorkingDirectory)
    $legacyTaskAction = $sourceRoot -eq $projectRoot -and $taskDirectory -eq $projectRoot -and $taskArguments -like "*$legacyLauncher*"
    $isolatedTaskAction = $taskDirectory -eq $isolatedRuntimeRoot -and $taskArguments -like "*$isolatedLauncher*" -and $taskArguments -like '*-SourceRoot*' -and $taskArguments -like '*-CanonicalProjectRoot*'
    if ((-not $legacyTaskAction -and -not $isolatedTaskAction) -or $taskCommand -notlike '*\WindowsPowerShell\v1.0\powershell.exe') { Stop-Readiness 'RUNTIME_TASK_ACTION_DRIFT' "$taskCommand $taskArguments $taskWorkingDirectory" }
    if ($allowHardTerminate -ne 'false' -or $stopOnIdleEnd -ne 'false' -or $executionTimeLimit -ne 'PT0S') { Stop-Readiness 'RUNTIME_TASK_SAFETY_DRIFT' "AllowHardTerminate=$allowHardTerminate StopOnIdleEnd=$stopOnIdleEnd ExecutionTimeLimit=$executionTimeLimit" }

    if (-not (Test-Path -LiteralPath $listenerEvidenceModule -PathType Leaf)) { Stop-Readiness 'RUNTIME_LISTENER_EVIDENCE_CONTROL_MISSING' $listenerEvidenceModule }
    Import-Module $listenerEvidenceModule -Force
    $markerPath = Join-Path $canonicalData 'postmaster.pid'
    if ($stoppedRuntimeMode) {
        $listenerEvidence = Get-AndaluciaStableRuntimeListeners -RequiredPorts @() -ForbiddenPorts @(3001, 5173, 5174)
        $listeners = @($listenerEvidence.Listeners)
        if ($listeners.Count -ne 0 -or (Test-Path -LiteralPath $markerPath)) { Stop-Readiness 'STOPPED_RUNTIME_EXCLUSIVITY_NOT_VERIFIED' (($listeners | Select-Object LocalPort,OwningProcess | ConvertTo-Json -Compress)) }
    } else {
        $listenerEvidence = Get-AndaluciaStableRuntimeListeners
        $listeners = @($listenerEvidence.Listeners)
        foreach ($listener in $listeners) {
            $listenerProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
            if (-not $listenerProcess -or ([string]$listenerProcess.CommandLine -notlike "*$isolatedRuntimeRoot*" -and [string]$listenerProcess.CommandLine -notlike "*$sourceRoot*")) { Stop-Readiness 'RUNTIME_OWNER_MISMATCH' "port=$($listener.LocalPort) pid=$($listener.OwningProcess)" }
        }
        if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) { Stop-Readiness 'ACTIVE_RUNTIME_MARKER_MISSING' $markerPath }
        if (-not (Test-Path -LiteralPath $runtimeReliabilityModule -PathType Leaf)) { Stop-Readiness 'RUNTIME_RELIABILITY_MODULE_MISSING' $runtimeReliabilityModule }
        Import-Module $runtimeReliabilityModule -Force
        try {
            $frontendIdentity = Resolve-AndaluciaFrontendRuntimeIdentity -CanonicalProjectRoot $projectRoot -ExpectedSourceRoot $isolatedRuntimeRoot -ExpectedSourceSha $runtimeSha
            $frontendIdentityState = [string]$frontendIdentity.State
        } catch {
            Stop-Readiness 'FRONTEND_RUNTIME_IDENTITY_NOT_RECONCILABLE' $_.Exception.Message
        }
    }

    $backupMetadataFiles = @(Get-ChildItem -LiteralPath (Join-Path $projectRoot '.backups') -Filter 'backup-metadata.json' -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
    $latestBackup = $null
    $latestRestore = $null
    foreach ($metadataFile in $backupMetadataFiles) {
        try { $candidate = Get-Content -LiteralPath $metadataFile.FullName -Raw | ConvertFrom-Json } catch { continue }
        if ($stoppedRuntimeMode -and [string]$candidate.backupId -ne [string]$evidence.backupId) { continue }
        if ($candidate.verificationStatus -ne 'VERIFIED' -or $candidate.openTestStatus -ne 'PASS' -or $candidate.preflightStatus -ne 'READY') { continue }
        $restorePath = Join-Path $metadataFile.Directory.FullName 'restore-test.json'
        if (-not (Test-Path -LiteralPath $restorePath -PathType Leaf)) { continue }
        try { $restore = Get-Content -LiteralPath $restorePath -Raw | ConvertFrom-Json } catch { continue }
        if ($restore.status -ne 'RESTORE_TEST_PASSED' -or -not $restore.manifestMatch -or -not $restore.fingerprintMatch -or -not $restore.migrationMatch -or $restore.preflightStatus -ne 'READY') { continue }
        $latestBackup = $candidate
        $latestRestore = $restore
        break
    }
    if (-not $latestBackup) { Stop-Readiness 'VERIFIED_BACKUP_REQUIRED' 'No verified and restore-tested backup was found.' }
    if ($stoppedRuntimeMode) {
        $requiredBackupCategory = if ($schemaMigrationActivation) { 'pre-migration' } elseif ($stoppedMainActivation) { [string]$latestBackup.category } else { 'manual' }
        if ([string]$evidence.backupId -ne [string]$latestBackup.backupId -or [string]$latestBackup.category -ne $requiredBackupCategory -or ($schemaMigrationActivation -and [string]$latestBackup.schemaVersion -ne '027') -or ($stoppedMainActivation -and [string]$latestBackup.schemaVersion -ne '028')) { Stop-Readiness 'STOPPED_RUNTIME_EVIDENCE_BACKUP_MISMATCH' "authorization=$($evidence.backupId) latest=$($latestBackup.backupId) category=$($latestBackup.category) required=$requiredBackupCategory" }
    }
    $backupAgeHours = ([DateTime]::UtcNow - [DateTime]::Parse([string]$latestBackup.createdAt).ToUniversalTime()).TotalHours
    # A stopped-main authorization is bound to the exact immutable recovery
    # backup and is revalidated by inspect-target. Its freshness comes from the
    # new ten-minute, single-use manager authorization; live and migration
    # activations continue to require a recently created backup.
    if ($backupAgeHours -gt $MaximumBackupAgeHours -and -not $stoppedMainActivation) { Stop-Readiness 'VERIFIED_BACKUP_TOO_OLD' ([Math]::Round($backupAgeHours, 2).ToString()) }

    [ordered]@{
        status = if ($stoppedRuntimeMode) { 'READY_STOPPED_RUNTIME' } elseif ($runtimeSha -eq $headSha) { 'ALREADY_ACTIVE' } else { 'READY' }
        targetSha = $headSha
        runtimeSha = $runtimeSha
        branch = $branch
        schema = $targetSchema
        previousSchema = $previousSchema
        targetSchema = $targetSchema
        database = if ($stoppedRuntimeMode) { [string]$evidence.databaseStatus } else { [string]$health.database.status }
        canonicalStoreId = [string]$identity.storeId
        runtimeTaskState = [string]$runtimeTask.State
        frontendIdentityState = $frontendIdentityState
        backupId = [string]$latestBackup.backupId
        backupAgeHours = [Math]::Round($backupAgeHours, 2)
        restoreStatus = [string]$latestRestore.status
        productionConfigurationStatus = [string]$productionConfiguration.status
        productionConfigurationFingerprintSha256 = [string]$productionConfiguration.fingerprintSha256
        productionEnvironmentPropagationVerified = [bool]$productionConfiguration.processEnvironmentVerified
        changedFiles = $changedFiles
        reviewedNonUiFiles = $reviewedNonUiFiles
        reviewedNonUiAuthorizationUsed = [bool]$AllowReviewedNonUiPaths
        maintenanceAuthorizationMode = if ($stoppedRuntimeMode) { [string]$evidence.authorizationMode } else { $null }
        mutationPerformed = $false
    } | ConvertTo-Json -Depth 6
} catch {
    [ordered]@{ status='BLOCKED'; blocker=$_.Exception.Message; mutationPerformed=$false } | ConvertTo-Json -Compress
    exit 1
}
