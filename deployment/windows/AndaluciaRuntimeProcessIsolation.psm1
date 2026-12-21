Set-StrictMode -Version Latest

function Start-AndaluciaIsolatedRuntimeProcess {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][ValidateSet('api','client','origin','fixture-api','fixture-client')][string]$Name,
    [Parameter(Mandatory)][string]$FilePath,
    [Parameter(Mandatory)][string[]]$ArgumentList,
    [Parameter(Mandatory)][string]$WorkingDirectory,
    [Parameter(Mandatory)][string]$StandardOutputPath,
    [Parameter(Mandatory)][string]$StandardErrorPath
  )

  foreach ($requiredPath in @($FilePath,$WorkingDirectory)) {
    if (-not (Test-Path -LiteralPath $requiredPath)) { throw "ANDALUCIA_RUNTIME_PROCESS_PATH_MISSING:$requiredPath" }
  }
  if ([IO.Path]::GetFullPath($StandardOutputPath) -eq [IO.Path]::GetFullPath($StandardErrorPath)) {
    throw 'ANDALUCIA_RUNTIME_PROCESS_LOG_PATHS_MUST_BE_DISTINCT'
  }
  foreach ($logPath in @($StandardOutputPath,$StandardErrorPath)) {
    $logParent = Split-Path -Parent ([IO.Path]::GetFullPath($logPath))
    New-Item -ItemType Directory -Path $logParent -Force | Out-Null
  }

  # A hidden Start-Process launch receives its own Windows console/process
  # boundary. Never reattach the child to the
  # guarded launcher's console and make CTRL_C/CTRL_BREAK/console-close events
  # capable of terminating both the frontend and canonical database owner.
  $process = Start-Process -FilePath $FilePath -ArgumentList $ArgumentList -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -RedirectStandardOutput $StandardOutputPath -RedirectStandardError $StandardErrorPath -PassThru
  if (-not $process -or $process.HasExited) {
    $exitCode = if ($process) { $process.ExitCode } else { 'not-started' }
    throw "ANDALUCIA_RUNTIME_PROCESS_START_FAILED:${Name}:$exitCode"
  }
  return [pscustomobject]@{
    Name = $Name
    Process = $process
    StandardOutputPath = [IO.Path]::GetFullPath($StandardOutputPath)
    StandardErrorPath = [IO.Path]::GetFullPath($StandardErrorPath)
  }
}

Export-ModuleMember -Function Start-AndaluciaIsolatedRuntimeProcess
