[CmdletBinding()]
param(
  [string]$SourceRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
  [int]$Port = 8080,
  [int]$BackendPort = 3001,
  [string]$PublicHost = 'app.andaluciaops.com'
)

$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$dist = Join-Path $SourceRoot 'dist'
$entry = Join-Path $SourceRoot 'deployment\windows\andalucia-production-origin.mjs'
if (-not (Test-Path -LiteralPath (Join-Path $dist 'index.html') -PathType Leaf)) { throw 'PRODUCTION_DIST_INDEX_MISSING' }
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw 'PRODUCTION_ORIGIN_ENTRY_MISSING' }
if ($Port -lt 1 -or $Port -gt 65535 -or $BackendPort -lt 1 -or $BackendPort -gt 65535) { throw 'PRODUCTION_ORIGIN_PORT_INVALID' }

$env:ANDALUCIA_PRODUCTION_DIST = $dist
$env:ANDALUCIA_PRODUCTION_ORIGIN_PORT = [string]$Port
$env:ANDALUCIA_PRODUCTION_HOST = $PublicHost
$env:API_PORT = [string]$BackendPort
& $node $entry
exit $LASTEXITCODE
