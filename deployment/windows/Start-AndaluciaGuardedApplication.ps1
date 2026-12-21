[CmdletBinding()]
param(
  [string]$SourceRoot,
  [string]$CanonicalProjectRoot,
  [string]$RecoveryAuthorizationId,
  [switch]$ValidateProductionConfigurationOnly
)

$ErrorActionPreference = 'Stop'
$scriptProjectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$projectRoot = if ($CanonicalProjectRoot) { [IO.Path]::GetFullPath($CanonicalProjectRoot) } else { $scriptProjectRoot }
$runtimeSourceRoot = if ($SourceRoot) { [IO.Path]::GetFullPath($SourceRoot) } else { $projectRoot }
$packagePath = Join-Path $runtimeSourceRoot 'package.json'
$canonicalData = [IO.Path]::GetFullPath((Join-Path $projectRoot '.data\postgres'))
$identityPath = Join-Path (Split-Path $canonicalData -Parent) 'andalucia-store-identity.json'
$sourceResolver = Join-Path $PSScriptRoot 'Resolve-AndaluciaApprovedSource.ps1'
$startupLogRoot = Join-Path $projectRoot '.runtime\logs'
$startupLog = Join-Path $startupLogRoot 'guarded-startup.jsonl'
$runtimeOutputLog = Join-Path $startupLogRoot ("guarded-runtime-{0}.log" -f ([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')))
$nodeRoot = Join-Path $env:ProgramFiles 'nodejs'
$gitRoot = Join-Path $env:ProgramFiles 'Git\cmd'
$npmCommand = Join-Path $nodeRoot 'npm.cmd'
$nodeCommand = Join-Path $nodeRoot 'node.exe'
$gitCommand = Join-Path $gitRoot 'git.exe'
$tsxCommand = Join-Path $projectRoot 'node_modules\.bin\tsx.cmd'
$viteCommand = Join-Path $projectRoot 'node_modules\.bin\vite.cmd'
$concurrentlyCommand = Join-Path $projectRoot 'node_modules\.bin\concurrently.cmd'
$recoveryBootstrap = Join-Path $runtimeSourceRoot 'server\recovery-runtime-bootstrap.mjs'
$schemaActivationControl = Join-Path $runtimeSourceRoot 'server\runtime-schema-activation-control.ts'
$processIsolationModule = Join-Path $runtimeSourceRoot 'deployment\windows\AndaluciaRuntimeProcessIsolation.psm1'
$productionConfigurationModule = Join-Path $runtimeSourceRoot 'deployment\windows\AndaluciaProductionRuntimeConfiguration.psm1'
$productionConfigurationPath = Join-Path $runtimeSourceRoot 'deployment\windows\andalucia-production-runtime.json'
$productionOriginEntry = Join-Path $runtimeSourceRoot 'deployment\windows\andalucia-production-origin.mjs'
$productionDistIndex = Join-Path $runtimeSourceRoot 'dist\index.html'

function Initialize-ProductionConfiguration {
  if (-not (Test-Path -LiteralPath $productionConfigurationModule -PathType Leaf)) { throw "ANDALUCIA_PRODUCTION_CONFIGURATION_MODULE_MISSING:$productionConfigurationModule" }
  Import-Module $productionConfigurationModule -Force
  return Initialize-AndaluciaProductionRuntimeEnvironment -Path $productionConfigurationPath
}

if ($ValidateProductionConfigurationOnly) {
  try {
    $validatedConfiguration = Initialize-ProductionConfiguration
    [ordered]@{
      status = 'PRODUCTION_CONFIGURATION_READY'
      version = [string]$validatedConfiguration.Version
      fingerprintSha256 = [string]$validatedConfiguration.FingerprintSha256
      processEnvironmentVerified = $true
    } | ConvertTo-Json -Compress
    exit 0
  } catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
  }
}

function Write-StartupLog([string]$State, [string]$Detail) {
  New-Item -ItemType Directory -Path $startupLogRoot -Force | Out-Null
  $entry = [ordered]@{ version='andalucia-guarded-startup-v1'; recordedAt=[DateTime]::UtcNow.ToString('o'); state=$State; detail=$Detail }
  Add-Content -LiteralPath $startupLog -Value ($entry | ConvertTo-Json -Compress) -Encoding UTF8
}

function Get-FirstFatalRuntimeLine([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return 'runtime exited without captured output' }
  $lines = @(Get-Content -LiteralPath $Path -ErrorAction SilentlyContinue | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
  $fatal = $lines | Where-Object { [string]$_ -match '(?i)(fatal|exception|error|failed|mismatch|denied|refused|cannot|unable)' } | Select-Object -First 1
  if (-not $fatal) { $fatal = $lines | Select-Object -Last 1 }
  if (-not $fatal) { return 'runtime exited without captured output' }
  return (([string]$fatal) -replace '[\r\n;]+', ' ').Trim()
}

function Wait-StartupDependencies([int]$TimeoutSeconds = 90) {
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  $attempt = 0
  do {
    $attempt += 1
    $missing = @(
      @($packagePath, (Join-Path $canonicalData 'PG_VERSION'), $identityPath, $sourceResolver, $npmCommand, $gitCommand) |
        Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) }
    )
    $markerPresent = Test-Path -LiteralPath (Join-Path $canonicalData 'postmaster.pid')
    if ($missing.Count -eq 0 -and -not $markerPresent) { return }
    if ($attempt -eq 1 -or [DateTime]::UtcNow.AddSeconds(5) -ge $deadline) {
      Write-StartupLog 'WAITING' ("attempt={0};missing={1};databaseMarkerPresent={2}" -f $attempt, ($missing -join ','), $markerPresent)
    }
    Start-Sleep -Seconds 5
  } while ([DateTime]::UtcNow -lt $deadline)
  if (Test-Path -LiteralPath (Join-Path $canonicalData 'postmaster.pid')) { throw 'ANDALUCIA_STARTUP_DATABASE_MARKER_PRESENT_REQUIRES_DB3_REVIEW' }
  throw "ANDALUCIA_STARTUP_DEPENDENCY_TIMEOUT:$($missing -join ',')"
}

function Get-ApprovedSourceState {
  if (-not (Test-Path -LiteralPath $sourceResolver -PathType Leaf)) { throw 'ANDALUCIA_RUNTIME_SOURCE_RESOLVER_MISSING' }
  . $sourceResolver
  if ($RecoveryAuthorizationId) {
    return Get-AndaluciaApprovedSourceState -ProjectRoot $runtimeSourceRoot -CanonicalProjectRoot $projectRoot -RecoveryAuthorizationId $RecoveryAuthorizationId
  }
  return Get-AndaluciaApprovedSourceState -ProjectRoot $runtimeSourceRoot -CanonicalProjectRoot $projectRoot
}

try {
  Write-StartupLog 'STARTING' "projectRoot=$projectRoot;sourceRoot=$runtimeSourceRoot;recovery=$([bool]$RecoveryAuthorizationId);outputLog=$runtimeOutputLog"
  Wait-StartupDependencies
  $env:PATH = "$nodeRoot;$gitRoot;$(Join-Path $projectRoot 'node_modules\.bin');$env:SystemRoot\System32;$env:SystemRoot;$env:PATH"
  $identity = Get-Content -LiteralPath $identityPath -Raw | ConvertFrom-Json
  if ($identity.role -ne 'canonical' -or [IO.Path]::GetFullPath([string]$identity.databaseDirectory) -ne $canonicalData) { throw 'ANDALUCIA_CANONICAL_IDENTITY_MISMATCH' }
  $source = Get-ApprovedSourceState

  Set-Location -LiteralPath $runtimeSourceRoot
  $productionConfiguration = Initialize-ProductionConfiguration
  $env:ANDALUCIA_DATA_DIR = $canonicalData
  $env:ANDALUCIA_STORE_ROLE = 'canonical'
  $env:ANDALUCIA_CANONICAL_PROJECT_ROOT = $projectRoot
  $env:ANDALUCIA_CANONICAL_STARTUP_AUTHORIZATION = 'YES_I_APPROVE_GUARDED_CANONICAL_STARTUP'
  $env:ANDALUCIA_ACTIVE_SOURCE_SHA = $source.Sha
  $env:ANDALUCIA_ACTIVE_SOURCE_BRANCH = $source.Branch
  $env:ANDALUCIA_ACTIVE_SOURCE_MODE = $source.Mode
  $env:ANDALUCIA_GUARDED_STARTUP_LOG = $startupLog
  if ($RecoveryAuthorizationId) {
    $env:ANDALUCIA_RECOVERY_AUTHORIZATION_ID = $RecoveryAuthorizationId
    $env:ANDALUCIA_EXPECTED_CANONICAL_DATA_DIR = $canonicalData
  } elseif ($source.Mode -eq 'verified_isolated_main') {
    Remove-Item Env:ANDALUCIA_RECOVERY_AUTHORIZATION_ID -ErrorAction SilentlyContinue
    $env:ANDALUCIA_EXPECTED_CANONICAL_DATA_DIR = $canonicalData
  } else {
    Remove-Item Env:ANDALUCIA_RECOVERY_AUTHORIZATION_ID -ErrorAction SilentlyContinue
    Remove-Item Env:ANDALUCIA_EXPECTED_CANONICAL_DATA_DIR -ErrorAction SilentlyContinue
  }
# Vite 8 closes its listener when a non-interactive launcher's stdin ends
# unless CI mode is enabled. The guarded Task Scheduler runtime is intentionally
# non-interactive, so keep the frontend listener alive without weakening any
# database or process-ownership guard.
  $env:CI = 'true'
# Recovery always reopens the verified previous Schema 027 rollback source.
# Normal startup resolves Schema 028 only from consumed, source-bound migration evidence.
  if ($RecoveryAuthorizationId) {
    $env:ANDALUCIA_REQUIRED_SCHEMA_VERSION = '027'
  } else {
    if (-not (Test-Path -LiteralPath $tsxCommand -PathType Leaf) -or -not (Test-Path -LiteralPath $schemaActivationControl -PathType Leaf)) { throw 'ANDALUCIA_SCHEMA_ACTIVATION_CONTROL_MISSING' }
    $schemaOutput = & $tsxCommand $schemaActivationControl --source-root $runtimeSourceRoot --canonical-root $projectRoot --expected-sha $source.Sha
    if ($LASTEXITCODE -ne 0) { throw "ANDALUCIA_SCHEMA_ACTIVATION_CONTROL_FAILED:$($schemaOutput -join [Environment]::NewLine)" }
    try { $schemaResolution = ($schemaOutput -join [Environment]::NewLine) | ConvertFrom-Json } catch { throw 'ANDALUCIA_SCHEMA_ACTIVATION_CONTROL_INVALID' }
    if ([string]$schemaResolution.requiredSchemaVersion -notin @('027','028')) { throw 'ANDALUCIA_SCHEMA_ACTIVATION_VERSION_UNSUPPORTED' }
    $env:ANDALUCIA_REQUIRED_SCHEMA_VERSION = [string]$schemaResolution.requiredSchemaVersion
  }
  $startedAtUtc = [DateTime]::UtcNow
  Write-StartupLog 'SOURCE_APPROVED' "sha=$($source.Sha);branch=$($source.Branch);mode=$($source.Mode)"
  Write-StartupLog 'PRODUCTION_CONFIGURATION_APPROVED' "fingerprintSha256=$($productionConfiguration.FingerprintSha256);processEnvironmentVerified=true"
  if ($RecoveryAuthorizationId) {
    foreach ($recoveryDependency in @($tsxCommand, $viteCommand, $concurrentlyCommand, $recoveryBootstrap)) {
      if (-not (Test-Path -LiteralPath $recoveryDependency -PathType Leaf)) { throw "ANDALUCIA_RECOVERY_RUNTIME_DEPENDENCY_MISSING:$recoveryDependency" }
    }
    $apiCommand = "`"$tsxCommand`" `"$recoveryBootstrap`" --source-root `"$runtimeSourceRoot`" --canonical-root `"$projectRoot`" --authorization-id `"$RecoveryAuthorizationId`""
    $clientCommand = "`"$viteCommand`" --host 127.0.0.1 --port 5173 --strictPort `"$runtimeSourceRoot`""
    & $concurrentlyCommand -n api,client -c blue,cyan $apiCommand $clientCommand 2>&1 | Tee-Object -FilePath $runtimeOutputLog -Append
    $runtimeExit = $LASTEXITCODE
  } else {
    foreach ($runtimeDependency in @($tsxCommand, $viteCommand, $nodeCommand, $processIsolationModule, $productionOriginEntry, $productionDistIndex)) {
      if (-not (Test-Path -LiteralPath $runtimeDependency -PathType Leaf)) { throw "ANDALUCIA_RUNTIME_DEPENDENCY_MISSING:$runtimeDependency" }
    }
    Import-Module $processIsolationModule -Force
    $apiOutputLog = "$runtimeOutputLog.api.log"
    $apiErrorLog = "$runtimeOutputLog.api.err.log"
    $clientOutputLog = "$runtimeOutputLog.client.log"
    $clientErrorLog = "$runtimeOutputLog.client.err.log"
    $originOutputLog = "$runtimeOutputLog.origin.log"
    $originErrorLog = "$runtimeOutputLog.origin.err.log"
    # Start the database-free frontend first. If it cannot start, the canonical
    # backend is never opened. Once both launches succeed, each remains in its
    # own Windows console boundary and the supervisor observes without killing
    # either sibling.
    $clientRuntime = Start-AndaluciaIsolatedRuntimeProcess -Name client -FilePath $viteCommand -ArgumentList @('--host','127.0.0.1','--port','5173','--strictPort',$runtimeSourceRoot) -WorkingDirectory $runtimeSourceRoot -StandardOutputPath $clientOutputLog -StandardErrorPath $clientErrorLog
    $env:ANDALUCIA_PRODUCTION_DIST = Join-Path $runtimeSourceRoot 'dist'
    $env:ANDALUCIA_PRODUCTION_ORIGIN_PORT = '8080'
    $env:ANDALUCIA_PRODUCTION_HOST = 'app.andaluciaops.com'
    $env:API_PORT = '3001'
    $originRuntime = Start-AndaluciaIsolatedRuntimeProcess -Name origin -FilePath $nodeCommand -ArgumentList @($productionOriginEntry) -WorkingDirectory $runtimeSourceRoot -StandardOutputPath $originOutputLog -StandardErrorPath $originErrorLog
    $apiRuntime = Start-AndaluciaIsolatedRuntimeProcess -Name api -FilePath $tsxCommand -ArgumentList @((Join-Path $runtimeSourceRoot 'server\index.ts')) -WorkingDirectory $runtimeSourceRoot -StandardOutputPath $apiOutputLog -StandardErrorPath $apiErrorLog
    Write-StartupLog 'RUNTIME_COMPONENTS_STARTED' "apiPid=$($apiRuntime.Process.Id);clientPid=$($clientRuntime.Process.Id);originPid=$($originRuntime.Process.Id);consoleIsolation=separate"
    $reportedExits = @{}
    while (-not ($apiRuntime.Process.HasExited -and $clientRuntime.Process.HasExited -and $originRuntime.Process.HasExited)) {
      foreach ($runtime in @($apiRuntime,$clientRuntime,$originRuntime)) {
        if ($runtime.Process.HasExited -and -not $reportedExits.ContainsKey($runtime.Name)) {
          $reportedExits[$runtime.Name] = $true
          Write-StartupLog 'RUNTIME_COMPONENT_EXITED' "component=$($runtime.Name);pid=$($runtime.Process.Id);exitCode=$($runtime.Process.ExitCode);siblingLeftRunning=true"
        }
      }
      Start-Sleep -Milliseconds 500
    }
    foreach ($runtime in @($apiRuntime,$clientRuntime,$originRuntime)) {
      if (-not $reportedExits.ContainsKey($runtime.Name)) {
        Write-StartupLog 'RUNTIME_COMPONENT_EXITED' "component=$($runtime.Name);pid=$($runtime.Process.Id);exitCode=$($runtime.Process.ExitCode);siblingLeftRunning=true"
      }
    }
    $runtimeExit = if ($apiRuntime.Process.ExitCode -ne 0) { $apiRuntime.Process.ExitCode } elseif ($clientRuntime.Process.ExitCode -ne 0) { $clientRuntime.Process.ExitCode } else { $originRuntime.Process.ExitCode }
    foreach ($componentLog in @($apiOutputLog,$apiErrorLog,$clientOutputLog,$clientErrorLog,$originOutputLog,$originErrorLog)) {
      if (Test-Path -LiteralPath $componentLog -PathType Leaf) {
        Add-Content -LiteralPath $runtimeOutputLog -Value ("--- {0} ---" -f $componentLog) -Encoding UTF8
        Get-Content -LiteralPath $componentLog -ErrorAction SilentlyContinue | Add-Content -LiteralPath $runtimeOutputLog -Encoding UTF8
      }
    }
  }
  if ($runtimeExit -ne 0) {
    $responseRoot = Join-Path $projectRoot '.backups\.db2\scheduler\control\responses'
    $gracefulSchedulerStop = Get-ChildItem -LiteralPath $responseRoot -Filter '*.json' -File -ErrorAction SilentlyContinue | ForEach-Object {
      try { Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json } catch { $null }
    } | Where-Object { $_.state -eq 'completed' -and [DateTime]::Parse([string]$_.completedAt).ToUniversalTime() -ge $startedAtUtc } | Select-Object -First 1
    if ($gracefulSchedulerStop) { $runtimeExit = 0 }
  }
  if ($runtimeExit -ne 0) {
    $firstFatal = Get-FirstFatalRuntimeLine $runtimeOutputLog
    Write-StartupLog 'FAILED' "exitCode=$runtimeExit;firstFatal=$firstFatal;outputLog=$runtimeOutputLog"
  }
  Write-StartupLog 'EXITED' "exitCode=$runtimeExit"
  exit $runtimeExit
} catch {
  Write-StartupLog 'FAILED' $_.Exception.Message
  throw
}
