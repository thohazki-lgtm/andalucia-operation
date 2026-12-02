import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = await mkdtemp(resolve('.test-runtime-process-isolation-'))
const modulePath = resolve('deployment/windows/AndaluciaRuntimeProcessIsolation.psm1')
const fixturePath = join(root, 'fixture.ps1')
const resultPath = join(root, 'result.json')
const psLiteral = value => `'${value.replaceAll("'", "''")}'`

await writeFile(fixturePath, `
param([string]$Role,[string]$HeartbeatPath)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AndaluciaConsoleFixture {
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern uint GetConsoleProcessList(uint[] processList, uint processCount);
}
'@
$consoleProcesses = New-Object uint32[] 64
$consoleProcessCount = [AndaluciaConsoleFixture]::GetConsoleProcessList($consoleProcesses, $consoleProcesses.Length)
@($consoleProcesses[0..([Math]::Max(0,[Math]::Min(63,[int]$consoleProcessCount - 1)))]) | ConvertTo-Json -Compress | Set-Content -LiteralPath "$HeartbeatPath.console" -Encoding UTF8
$deadline = [DateTime]::UtcNow.AddSeconds(30)
while ([DateTime]::UtcNow -lt $deadline) {
  [IO.File]::WriteAllText($HeartbeatPath, ([DateTime]::UtcNow.ToString('o')))
  Start-Sleep -Milliseconds 100
}
`, 'utf8')

const command = `
$ErrorActionPreference = 'Stop'
Import-Module ${psLiteral(modulePath)} -Force
$powershell = (Get-Command powershell.exe).Source
$apiHeartbeat = ${psLiteral(join(root, 'api-heartbeat.txt'))}
$clientHeartbeat = ${psLiteral(join(root, 'client-heartbeat.txt'))}
$api = Start-AndaluciaIsolatedRuntimeProcess -Name fixture-api -FilePath $powershell -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-File',${psLiteral(fixturePath)},'-Role','api','-HeartbeatPath',$apiHeartbeat) -WorkingDirectory ${psLiteral(root)} -StandardOutputPath ${psLiteral(join(root, 'api.out.log'))} -StandardErrorPath ${psLiteral(join(root, 'api.err.log'))}
$client = Start-AndaluciaIsolatedRuntimeProcess -Name fixture-client -FilePath $powershell -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-File',${psLiteral(fixturePath)},'-Role','client','-HeartbeatPath',$clientHeartbeat) -WorkingDirectory ${psLiteral(root)} -StandardOutputPath ${psLiteral(join(root, 'client.out.log'))} -StandardErrorPath ${psLiteral(join(root, 'client.err.log'))}
try {
  $deadline = [DateTime]::UtcNow.AddSeconds(5)
  while ((-not (Test-Path $apiHeartbeat) -or -not (Test-Path $clientHeartbeat) -or -not (Test-Path "$apiHeartbeat.console") -or -not (Test-Path "$clientHeartbeat.console")) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 50 }
  if (-not (Test-Path $apiHeartbeat) -or -not (Test-Path $clientHeartbeat) -or -not (Test-Path "$apiHeartbeat.console") -or -not (Test-Path "$clientHeartbeat.console")) { throw 'FIXTURE_HEARTBEAT_TIMEOUT' }
  $apiConsoleProcesses = @(Get-Content -LiteralPath "$apiHeartbeat.console" -Raw | ConvertFrom-Json)
  $clientConsoleProcesses = @(Get-Content -LiteralPath "$clientHeartbeat.console" -Raw | ConvertFrom-Json)
  $before = (Get-Item $apiHeartbeat).LastWriteTimeUtc
  Stop-Process -Id $client.Process.Id -Force
  $client.Process.WaitForExit(5000) | Out-Null
  Start-Sleep -Milliseconds 500
  $api.Process.Refresh()
  $after = (Get-Item $apiHeartbeat).LastWriteTimeUtc
  [ordered]@{
    apiPid = $api.Process.Id
    clientPid = $client.Process.Id
    distinctProcesses = $api.Process.Id -ne $client.Process.Id
    distinctConsoles = $api.Process.Id -notin $clientConsoleProcesses -and $client.Process.Id -notin $apiConsoleProcesses
    clientExited = $client.Process.HasExited
    apiStillRunning = -not $api.Process.HasExited
    apiHeartbeatAdvanced = $after -gt $before
  } | ConvertTo-Json -Compress | Set-Content -LiteralPath ${psLiteral(resultPath)} -Encoding UTF8
} finally {
  $api.Process.Refresh()
  if (-not $api.Process.HasExited) { Stop-Process -Id $api.Process.Id -Force }
}
`

try {
  execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', command], { encoding: 'utf8', timeout: 20_000 })
  const result = JSON.parse((await readFile(resultPath, 'utf8')).replace(/^\uFEFF/, ''))
  assert.equal(result.distinctProcesses, true)
  assert.equal(result.distinctConsoles, true)
  assert.equal(result.clientExited, true)
  assert.equal(result.apiStillRunning, true)
  assert.equal(result.apiHeartbeatAdvanced, true)
  console.log(JSON.stringify({
    disposableFixture: true,
    windowsConsoleBoundariesSeparated: true,
    frontendTerminationIsolated: true,
    backendRemainedSupervised: true,
    canonicalDatabaseTouched: false,
  }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
