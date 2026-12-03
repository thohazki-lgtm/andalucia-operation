import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'andalucia-fast-ui-security-'))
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
  assert.match(configSource, /ANDALUCIA_FAST_UI_CONFIG_NOT_APPROVED/)
  assert.match(configSource, /FAST_UI_MUTATION_BLOCKED/)
  assert.match(configSource, /Content-Security-Policy/)
  assert.match(configSource, /fast_ui_development/)
  assert.match(configSource, /await context\.server\.close\(\)/)
  console.log(JSON.stringify({ approvedTreeBinding: true, cssAllowed: true, reactComponentAllowed: true, backendRejected: true, authenticationRejected: true, environmentAndPackageRejected: true, isolatedRootRequired: true, immutableConfigRequired: true, mutationProxyBlocked: true, cspApplied: true, directTerminationAbsent: true }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
