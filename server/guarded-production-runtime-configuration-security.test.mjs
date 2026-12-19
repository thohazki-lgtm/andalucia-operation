import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve('.')
const windows = join(root, 'deployment', 'windows')
const modulePath = join(windows, 'AndaluciaProductionRuntimeConfiguration.psm1')
const configurationPath = join(windows, 'andalucia-production-runtime.json')
const startupPath = join(windows, 'Start-AndaluciaGuardedApplication.ps1')
const preflightPath = join(windows, 'Test-AndaluciaGuardedUiActivation.ps1')
const schedulerPath = join(windows, 'Install-AndaluciaDatabaseScheduler.ps1')
const powerShell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const fixture = await mkdtemp(join(tmpdir(), 'andalucia-production-runtime-configuration-'))
const approved = JSON.parse(await readFile(configurationPath, 'utf8'))

const quotePowerShell = value => `'${String(value).replaceAll("'", "''")}'`
const evaluate = path => {
  const childProbe = 'console.log(JSON.stringify({nodeEnvironment:process.env.NODE_ENV,appOrigin:process.env.APP_ORIGIN,trustLoopbackProxy:process.env.ANDALUCIA_TRUST_LOOPBACK_PROXY}))'
  const command = `Import-Module ${quotePowerShell(modulePath)} -Force; $c=Initialize-AndaluciaProductionRuntimeEnvironment -Path ${quotePowerShell(path)}; $child=(& node -e ${quotePowerShell(childProbe)})|ConvertFrom-Json; [ordered]@{nodeEnvironment=$env:NODE_ENV;appOrigin=$env:APP_ORIGIN;trustLoopbackProxy=$env:ANDALUCIA_TRUST_LOOPBACK_PROXY;fingerprintSha256=$c.FingerprintSha256;childEnvironment=$child}|ConvertTo-Json -Compress -Depth 4`
  return spawnSync(powerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', command], { cwd: root, encoding: 'utf8' })
}
const writeFixture = async (name, value) => {
  const path = join(fixture, name)
  await writeFile(path, JSON.stringify(value), 'utf8')
  return path
}
const expectRejected = async (name, value, code) => {
  const result = evaluate(await writeFixture(name, value))
  assert.notEqual(result.status, 0, `${name} unexpectedly passed`)
  assert.match(`${result.stdout}\n${result.stderr}`, new RegExp(code))
}

try {
  const valid = evaluate(configurationPath)
  assert.equal(valid.status, 0, valid.stderr)
  const validResult = JSON.parse(valid.stdout.trim())
  const expectedEnvironment = {
    nodeEnvironment: 'production',
    appOrigin: 'https://app.andaluciaops.com,http://127.0.0.1:8080,http://127.0.0.1:5173,http://localhost:5173',
    trustLoopbackProxy: 'true'
  }
  assert.deepEqual({ nodeEnvironment: validResult.nodeEnvironment, appOrigin: validResult.appOrigin, trustLoopbackProxy: validResult.trustLoopbackProxy }, expectedEnvironment)
  assert.deepEqual(validResult.childEnvironment, expectedEnvironment)
  assert.match(validResult.fingerprintSha256, /^[0-9a-f]{64}$/)

  const missingNodeEnvironment = { ...approved }
  delete missingNodeEnvironment.nodeEnvironment
  await expectRejected('missing-node-environment.json', missingNodeEnvironment, 'REQUIRED_VALUE_MISSING:nodeEnvironment')
  const missingOrigins = { ...approved }
  delete missingOrigins.appOrigins
  await expectRejected('missing-app-origins.json', missingOrigins, 'REQUIRED_VALUE_MISSING:appOrigins')
  await expectRejected('invalid-node-environment.json', { ...approved, nodeEnvironment: 'development' }, 'NODE_ENV_INVALID')
  await expectRejected('unapproved-origin.json', { ...approved, appOrigins: ['https://attacker.example', ...approved.appOrigins.slice(1)] }, 'APP_ORIGIN_INVALID')
  await expectRejected('wildcard-origin.json', { ...approved, appOrigins: ['https://*.andaluciaops.com', ...approved.appOrigins.slice(1)] }, 'APP_ORIGIN_INVALID')
  await expectRejected('malformed-origin.json', { ...approved, appOrigins: ['not-an-origin', ...approved.appOrigins.slice(1)] }, 'APP_ORIGIN_INVALID')
  await expectRejected('incorrect-proxy-trust.json', { ...approved, trustLoopbackProxy: false }, 'LOOPBACK_PROXY_TRUST_INVALID')
  await expectRejected('unapproved-property.json', { ...approved, extraSetting: 'not-approved' }, 'PROPERTY_UNAPPROVED:extraSetting')

  const startupValidation = spawnSync(powerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', startupPath, '-SourceRoot', root, '-CanonicalProjectRoot', root, '-ValidateProductionConfigurationOnly'], { cwd: root, encoding: 'utf8' })
  assert.equal(startupValidation.status, 0, startupValidation.stderr)
  const startupResult = JSON.parse(startupValidation.stdout.trim())
  assert.equal(startupResult.status, 'PRODUCTION_CONFIGURATION_READY')
  assert.equal(startupResult.processEnvironmentVerified, true)
  assert.match(startupResult.fingerprintSha256, /^[0-9a-f]{64}$/)

  const [startup, preflight, scheduler, moduleSource] = await Promise.all([
    readFile(startupPath, 'utf8'),
    readFile(preflightPath, 'utf8'),
    readFile(schedulerPath, 'utf8'),
    readFile(modulePath, 'utf8')
  ])
  assert.match(startup, /Initialize-AndaluciaProductionRuntimeEnvironment/)
  assert.match(startup, /PRODUCTION_CONFIGURATION_APPROVED/)
  assert.match(preflight, /-ValidateProductionConfigurationOnly/)
  assert.match(preflight, /productionConfigurationFingerprintSha256/)
  assert.match(scheduler, /Start-AndaluciaGuardedApplication\.ps1/)
  assert.match(scheduler, /AndaluciaProductionRuntimeConfiguration\.psm1/)
  assert.match(scheduler, /andalucia-production-runtime\.json/)
  assert.doesNotMatch(`${startup}\n${moduleSource}`, /SetEnvironmentVariable\s*\(/)

  const trustedOriginProbe = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '--eval', `
    import assert from 'node:assert/strict'
    import { assertTrustedOrigin } from './server/auth-service.ts'
    process.env.NODE_ENV = 'production'
    process.env.APP_ORIGIN = 'https://app.andaluciaops.com,http://127.0.0.1:8080,http://127.0.0.1:5173,http://localhost:5173'
    assert.doesNotThrow(() => assertTrustedOrigin({ headers: { origin: 'https://app.andaluciaops.com' } }))
    assert.doesNotThrow(() => assertTrustedOrigin({ headers: { origin: 'http://127.0.0.1:8080' } }))
    assert.doesNotThrow(() => assertTrustedOrigin({ headers: { origin: 'http://127.0.0.1:5173' } }))
    assert.throws(() => assertTrustedOrigin({ headers: { origin: 'http://localhost:8080' } }), error => error?.code === 'UNTRUSTED_ORIGIN')
    assert.throws(() => assertTrustedOrigin({ headers: { origin: 'https://attacker.example' } }), error => error?.code === 'UNTRUSTED_ORIGIN')
  `], { cwd: root, encoding: 'utf8' })
  assert.equal(trustedOriginProbe.status, 0, `${trustedOriginProbe.stdout}\n${trustedOriginProbe.stderr}`)

  console.log(JSON.stringify({
    exactProductionEnvironmentPropagated: true,
    missingAndInvalidConfigurationRejected: true,
    wildcardAndUnapprovedOriginsRejected: true,
    loopbackProxyTrustBound: true,
    scheduledStartupUsesValidatedEntryPoint: true,
    preflightRuntimeConfigurationParity: true,
    csrfTrustedOriginEnforced: true,
    globalEnvironmentUnchanged: true
  }, null, 2))
} finally {
  await rm(fixture, { recursive: true, force: true })
}
