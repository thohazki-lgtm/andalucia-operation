import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const fixtureRoot = resolve('.tmp-tests')
await mkdir(fixtureRoot, { recursive: true })
const root = await mkdtemp(join(fixtureRoot, 'andalucia-checkpoint-publisher-'))
const repository = join(root, 'repository')
const remote = join(root, 'remote.git')
const publisher = resolve('deployment/windows/Publish-AndaluciaSourceCheckpoint.ps1')
const publisherSource = await readFile(publisher, 'utf8')

const run = (file, args, cwd = repository, check = true) => {
  const result = spawnSync(file, args, { cwd, encoding: 'utf8' })
  if (check && result.status !== 0) throw new Error(`${file} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
  return result
}
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

try {
  assert.match(publisherSource, /'vite\.fast-ui\.config\.ts'/)
  assert.doesNotMatch(publisherSource, /['"]\*\.config\.ts['"]/)
  assert.match(publisherSource, /files fall outside the approved source allowlist/)

  await mkdir(repository, { recursive: true })
  run('git', ['init', '--bare', remote], root)
  run('git', ['init'], repository)
  git('config', 'user.email', 'checkpoint-fixture@andalucia.invalid')
  git('config', 'user.name', 'ANDALUCIA Checkpoint Fixture')
  git('branch', '-M', 'fixture-checkpoint')
  git('remote', 'add', 'origin', remote)
  await mkdir(join(repository, 'server'), { recursive: true })
  await writeFile(join(repository, 'package.json'), JSON.stringify({ private: true, scripts: { build: 'node -e "process.exit(0)"' } }))
  await writeFile(join(repository, 'vite.fast-ui.config.ts'), 'export default { baseline: true }\n')
  await writeFile(join(repository, 'server', 'fast-ui-development-security.test.mjs'), 'export const baseline = true\n')
  git('add', '.')
  git('commit', '-m', 'fixture baseline')
  git('push', '-u', 'origin', 'fixture-checkpoint')

  await writeFile(join(repository, 'vite.fast-ui.config.ts'), 'export default { reactRefreshNonce: true }\n')
  await writeFile(join(repository, 'server', 'fast-ui-development-security.test.mjs'), 'export const reactRefreshNonce = true\n')
  await writeFile(join(repository, 'security.config.ts'), 'export default { mustNotPublish: true }\n')
  await writeFile(join(repository, 'vite.backend.config.ts'), 'export default { mustNotPublish: true }\n')

  const exact = run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', publisher, '-Message', 'fixture exact Fast UI checkpoint', '-Validation', 'BuildOnly'])
  assert.match(exact.stdout, /Checkpoint verified:/)
  const committed = git('show', '--pretty=', '--name-only', 'HEAD').split(/\r?\n/).filter(Boolean).sort()
  assert.deepEqual(committed, ['server/fast-ui-development-security.test.mjs', 'vite.fast-ui.config.ts'])
  const status = git('status', '--short')
  assert.match(status, /\?\? security\.config\.ts/)
  assert.match(status, /\?\? vite\.backend\.config\.ts/)

  git('add', 'security.config.ts', 'vite.backend.config.ts')
  const rejected = run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', publisher, '-Message', 'must not publish'], repository, false)
  assert.notEqual(rejected.status, 0)
  assert.match(`${rejected.stdout}\n${rejected.stderr}`, /files fall outside the approved source allowlist/)
  assert.match(`${rejected.stdout}\n${rejected.stderr}`, /security\.config\.ts/)
  assert.match(`${rejected.stdout}\n${rejected.stderr}`, /vite\.backend\.config\.ts/)

  console.log(JSON.stringify({
    exactFastUiConfigAllowed: true,
    wildcardConfigAllowanceAbsent: true,
    intendedSecurityTestIncluded: true,
    exactTwoFileCheckpoint: true,
    unrelatedConfigurationRejected: true,
    preStagedAllowlistBypassRejected: true,
  }, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
