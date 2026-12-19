Set-StrictMode -Version Latest

$script:ApprovedVersion = 'andalucia-production-runtime-v1'
$script:ApprovedNodeEnvironment = 'production'
$script:ApprovedOrigins = @(
  'https://app.andaluciaops.com',
  'http://127.0.0.1:8080',
  'http://127.0.0.1:5173',
  'http://localhost:5173'
)

function Get-AndaluciaProductionRuntimeConfiguration {
  [CmdletBinding()]
  param([Parameter(Mandatory = $true)][string]$Path)

  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "ANDALUCIA_PRODUCTION_CONFIGURATION_MISSING:$Path"
  }

  try {
    $raw = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
  } catch {
    throw "ANDALUCIA_PRODUCTION_CONFIGURATION_INVALID_JSON:$($_.Exception.Message)"
  }

  $approvedProperties = @('version', 'nodeEnvironment', 'appOrigins', 'trustLoopbackProxy')
  $propertyNames = @($raw.PSObject.Properties.Name)
  foreach ($required in $approvedProperties) {
    if ($propertyNames -notcontains $required) {
      throw "ANDALUCIA_PRODUCTION_CONFIGURATION_REQUIRED_VALUE_MISSING:$required"
    }
  }
  $unapprovedProperties = @($propertyNames | Where-Object { $_ -notin $approvedProperties })
  if ($unapprovedProperties.Count -gt 0) {
    throw "ANDALUCIA_PRODUCTION_CONFIGURATION_PROPERTY_UNAPPROVED:$($unapprovedProperties -join ',')"
  }

  if ([string]$raw.version -cne $script:ApprovedVersion) {
    throw 'ANDALUCIA_PRODUCTION_CONFIGURATION_VERSION_INVALID'
  }
  if ([string]::IsNullOrWhiteSpace([string]$raw.nodeEnvironment)) {
    throw 'ANDALUCIA_PRODUCTION_NODE_ENV_REQUIRED'
  }
  if ([string]$raw.nodeEnvironment -cne $script:ApprovedNodeEnvironment) {
    throw 'ANDALUCIA_PRODUCTION_NODE_ENV_INVALID'
  }

  $origins = @($raw.appOrigins | ForEach-Object { [string]$_ })
  if ($origins.Count -ne $script:ApprovedOrigins.Count) {
    throw 'ANDALUCIA_PRODUCTION_APP_ORIGIN_INVALID'
  }
  for ($index = 0; $index -lt $script:ApprovedOrigins.Count; $index += 1) {
    $origin = $origins[$index]
    if ([string]::IsNullOrWhiteSpace($origin) -or $origin.Contains('*') -or $origin -cne $script:ApprovedOrigins[$index]) {
      throw 'ANDALUCIA_PRODUCTION_APP_ORIGIN_INVALID'
    }
    try {
      $uri = [Uri]::new($origin, [UriKind]::Absolute)
    } catch {
      throw 'ANDALUCIA_PRODUCTION_APP_ORIGIN_MALFORMED'
    }
    if (-not $uri.IsAbsoluteUri -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') {
      throw 'ANDALUCIA_PRODUCTION_APP_ORIGIN_MALFORMED'
    }
  }

  if ($raw.trustLoopbackProxy -isnot [bool] -or -not [bool]$raw.trustLoopbackProxy) {
    throw 'ANDALUCIA_PRODUCTION_LOOPBACK_PROXY_TRUST_INVALID'
  }

  $appOrigin = $origins -join ','
  $fingerprintInput = "$($script:ApprovedVersion)`n$($script:ApprovedNodeEnvironment)`n$appOrigin`ntrue"
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try {
    $fingerprint = ([BitConverter]::ToString($sha256.ComputeHash([Text.Encoding]::UTF8.GetBytes($fingerprintInput)))).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha256.Dispose()
  }

  [pscustomobject]@{
    Version = $script:ApprovedVersion
    NodeEnvironment = $script:ApprovedNodeEnvironment
    AppOrigin = $appOrigin
    TrustLoopbackProxy = 'true'
    FingerprintSha256 = $fingerprint
  }
}

function Initialize-AndaluciaProductionRuntimeEnvironment {
  [CmdletBinding()]
  param([Parameter(Mandatory = $true)][string]$Path)

  $configuration = Get-AndaluciaProductionRuntimeConfiguration -Path $Path
  $env:NODE_ENV = $configuration.NodeEnvironment
  $env:APP_ORIGIN = $configuration.AppOrigin
  $env:ANDALUCIA_TRUST_LOOPBACK_PROXY = $configuration.TrustLoopbackProxy

  if ($env:NODE_ENV -cne $configuration.NodeEnvironment -or
      $env:APP_ORIGIN -cne $configuration.AppOrigin -or
      $env:ANDALUCIA_TRUST_LOOPBACK_PROXY -cne $configuration.TrustLoopbackProxy) {
    throw 'ANDALUCIA_PRODUCTION_CONFIGURATION_PROPAGATION_FAILED'
  }
  return $configuration
}

Export-ModuleMember -Function Get-AndaluciaProductionRuntimeConfiguration, Initialize-AndaluciaProductionRuntimeEnvironment
