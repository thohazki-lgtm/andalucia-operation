import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const fixture = await mkdtemp(join(tmpdir(), 'andalucia-fast-ui-process-'))
const editable = join(fixture, 'editable')
const canonical = join(fixture, 'canonical')
const configPath = resolve('vite.fast-ui.config.ts')
const approvedRoot = resolve('.')
const viteCli = resolve('node_modules/vite/bin/vite.js')
const children = []
const reservePort = () => new Promise((resolvePort, reject) => {
  const reservation = createServer()
  reservation.once('error', reject)
  reservation.listen(0, '127.0.0.1', () => {
    const address = reservation.address()
    if (!address || typeof address === 'string') return reject(new Error('FAST_UI_FIXTURE_PORT_RESERVATION_FAILED'))
    reservation.close(() => resolvePort(address.port))
  })
})
const waitFor = async (url, timeout = 20_000) => {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try { const response = await fetch(url); if (response.ok) return response } catch (error) { last = error }
    await new Promise(resolveWait => setTimeout(resolveWait, 150))
  }
  throw last || new Error(`Timed out waiting for ${url}`)
}
const waitExit = (child, timeout = 10_000) => new Promise((resolveExit, reject) => {
  if (child.exitCode !== null) return resolveExit(child.exitCode)
  const timer = setTimeout(() => reject(new Error('FAST_UI_FIXTURE_EXIT_TIMEOUT')), timeout)
  child.once('exit', code => { clearTimeout(timer); resolveExit(code) })
})

try {
  const backendPort = await reservePort()
  const frontendPort = await reservePort()
  await mkdir(join(editable, 'src'), { recursive: true })
  await mkdir(join(canonical, '.runtime'), { recursive: true })
  await writeFile(join(editable, 'index.html'), '<div id="root"></div><script type="module" src="/src/main.tsx"></script>')
  await writeFile(join(editable, 'src', 'main.tsx'), "import './style.css'; document.querySelector('#root').textContent = 'Fast UI fixture'\n")
  await writeFile(join(editable, 'src', 'style.css'), 'body { color: rgb(1, 2, 3); }\n')

  const backendScript = `const http=require('http');let mutations=0;http.createServer((req,res)=>{if(req.method!=='GET')mutations++;res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/api/count'?{mutations}:{ok:true,pid:process.pid}))}).listen(${backendPort},'127.0.0.1')`
  const backend = spawn(process.execPath, ['-e', backendScript], { stdio: 'ignore', windowsHide: true })
  children.push(backend)
  await waitFor(`http://127.0.0.1:${backendPort}/health`)
  const backendPid = backend.pid

  const env = {
    ...process.env,
    ANDALUCIA_FAST_UI_MODE: '1',
    ANDALUCIA_FAST_UI_EDITABLE_ROOT: editable,
    ANDALUCIA_FAST_UI_APPROVED_ROOT: approvedRoot,
    ANDALUCIA_FAST_UI_BASELINE_TREE: 'b'.repeat(40),
    ANDALUCIA_FAST_UI_BACKEND_PID: String(backendPid),
    ANDALUCIA_CANONICAL_PROJECT_ROOT: canonical,
    ANDALUCIA_ACTIVE_SOURCE_SHA: 'a'.repeat(40),
    API_PORT: String(backendPort),
    CI: 'true',
  }
  const vite = spawn(process.execPath, [viteCli, '--config', configPath, '--host', '127.0.0.1', '--port', String(frontendPort), '--strictPort', editable], { cwd: editable, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  children.push(vite)
  let viteOutput = ''
  vite.stdout.on('data', value => { viteOutput += value })
  vite.stderr.on('data', value => { viteOutput += value })
  try { await waitFor(`http://127.0.0.1:${frontendPort}/`) } catch (error) { throw new Error(`${error}\n${viteOutput}`) }

  const firstCss = await (await fetch(`http://127.0.0.1:${frontendPort}/src/style.css?v=1`)).text()
  assert.match(firstCss, /rgb\(1, 2, 3\)/)
  await writeFile(join(editable, 'src', 'style.css'), 'body { color: rgb(4, 5, 6); }\n')
  let updated = false
  for (let attempt = 0; attempt < 30; attempt++) {
    const css = await (await fetch(`http://127.0.0.1:${frontendPort}/src/style.css?v=${Date.now()}`)).text()
    if (/rgb\(4, 5, 6\)/.test(css)) { updated = true; break }
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  assert.equal(updated, true, 'Vite did not serve the harmless CSS update')
  assert.equal(backend.pid, backendPid)
  assert.equal(backend.exitCode, null)

  const blocked = await fetch(`http://127.0.0.1:${frontendPort}/api/mutate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(blocked.status, 405)
  assert.equal((await blocked.json()).error, 'FAST_UI_MUTATION_BLOCKED')
  const count = await (await fetch(`http://127.0.0.1:${backendPort}/api/count`)).json()
  assert.equal(count.mutations, 0)

  const identity = JSON.parse(await readFile(join(canonical, '.runtime', 'frontend-runtime-identity.json'), 'utf8'))
  assert.equal(identity.mode, 'fast_ui_development')
  assert.equal(identity.sourceRoot, editable)
  assert.equal(identity.backendPid, backendPid)
  await writeFile(join(canonical, '.runtime', 'frontend-shutdown.request'), new Date().toISOString())
  assert.equal(await waitExit(vite), 0)
  assert.equal(backend.exitCode, null)
  assert.equal((await (await fetch(`http://127.0.0.1:${backendPort}/health`)).json()).pid, backendPid)
  console.log(JSON.stringify({ disposablePortsOnly: true, cssHotReloadServed: true, backendPidUnchanged: true, backendHeartbeatPreserved: true, mutationBlockedBeforeBackend: true, frontendIdentityBound: true, gracefulFrontendExit: true }, null, 2))
} finally {
  for (const child of children.reverse()) if (child.exitCode === null) child.kill()
  await rm(fixture, { recursive: true, force: true })
}
