import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { loadConfigFromFile } from 'vite'

const fixtureRoot = resolve('.tmp-tests')
await mkdir(fixtureRoot, { recursive: true })
const root = await mkdtemp(join(fixtureRoot, 'andalucia-fast-ui-security-'))
const repository = join(root, 'repository')
const approved = join(root, 'approved')
const editable = join(root, 'editable')
const canonical = join(root, 'canonical')
const modulePath = resolve('deployment/windows/AndaluciaFastUiDevelopment.psm1')
const startSource = await readFile(resolve('deployment/windows/Start-AndaluciaFastUiFrontend.ps1'), 'utf8')
const restoreSource = await readFile(resolve('deployment/windows/Restore-AndaluciaProtectedFrontend.ps1'), 'utf8')
const configSource = await readFile(resolve('vite.fast-ui.config.ts'), 'utf8')
const ps = value => `'${String(value).replaceAll("'", "''")}'`
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const resolveSource = (editableRoot = editable) => {
  const command = `Import-Module ${ps(modulePath)} -Force; Resolve-AndaluciaFastUiDevelopmentSource -EditableSourceRoot ${ps(editableRoot)} -ApprovedSourceRoot ${ps(approved)} -CanonicalProjectRoot ${ps(canonical)} | ConvertTo-Json -Depth 5`
  return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', command], { encoding: 'utf8' })
}

try {
  await mkdir(repository, { recursive: true })
  git(repository, 'init')
  git(repository, 'config', 'user.email', 'fixture@andalucia.invalid')
  git(repository, 'config', 'user.name', 'ANDALUCIA Fixture')
  await mkdir(join(repository, 'src', 'assets'), { recursive: true })
  await mkdir(join(repository, 'server'), { recursive: true })
  await mkdir(join(repository, 'deployment', 'windows'), { recursive: true })
  await writeFile(join(repository, 'src', 'App.tsx'), 'export const App = () => null\n')
  await writeFile(join(repository, 'src', 'styles.css'), 'body { color: black; }\n')
  await writeFile(join(repository, 'src', 'auth.tsx'), 'export const auth = true\n')
  await writeFile(join(repository, 'server', 'index.ts'), 'export const server = true\n')
  await writeFile(join(repository, 'package.json'), '{"private":true}\n')
  await writeFile(join(repository, 'vite.fast-ui.config.ts'), 'export default {}\n')
  git(repository, 'add', '.')
  git(repository, 'commit', '-m', 'fixture baseline')
  const sha = git(repository, 'rev-parse', 'HEAD')
  git(repository, 'worktree', 'add', '--detach', approved, sha)
  git(repository, 'worktree', 'add', '-b', 'fixture-editable', editable, sha)
  await mkdir(join(canonical, '.runtime'), { recursive: true })
  await writeFile(join(canonical, '.runtime', 'approved-runtime-source.json'), JSON.stringify({ version: 'andalucia-approved-runtime-source-v1', approvedSha: sha, sourceRoot: approved }))

  await writeFile(join(editable, 'src', 'styles.css'), 'body { color: green; }\n')
  let result = resolveSource()
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const permitted = JSON.parse(result.stdout)
  assert.deepEqual(permitted.ChangedPaths, ['src/styles.css'])
  git(editable, 'checkout', '--', 'src/styles.css')

  await writeFile(join(editable, 'src', 'App.tsx'), 'export const App = () => <main />\n')
  result = resolveSource()
  assert.equal(result.status, 0, result.stderr || result.stdout)
  git(editable, 'checkout', '--', 'src/App.tsx')

  for (const [path, content, expected] of [
    ['server/index.ts', 'export const server = false\n', 'ANDALUCIA_FAST_UI_PROTECTED_PATH_CHANGED'],
    ['src/auth.tsx', 'export const auth = false\n', 'ANDALUCIA_FAST_UI_PROTECTED_PATH_CHANGED'],
    ['package.json', '{"private":false}\n', 'ANDALUCIA_FAST_UI_PROTECTED_PATH_CHANGED'],
  ]) {
    await writeFile(join(editable, path), content)
    result = resolveSource()
    assert.notEqual(result.status, 0, `${path} must be rejected`)
    assert.match(`${result.stderr}\n${result.stdout}`, new RegExp(expected))
    git(editable, 'checkout', '--', path)
  }

  result = resolveSource(canonical)
  assert.notEqual(result.status, 0)
  assert.match(`${result.stderr}\n${result.stdout}`, /ANDALUCIA_FAST_UI_EDITABLE_ROOT_NOT_ISOLATED/)

  assert.doesNotMatch(startSource, /Stop-Process|taskkill|server[\\/]index\.ts/i)
  assert.doesNotMatch(restoreSource, /Stop-Process|taskkill|server[\\/]index\.ts/i)
  assert.match(startSource, /Get-AndaluciaFastUiBackendState/)
  assert.match(startSource, /ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED/)
  assert.match(startSource, /frontendOwners\.Count -ne 1/)
  assert.match(startSource, /\[int\]\$identity\.pid -ne \[int\]\$frontendOwners\[0\]/)
  assert.match(startSource, /frontendLauncherPid = \$developmentRuntime\.Process\.Id/)
  assert.doesNotMatch(startSource, /\[int\]\$identity\.pid -ne \$developmentRuntime\.Process\.Id/)
  assert.match(startSource, /ANDALUCIA_FAST_UI_DEVELOPMENT_START_TIME_MISMATCH/)
  assert.match(restoreSource, /ProtectedFrontend/)
  assert.match(restoreSource, /frontendOwners\.Count -ne 1/)
  assert.match(restoreSource, /\[int\]\$identity\.pid -ne \[int\]\$frontendOwners\[0\]/)
  assert.doesNotMatch(restoreSource, /\[int\]\$identity\.pid -ne \$protectedRuntime\.Process\.Id/)
  assert.match(restoreSource, /ANDALUCIA_FAST_UI_PROTECTED_START_TIME_MISMATCH/)
  assert.match(restoreSource, /ParentProcessId -ne \$ExpectedLauncherPid/)
  assert.match(restoreSource, /GetFileName\(\[string\]\$frontendProcessRecord\.ExecutablePath\) -ne 'node\.exe'/)
  assert.match(restoreSource, /CommandLine -notlike \"\*\$expectedRoot\*\"/)
  assert.match(restoreSource, /ANDALUCIA_FAST_UI_STALE_SESSION_RECONCILED/)
  assert.match(restoreSource, /ANDALUCIA_FAST_UI_SESSION_ALREADY_RECONCILED/)
  assert.match(restoreSource, /ANDALUCIA_FAST_UI_RECORDED_EDITABLE_PROCESS_STILL_ACTIVE/)
  assert.match(restoreSource, /ANDALUCIA_FAST_UI_SESSION_REPARSE_POINT_REJECTED/)
  assert.match(restoreSource, /FileMode\]::CreateNew/)
  assert.match(restoreSource, /Flush\(\$true\)/)
  assert.match(configSource, /ANDALUCIA_FAST_UI_CONFIG_NOT_APPROVED/)
  assert.match(configSource, /FAST_UI_MUTATION_BLOCKED/)
  assert.match(configSource, /Content-Security-Policy/)
  assert.match(configSource, /randomBytes\(18\)/)
  assert.match(configSource, /script-src 'self' 'nonce-\$\{fastUiScriptNonce\}'/)
  assert.doesNotMatch(configSource, /script-src[^;]*(?:'unsafe-inline'|'unsafe-eval')/)
  assert.match(configSource, /transformIndexHtml:[\s\S]*order: 'post'/)
  assert.match(configSource, /fast_ui_development/)
  assert.match(configSource, /await context\.server\.close\(\)/)

  const previousFastUiEnvironment = Object.fromEntries([
    'ANDALUCIA_FAST_UI_MODE',
    'ANDALUCIA_FAST_UI_EDITABLE_ROOT',
    'ANDALUCIA_FAST_UI_APPROVED_ROOT',
    'ANDALUCIA_CANONICAL_PROJECT_ROOT',
    'ANDALUCIA_ACTIVE_SOURCE_SHA',
    'ANDALUCIA_FAST_UI_BASELINE_TREE',
    'ANDALUCIA_FAST_UI_BACKEND_PID',
  ].map(name => [name, process.env[name]]))
  Object.assign(process.env, {
    ANDALUCIA_FAST_UI_MODE: '1',
    ANDALUCIA_FAST_UI_EDITABLE_ROOT: editable,
    ANDALUCIA_FAST_UI_APPROVED_ROOT: approved,
    ANDALUCIA_CANONICAL_PROJECT_ROOT: canonical,
    ANDALUCIA_ACTIVE_SOURCE_SHA: 'a'.repeat(40),
    ANDALUCIA_FAST_UI_BASELINE_TREE: 'b'.repeat(40),
    ANDALUCIA_FAST_UI_BACKEND_PID: '333',
  })
  try {
    const loadedFastUiConfig = await loadConfigFromFile(
      { command: 'serve', mode: 'development' },
      resolve('vite.fast-ui.config.ts'),
    )
    assert.ok(loadedFastUiConfig)
    const securityPlugin = loadedFastUiConfig.config.plugins.find(plugin => plugin?.name === 'andalucia-fast-ui-security-policy')
    assert.ok(securityPlugin)

    let fastUiMiddleware
    securityPlugin.configureServer({ middlewares: { use(handler) { fastUiMiddleware = handler } } })
    assert.equal(typeof fastUiMiddleware, 'function')
    const responseHeaders = new Map()
    let middlewareContinued = false
    fastUiMiddleware(
      { method: 'GET', url: '/' },
      { setHeader(name, value) { responseHeaders.set(name.toLowerCase(), String(value)) } },
      () => { middlewareContinued = true },
    )
    assert.equal(middlewareContinued, true)

    const refreshPreamble = `<script type="module">\nimport RefreshRuntime from "/@react-refresh"\nRefreshRuntime.injectIntoGlobalHook(window)\nwindow.__vite_plugin_react_preamble_installed__ = true\n</script>\n<script type="module" src="/src/main.tsx"></script>`
    const transformHook = securityPlugin.transformIndexHtml
    const transformedHtml = await transformHook.handler(refreshPreamble)
    const nonce = transformedHtml.match(/<script nonce="([^"]+)" type="module">/)?.[1]
    assert.ok(nonce, 'React Refresh preamble must receive a nonce')
    const escapedNonce = nonce.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    assert.match(responseHeaders.get('content-security-policy'), new RegExp(`script-src 'self' 'nonce-${escapedNonce}'`))
    assert.doesNotMatch(responseHeaders.get('content-security-policy'), /script-src[^;]*(?:'unsafe-inline'|'unsafe-eval')/)
    assert.match(transformedHtml, /<script type="module" src="\/src\/main\.tsx"><\/script>/)
    assert.doesNotMatch(transformedHtml, /<script nonce="[^"]+" type="module" src=/)
  } finally {
    for (const [name, value] of Object.entries(previousFastUiEnvironment)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  const rollbackApproved = join(root, 'rollback-approved')
  const rollbackCanonical = join(root, 'rollback-canonical')
  const rollbackEditable = join(root, 'rollback-editable')
  const rollbackModule = join(rollbackApproved, 'deployment', 'windows', 'AndaluciaFastUiDevelopment.psm1')
  const rollbackScript = resolve('deployment/windows/Restore-AndaluciaProtectedFrontend.ps1')
  const rollbackSession = join(rollbackCanonical, '.runtime', 'fast-ui-development.json')
  const rollbackIdentity = join(rollbackCanonical, '.runtime', 'frontend-runtime-identity.json')
  const startedAt = new Date(Date.now() - 2_000).toISOString()
  await mkdir(join(rollbackCanonical, '.runtime'), { recursive: true })
  await mkdir(rollbackApproved, { recursive: true })
  git(rollbackApproved, 'init')
  git(rollbackApproved, 'config', 'user.email', 'fixture@andalucia.invalid')
  git(rollbackApproved, 'config', 'user.name', 'ANDALUCIA Fixture')
  await writeFile(join(rollbackApproved, 'approved-version.txt'), 'old approved runtime\n')
  git(rollbackApproved, 'add', '.')
  git(rollbackApproved, 'commit', '-m', 'old approved runtime')
  const oldApprovedSha = git(rollbackApproved, 'rev-parse', 'HEAD')
  const oldBaselineTree = git(rollbackApproved, 'rev-parse', 'HEAD^{tree}')
  const primaryBranch = git(rollbackApproved, 'rev-parse', '--abbrev-ref', 'HEAD')
  git(rollbackApproved, 'checkout', '-b', 'fixture-divergent', oldApprovedSha)
  await writeFile(join(rollbackApproved, 'approved-version.txt'), 'divergent runtime\n')
  git(rollbackApproved, 'add', '.')
  git(rollbackApproved, 'commit', '-m', 'divergent runtime')
  const divergentSha = git(rollbackApproved, 'rev-parse', 'HEAD')
  const divergentTree = git(rollbackApproved, 'rev-parse', 'HEAD^{tree}')
  git(rollbackApproved, 'checkout', primaryBranch)
  await writeFile(join(rollbackApproved, 'approved-version.txt'), 'current approved runtime\n')
  git(rollbackApproved, 'add', '.')
  git(rollbackApproved, 'commit', '-m', 'current approved runtime')
  const approvedSha = git(rollbackApproved, 'rev-parse', 'HEAD')
  const baselineTree = git(rollbackApproved, 'rev-parse', 'HEAD^{tree}')
  git(rollbackApproved, 'worktree', 'add', '-b', 'fixture-rollback-editable', rollbackEditable, approvedSha)
  await writeFile(join(rollbackEditable, 'editable-state.txt'), 'worktree moved after session\n')
  git(rollbackEditable, 'add', '.')
  git(rollbackEditable, 'commit', '-m', 'move editable worktree after session')
  await mkdir(join(rollbackApproved, 'deployment', 'windows'), { recursive: true })
  await writeFile(rollbackModule, `
function Resolve-AndaluciaFastUiDevelopmentSource {
  param([string]$EditableSourceRoot,[string]$ApprovedSourceRoot,[string]$CanonicalProjectRoot)
  [pscustomobject]@{ EditableSourceRoot=[IO.Path]::GetFullPath($EditableSourceRoot); EditableHeadSha='${approvedSha}'; ApprovedSourceRoot=[IO.Path]::GetFullPath($ApprovedSourceRoot).TrimEnd('\\'); ApprovedSha='${approvedSha}'; BaselineTreeSha='${baselineTree}' }
}
function Assert-AndaluciaFastUiShutdownGuard {}
$script:BackendReadCount = 0
function Get-AndaluciaFastUiBackendState {
  $script:BackendReadCount++
  if ($env:ANDALUCIA_FIXTURE_MARKER_CHANGES -eq '1' -and $script:BackendReadCount -gt 1) { Set-Content -LiteralPath $env:ANDALUCIA_FIXTURE_SESSION_PATH -Value '{"tampered":true}' -Encoding UTF8 }
  if ($env:ANDALUCIA_FIXTURE_BACKEND_CHANGES -eq '1' -and $script:BackendReadCount -gt 1) { return [pscustomobject]@{ Pid=334 } }
  [pscustomobject]@{ Pid=333 }
}
function Stop-AndaluciaFastUiOwnedFrontend {
  if ($env:ANDALUCIA_FIXTURE_STOP_MUST_NOT_RUN -eq '1') { throw 'ANDALUCIA_FIXTURE_STOP_WAS_CALLED' }
  if ($env:ANDALUCIA_FIXTURE_STOP_SENTINEL -eq '1') { throw 'ANDALUCIA_FIXTURE_NORMAL_ROLLBACK_REACHED' }
}
function Start-AndaluciaFastUiViteProcess {
  $identity = @{ version='andalucia-frontend-runtime-v1'; pid=222; startedAt='${startedAt}'; sourceRoot=${ps(rollbackApproved)}; sourceSha='${approvedSha}'; canonicalProjectRoot=${ps(rollbackCanonical)}; port=5173 }
  $identity | ConvertTo-Json -Compress | Set-Content -LiteralPath ${ps(rollbackIdentity)} -Encoding UTF8
  [pscustomobject]@{ Process=[pscustomobject]@{ Id=111; HasExited=$false } }
}
function Wait-AndaluciaFastUiFrontend {}
Export-ModuleMember -Function Resolve-AndaluciaFastUiDevelopmentSource,Assert-AndaluciaFastUiShutdownGuard,Get-AndaluciaFastUiBackendState,Stop-AndaluciaFastUiOwnedFrontend,Start-AndaluciaFastUiViteProcess,Wait-AndaluciaFastUiFrontend
`)
  await writeFile(join(rollbackCanonical, '.runtime', 'approved-runtime-source.json'), JSON.stringify({ version: 'andalucia-approved-runtime-source-v1', approvedSha, sourceRoot: rollbackApproved }))
  const writeRollbackState = async ({
    sourceRoot = rollbackApproved,
    mode,
    sessionSha = oldApprovedSha,
    sessionTree = oldBaselineTree,
    editableHeadSha = sessionSha,
    approvedSourceRoot = rollbackApproved,
    editableSourceRoot = rollbackEditable,
    backendPid = 777,
    port = 5173,
    activatedAt = new Date(Date.now() - 60_000).toISOString(),
    omitField,
    bom = false,
  } = {}) => {
    const session = { version: 'andalucia-fast-ui-development-v1', activatedAt, approvedSourceRoot, approvedSha: sessionSha, editableSourceRoot, editableHeadSha, baselineTreeSha: sessionTree, backendPid, frontendPid: 444, frontendLauncherPid: 555, port }
    if (omitField) delete session[omitField]
    const raw = JSON.stringify(session)
    const fileContent = bom ? `\uFEFF${raw}` : raw
    await writeFile(rollbackSession, fileContent)
    await writeFile(rollbackIdentity, JSON.stringify({ version: 'andalucia-frontend-runtime-v1', pid: 222, startedAt, sourceRoot, sourceSha: approvedSha, canonicalProjectRoot: rollbackCanonical, port: 5173, ...(mode ? { mode } : {}) }))
    return fileContent
  }
  const runRollback = ({ ownerPid = 222, processStartedAt = startedAt, parentPid = 111, activeRecordedPids = [], stopMustNotRun = false, stopSentinel = false, backendChanges = false, markerChanges = false } = {}) => {
    const activePidExpression = activeRecordedPids.length ? activeRecordedPids.join(',') : ''
    const command = `
function global:Get-NetTCPConnection { [pscustomobject]@{ LocalAddress='127.0.0.1'; LocalPort=5173; OwningProcess=${ownerPid}; State='Listen' } }
function global:Get-Process { [pscustomobject]@{ Id=222; StartTime=[DateTime]::Parse(${ps(processStartedAt)}); HasExited=$false } }
function global:Get-CimInstance {
  param([string]$ClassName,[string]$Filter)
  $requestedPid = if ($Filter -match 'ProcessId=(\\d+)') { [int]$Matches[1] } else { 0 }
  if ($requestedPid -eq 222) { return [pscustomobject]@{ ProcessId=222; ParentProcessId=${parentPid}; ExecutablePath='C:\\Program Files\\nodejs\\node.exe'; CommandLine='node vite ${rollbackApproved}' } }
  if ($requestedPid -eq 111) { return [pscustomobject]@{ ProcessId=111; ParentProcessId=1; ExecutablePath='C:\\Windows\\System32\\cmd.exe'; CommandLine='vite.cmd --root ${rollbackApproved}' } }
  if ($requestedPid -in @(${activePidExpression})) { return [pscustomobject]@{ ProcessId=$requestedPid; ParentProcessId=1; ExecutablePath='C:\\Program Files\\nodejs\\node.exe'; CommandLine='reused or old process' } }
  return $null
}
& ${ps(rollbackScript)} -ApprovedSourceRoot ${ps(rollbackApproved)} -CanonicalProjectRoot ${ps(rollbackCanonical)}
`
    return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', command], {
      encoding: 'utf8',
      env: { ...process.env, ANDALUCIA_FIXTURE_STOP_MUST_NOT_RUN: stopMustNotRun ? '1' : '0', ANDALUCIA_FIXTURE_STOP_SENTINEL: stopSentinel ? '1' : '0', ANDALUCIA_FIXTURE_BACKEND_CHANGES: backendChanges ? '1' : '0', ANDALUCIA_FIXTURE_MARKER_CHANGES: markerChanges ? '1' : '0', ANDALUCIA_FIXTURE_SESSION_PATH: rollbackSession },
    })
  }

  // Exact defect: protected frontend is active, the approved runtime advanced, and the recorded editable worktree moved again.
  const originalSession = await writeRollbackState({ bom: true })
  const auditPath = join(rollbackCanonical, '.runtime', 'fast-ui-session-history.jsonl')
  await writeFile(auditPath, '{"existing":true}\n')
  let rollback = runRollback({ stopMustNotRun: true })
  assert.equal(rollback.status, 0, rollback.stderr || rollback.stdout)
  assert.match(rollback.stdout, /ANDALUCIA_FAST_UI_STALE_SESSION_RECONCILED/)
  await assert.rejects(access(rollbackSession))
  const auditLines = (await readFile(auditPath, 'utf8')).trim().split(/\r?\n/)
  assert.equal(auditLines[0], '{"existing":true}')
  assert.equal(auditLines.length, 2)
  const audit = JSON.parse(auditLines[1])
  assert.equal(audit.event, 'retirement_authorized')
  assert.equal(audit.reason, 'approved_runtime_upgrade')
  assert.equal(audit.previousApprovedSha, oldApprovedSha)
  assert.equal(audit.currentApprovedSha, approvedSha)
  assert.equal(audit.protectedFrontendPid, 222)
  assert.equal(audit.backendPid, 333)
  assert.match(audit.markerSha256, /^[0-9a-f]{64}$/)
  const archives = await readdir(join(rollbackCanonical, '.runtime', 'fast-ui-session-history'))
  assert.equal(archives.length, 1)
  assert.equal(await readFile(join(rollbackCanonical, '.runtime', 'fast-ui-session-history', archives[0]), 'utf8'), originalSession)

  // Repeated reconciliation validates protected state and succeeds without a session record.
  rollback = runRollback({ stopMustNotRun: true })
  assert.equal(rollback.status, 0, rollback.stderr || rollback.stdout)
  assert.match(rollback.stdout, /ANDALUCIA_FAST_UI_SESSION_ALREADY_RECONCILED/)

  await writeRollbackState({ sessionSha: 'f'.repeat(40) })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_APPROVED_SHA_UNKNOWN/)
  await access(rollbackSession)

  await writeRollbackState({ sessionTree: baselineTree })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_BASELINE_TREE_MISMATCH/)
  await access(rollbackSession)

  await writeRollbackState({ sessionSha: divergentSha, sessionTree: divergentTree, editableHeadSha: divergentSha })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_APPROVED_SHA_NOT_ANCESTOR/)
  await access(rollbackSession)

  await writeRollbackState({ editableHeadSha: divergentSha })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_EDITABLE_TREE_MISMATCH/)
  await access(rollbackSession)

  await writeRollbackState({ port: 5174 })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID/)
  await access(rollbackSession)

  await writeRollbackState({ omitField: 'approvedSourceRoot' })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID/)
  await access(rollbackSession)

  await writeRollbackState({ activatedAt: 'not-a-date' })
  rollback = runRollback({ stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_BINDING_INVALID/)
  await access(rollbackSession)

  for (const [pid, error] of [[444, 'ANDALUCIA_FAST_UI_RECORDED_EDITABLE_PROCESS_STILL_ACTIVE'], [555, 'ANDALUCIA_FAST_UI_RECORDED_EDITABLE_PROCESS_STILL_ACTIVE'], [777, 'ANDALUCIA_FAST_UI_RECORDED_BACKEND_PROCESS_STILL_ACTIVE']]) {
    await writeRollbackState()
    rollback = runRollback({ activeRecordedPids: [pid], stopMustNotRun: true })
    assert.notEqual(rollback.status, 0)
    assert.match(`${rollback.stderr}\n${rollback.stdout}`, new RegExp(error))
    await access(rollbackSession)
  }

  await writeRollbackState()
  rollback = runRollback({ backendChanges: true, stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_BACKEND_PID_CHANGED/)
  await access(rollbackSession)

  await writeRollbackState()
  rollback = runRollback({ markerChanges: true, stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_SESSION_CHANGED_DURING_RECONCILIATION/)
  await access(rollbackSession)

  await writeRollbackState()
  rollback = runRollback({ ownerPid: 999, stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_PROTECTED_IDENTITY_MISMATCH/)
  await access(rollbackSession)

  await writeRollbackState()
  rollback = runRollback({ processStartedAt: new Date(Date.parse(startedAt) - 60_000).toISOString(), stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_PROTECTED_START_TIME_MISMATCH/)
  await access(rollbackSession)

  await writeRollbackState()
  rollback = runRollback({ parentPid: 444, stopMustNotRun: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FAST_UI_PROTECTED_PROCESS_RELATIONSHIP_MISMATCH/)
  await access(rollbackSession)

  // A valid active Fast UI identity must follow normal rollback and cannot be cleared as stale.
  await writeRollbackState({ sourceRoot: rollbackEditable, mode: 'fast_ui_development', sessionSha: approvedSha, sessionTree: baselineTree, editableHeadSha: approvedSha, backendPid: 333 })
  rollback = runRollback({ stopSentinel: true })
  assert.notEqual(rollback.status, 0)
  assert.match(`${rollback.stderr}\n${rollback.stdout}`, /ANDALUCIA_FIXTURE_NORMAL_ROLLBACK_REACHED/)
  await access(rollbackSession)

  // Normal Fast UI-to-protected rollback remains functional.
  await writeRollbackState({ sourceRoot: rollbackEditable, mode: 'fast_ui_development', sessionSha: approvedSha, sessionTree: baselineTree, editableHeadSha: approvedSha, backendPid: 333 })
  rollback = runRollback()
  assert.equal(rollback.status, 0, rollback.stderr || rollback.stdout)
  assert.match(rollback.stdout, /ANDALUCIA_PROTECTED_FRONTEND_RESTORED/)
  await assert.rejects(access(rollbackSession))

  console.log(JSON.stringify({ approvedTreeBinding: true, cssAllowed: true, reactComponentAllowed: true, backendRejected: true, authenticationRejected: true, environmentAndPackageRejected: true, isolatedRootRequired: true, immutableConfigRequired: true, mutationProxyBlocked: true, cspApplied: true, reactRefreshNonceApplied: true, unsafeScriptDirectivesAbsent: true, directTerminationAbsent: true, rollbackWrapperChildIdentity: true, crossVersionSessionReconciliation: true, movedEditableWorktreeIgnoredForHistoricalProof: true, ancestryVerified: true, historicalTreesVerified: true, malformedMarkersRejected: true, recordedFrontendLauncherAndBackendPidsRejected: true, reconciliationAuditDurableAndAppendOnly: true, markerArchivedBeforeRetirement: true, markerMutationRaceRejected: true, backendPidPreserved: true, staleSessionIdempotent: true, validSessionPreserved: true, unrelatedOwnerRejected: true, pidReuseRejected: true, parentRelationshipRejected: true }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
