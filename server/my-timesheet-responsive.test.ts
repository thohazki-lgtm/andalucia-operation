import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { AuthService } from './auth-service.js'
import { ANDALUCIA_SCOPE_ID } from './outlet-membership-repository.js'
import { createDisposableStoreThrough } from './test-store-fixture.js'
import { TimesheetService } from './timesheet-service.js'

const fixture = await createDisposableStoreThrough('my-timesheet-responsive', '027')
const profile = join(fixture.root, 'edge-profile')
const output = resolve('artifacts', 'employee-timesheet-mobile-first')
const processes: ChildProcess[] = []
let socket: WebSocket | null = null
const token = `isolated-${randomUUID()}`
const testMonth = new Date().toISOString().slice(0, 7)
const testDate = (day: number) => `${testMonth}-${String(day).padStart(2, '0')}`
const [testYear, testMonthNumber] = testMonth.split('-').map(Number)
const expectedDayCount = new Date(testYear, testMonthNumber, 0).getDate()
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
const waitFor = async (url: string) => { let detail = ''; for (let attempt = 0; attempt < 120; attempt++) { try { const response = await fetch(url); if (response.ok) return; detail = `${response.status} ${await response.text()}` } catch (error) { detail = error instanceof Error ? error.message : String(error) } await sleep(200) } throw new Error(`Timed out waiting for ${url}: ${detail}`) }

class Cdp {
  private id = 0
  private pending = new Map<number, { resolve: (value: any) => void; reject: (reason: unknown) => void }>()
  readonly errors: string[] = []
  constructor(private ws: WebSocket) { ws.onmessage = event => { const message = JSON.parse(String(event.data)); if (message.id) { const pending = this.pending.get(message.id); if (!pending) return; this.pending.delete(message.id); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result) } else if (message.method === 'Runtime.exceptionThrown') this.errors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'Runtime exception') } }
  send(method: string, params: Record<string, unknown> = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise<any>((resolveCall, rejectCall) => this.pending.set(id, { resolve: resolveCall, reject: rejectCall })) }
  evaluate<T>(expression: string) { return this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }).then(result => { if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'Browser evaluation failed'); return result.result.value as T }) }
}

const setViewport = (cdp: Cdp, width: number) => cdp.send('Emulation.setDeviceMetricsOverride', { width, height: width <= 768 ? 900 : 1000, deviceScaleFactor: 1, mobile: width <= 768 })
const screenshot = async (cdp: Cdp, name: string) => { const capture = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); const target = join(output, name); await mkdir(dirname(target), { recursive: true }); await writeFile(target, Buffer.from(capture.data, 'base64')) }
const waitForSelector = async (cdp: Cdp, selector: string) => { for (let attempt = 0; attempt < 100; attempt++) { if (await cdp.evaluate<boolean>(`!!document.querySelector(${JSON.stringify(selector)})`)) return; await sleep(100) } throw new Error(`Timed out waiting for ${selector}`) }

try {
  const staffId = randomUUID()
  await fixture.db.query("insert into staff(id,staff_number,full_name,position_key,employment_status_key,join_date) values($1,'TS-MOBILE-01','Mobile Timesheet Employee','Waiter','active','2025-01-01')", [staffId])
  const working = randomUUID(); const off = randomUUID(); const annual = randomUUID()
  await fixture.db.query("insert into configuration_options(id,group_key,value,label,color,metadata,active,sort_order) values($1,'duty_codes','MOB_ON','Evening Service','#1b6288',$2,true,1),($3,'duty_codes','MOB_OFF','Day Off','#a7b0ba',$4,true,2),($5,'duty_codes','MOB_AL','Annual Leave','#b38b3a',$6,true,3)", [working, JSON.stringify({ displayCode: 'ON', dutyClassification: 'working', countsAsWorking: true }), off, JSON.stringify({ displayCode: 'OFF', dutyClassification: 'off', countsAsWorking: false }), annual, JSON.stringify({ displayCode: 'AL', dutyClassification: 'annualLeave', countsAsWorking: false })])
  for (const [date, code] of [[testDate(1),'MOB_ON'],[testDate(2),'MOB_ON'],[testDate(3),'MOB_OFF'],[testDate(4),'MOB_AL'],[testDate(5),'MOB_OFF']] as const) await fixture.db.query('insert into duty_roster_entries(id,staff_id,duty_date,duty_code_value) values($1,$2,$3,$4)', [randomUUID(), staffId, date, code])
  const auth = new AuthService(fixture.db)
  const created = await auth.createEmployeeAccount({ staffId, identifier: 'mobile.timesheet.employee', outletScopeId: ANDALUCIA_SCOPE_ID }, { userId: fixture.ownerId, displayName: 'Isolated Owner' })
  const employeeUserId = created.account.userId!
  await fixture.db.query('update user_accounts set must_change_password=false where id=$1', [employeeUserId])
  await fixture.db.query('insert into auth_sessions(id,token_hash,user_id,expires_at) values($1,$2,$3,now()+interval \'1 hour\')', [randomUUID(), createHash('sha256').update(token).digest('hex'), employeeUserId])
  const service = new TimesheetService(fixture.db, () => new Date())
  const approved = await service.confirmDay(staffId, testDate(1), { firstShift: { timeIn: '18:00', timeOut: '02:00' }, secondShift: { timeIn: null, timeOut: null }, overtime: { duration: '01:30', expectedRevision: 0 } }, employeeUserId)
  await service.reviewOvertime(staffId, testDate(1), 'approved', '', approved.overtime.revision, fixture.ownerId)
  await service.saveDraft(staffId, testDate(2), { firstShift: { timeIn: '17:00', timeOut: '21:00' }, secondShift: { timeIn: '22:00', timeOut: '01:00' }, overtime: { duration: '00:45', expectedRevision: 0 } }, employeeUserId)
  await service.confirmDay(staffId, testDate(3), { firstShift: { timeIn: null, timeOut: null }, secondShift: { timeIn: null, timeOut: null }, overtime: { duration: '00:00', expectedRevision: 0 } }, employeeUserId)
  await service.confirmDay(staffId, testDate(4), { firstShift: { timeIn: null, timeOut: null }, secondShift: { timeIn: null, timeOut: null }, overtime: { duration: '00:00', expectedRevision: 0 } }, employeeUserId)
  await service.confirmDay(staffId, testDate(5), { firstShift: { timeIn: '07:00', timeOut: '12:00' }, secondShift: { timeIn: '17:30', timeOut: '23:00' }, overtime: { duration: '00:00', expectedRevision: 0 } }, employeeUserId)
  await fixture.db.close()

  const node = process.execPath
  processes.push(spawn(node, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], { cwd: resolve('.'), env: { ...process.env, NODE_ENV: 'test', ANDALUCIA_DATA_DIR: fixture.store, ANDALUCIA_STORE_ROLE: 'development', ANDALUCIA_TEST_DEVELOPMENT_DATA_DIR: fixture.store, ANDALUCIA_REQUIRED_SCHEMA_VERSION: '027', API_PORT: '3028', APP_ORIGIN: 'http://127.0.0.1:5198' }, stdio: 'inherit' }))
  processes.push(spawn(node, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5198', '--strictPort'], { cwd: resolve('.'), env: { ...process.env, API_PORT: '3028' }, stdio: 'ignore' }))
  await Promise.all([waitFor('http://127.0.0.1:3028/api/health'), waitFor('http://127.0.0.1:5198/')])

  const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--edge-skip-compat-layer-relaunch', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' }); processes.push(edge)
  let debugPort = 0; const activePort = join(profile, 'DevToolsActivePort')
  for (let attempt = 0; attempt < 200; attempt++) { try { const [line] = (await readFile(activePort, 'utf8')).trim().split(/\r?\n/); debugPort = Number(line); if (debugPort > 0 && (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok) break } catch {} await sleep(100) }
  assert.ok(debugPort)
  const pages = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json() as any[]; const page = pages.find(item => item.type === 'page'); assert.ok(page)
  socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise<void>((done, fail) => { socket!.onopen = () => done(); socket!.onerror = () => fail(new Error('CDP connection failed')) })
  const cdp = new Cdp(socket); await cdp.send('Runtime.enable'); await cdp.send('Page.enable')
  assert.equal((await cdp.send('Network.setCookie', { name: 'andalucia_session', value: token, url: 'http://127.0.0.1:5198/', path: '/', httpOnly: true, sameSite: 'Strict' })).success, true)
  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:5198/' })
  await waitForSelector(cdp, 'nav[aria-label="Application modules"] button[aria-label="My Timesheet"]')
  await cdp.evaluate(`document.querySelector('nav[aria-label="Application modules"] button[aria-label="My Timesheet"]')?.click()`)
  await waitForSelector(cdp, '.timesheet-day-toggle')
  await cdp.evaluate(`(()=>{const input=document.querySelector('.timesheet-hero input[type=month]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,${JSON.stringify(testMonth)});input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:${JSON.stringify(testMonth)}}));input.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  for(let attempt=0;attempt<80&&!await cdp.evaluate<boolean>(`document.querySelectorAll('.timesheet-day').length===${expectedDayCount}`);attempt++) await sleep(50)
  const initial = await cdp.evaluate<any>(`(()=>({cards:document.querySelectorAll('.timesheet-day').length,readOnly:document.querySelectorAll('.timesheet-day-readonly').length,readOnlyControls:document.querySelectorAll('.timesheet-day-readonly button,.timesheet-day-readonly input,.timesheet-day-readonly .timesheet-day-shifts,.timesheet-day-readonly .timesheet-day-ot').length,expanded:document.querySelectorAll('.timesheet-day-details').length,duplicatePageTitles:Array.from(document.querySelectorAll('h1,h2')).filter(node=>node.textContent?.trim()==='My Timesheet').length,employeeHeader:document.querySelector('.timesheet-hero h2')?.textContent?.trim(),confirmedCollapsed:Array.from(document.querySelectorAll('.timesheet-day.confirmed .timesheet-day-toggle')).every(node=>node.getAttribute('aria-expanded')==='false'),conflictExpandable:!!document.querySelector('.timesheet-day.roster-conflict .timesheet-day-toggle'),text:document.querySelector('.timesheet-days')?.textContent||''}))()`)
  assert.equal(initial.cards, expectedDayCount); assert.equal(initial.readOnly, 2); assert.equal(initial.readOnlyControls, 0); assert.equal(initial.expanded, 0); assert.equal(initial.duplicatePageTitles, 1); assert.equal(initial.employeeHeader, 'Mobile Timesheet Employee'); assert.equal(initial.confirmedCollapsed, true); assert.equal(initial.conflictExpandable, true); assert.match(initial.text, /18:00–02:00/); assert.match(initial.text, /01:30/); assert.match(initial.text, /approved/i); assert.match(initial.text, /OFF/); assert.match(initial.text, /AL/); assert.match(initial.text, /Recorded work · review/); assert.match(initial.text, /10h 30m/)
  await setViewport(cdp, 390)
  await cdp.evaluate(`document.querySelectorAll('.timesheet-day-toggle')[1]?.click()`); await sleep(60)
  assert.deepEqual(await cdp.evaluate<any>(`(()=>{const input=document.querySelector('.timesheet-day-details .timesheet-overtime-entry input');return{disabled:input?.disabled,value:input?.value}})()`), { disabled: false, value: '00:45' })
  await cdp.evaluate(`(()=>{const input=document.querySelector('.timesheet-day-details .timesheet-overtime-entry input');input.focus();input.select()})()`)
  await cdp.send('Input.insertText', { text: '0201' })
  await cdp.evaluate(`document.activeElement?.blur()`); await sleep(40)
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Save Draft')?.click()`)
  for(let attempt=0;attempt<80&&!await cdp.evaluate<boolean>(`document.querySelector('.timesheet-day-details .timesheet-time-error')?.textContent?.includes('Manual OT cannot exceed 02:00 per day.')||false`);attempt++) await sleep(50)
  assert.deepEqual(await cdp.evaluate<any>(`(()=>{const input=document.querySelector('.timesheet-day-details .timesheet-overtime-entry input');return{value:input?.value,invalid:input?.getAttribute('aria-invalid'),error:document.querySelector('.timesheet-day-details .timesheet-time-error')?.textContent?.trim()}})()`), { value:'02:01', invalid:'true', error:'Manual OT cannot exceed 02:00 per day.' })
  await cdp.evaluate(`(()=>{const input=document.querySelector('.timesheet-day-details .timesheet-overtime-entry input');input.focus();const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'0130');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'0130'}));input.blur()})()`); await sleep(40)
  assert.equal(await cdp.evaluate<string>(`document.querySelector('.timesheet-day-details .timesheet-overtime-entry input')?.value||''`), '01:30')
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Save Draft')?.click()`)
  for(let attempt=0;attempt<80&&!await cdp.evaluate<boolean>(`document.querySelector('.timesheet-message')?.textContent?.includes('Draft saved')||false`);attempt++) await sleep(50)
  const savedOvertimeDay = await cdp.evaluate<any>(`fetch('/api/my-timesheet?month=${testMonth}').then(response=>response.json()).then(view=>view.days.find(day=>day.date==='${testDate(2)}'))`)
  assert.equal(savedOvertimeDay.overtime.duration, '01:30'); assert.equal(savedOvertimeDay.overtime.status, 'pending'); assert.equal(savedOvertimeDay.totalMinutes, 420)
  await cdp.evaluate(`(()=>{const input=document.querySelector('.timesheet-day-details .timesheet-overtime-entry input');input.focus();const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContentBackward',data:null}));input.blur()})()`); await sleep(40)
  assert.equal(await cdp.evaluate<string>(`document.querySelector('.timesheet-day-details .timesheet-overtime-entry input')?.value??''`), '')
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Save Draft')?.click()`); await sleep(100)
  const clearedOvertimeDay = await cdp.evaluate<any>(`fetch('/api/my-timesheet?month=${testMonth}').then(response=>response.json()).then(view=>view.days.find(day=>day.date==='${testDate(2)}'))`)
  assert.equal(clearedOvertimeDay.overtime.duration, '00:00'); assert.equal(clearedOvertimeDay.overtime.status, null)
  await cdp.evaluate(`(()=>{const input=document.querySelector('.timesheet-day-details .timesheet-overtime-entry input');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'0115');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'0115'}));input.blur()})()`); await sleep(40)
  assert.equal(await cdp.evaluate<string>(`document.querySelector('.timesheet-day-details .timesheet-overtime-entry input')?.value||''`), '01:15')
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Confirm Day')?.click()`); await sleep(100)
  const confirmedOvertimeDay = await cdp.evaluate<any>(`fetch('/api/my-timesheet?month=${testMonth}').then(response=>response.json()).then(view=>view.days.find(day=>day.date==='${testDate(2)}'))`)
  assert.equal(confirmedOvertimeDay.overtime.duration, '01:15'); assert.equal(confirmedOvertimeDay.overtime.status, 'pending'); assert.equal(confirmedOvertimeDay.state, 'confirmed'); assert.equal(confirmedOvertimeDay.totalMinutes, 420)
  await cdp.send('Page.reload'); await sleep(500); await waitForSelector(cdp, 'nav[aria-label="Application modules"] button[aria-label="My Timesheet"]'); await cdp.evaluate(`document.querySelector('nav[aria-label="Application modules"] button[aria-label="My Timesheet"]')?.click()`); await waitForSelector(cdp, '.timesheet-day-toggle'); await cdp.evaluate(`document.querySelectorAll('.timesheet-day-toggle')[1]?.click()`); await sleep(80)
  assert.deepEqual(await cdp.evaluate<any>(`(()=>({value:document.querySelector('.timesheet-day-details .timesheet-overtime-entry input')?.value,status:document.querySelector('.timesheet-day-details .timesheet-overtime-status')?.textContent?.trim().toLowerCase()}))()`), { value:'01:15', status:'pending' })
  await cdp.evaluate(`document.querySelector('.timesheet-day-toggle[aria-expanded="true"]')?.click()`)
  const results: Record<string, unknown>[] = []
  for (const width of [1440,1024,768,430,390,360]) {
    await setViewport(cdp, width); await sleep(100)
    const measured = await cdp.evaluate<any>(`(()=>{const root=document.documentElement;const cards=Array.from(document.querySelectorAll('.timesheet-day-toggle'));const readOnly=Array.from(document.querySelectorAll('.timesheet-day-readonly'));const heights=cards.map(node=>node.getBoundingClientRect().height);const list=document.querySelector('.timesheet-days');const hero=document.querySelector('.timesheet-hero');const identity=document.querySelector('.timesheet-hero>div');const monthLabel=document.querySelector('.timesheet-hero>label');const summary=document.querySelector('.timesheet-summary');const month=document.querySelector('.timesheet-hero input[type=month]');const heroRect=hero?.getBoundingClientRect();const identityRect=identity?.getBoundingClientRect();const monthLabelRect=monthLabel?.getBoundingClientRect();const summaryRect=summary?.getBoundingClientRect();const monthRect=month?.getBoundingClientRect();const visible=Array.from(document.querySelectorAll('.my-timesheet button,.my-timesheet input')).filter(node=>{const r=node.getBoundingClientRect();return getComputedStyle(node).display!=='none'&&r.width>0&&r.height>0});return{width:innerWidth,pageOverflow:root.scrollWidth>root.clientWidth+1,cardOverflow:[...cards,...readOnly].some(node=>node.scrollWidth>node.clientWidth+1),heroMarginBottom:hero?getComputedStyle(hero).marginBottom:null,heroSummaryGap:heroRect&&summaryRect?summaryRect.top-heroRect.bottom:null,monthSize:monthRect?{width:monthRect.width,height:monthRect.height}:null,monthBesideIdentity:identityRect&&monthLabelRect?monthLabelRect.top<identityRect.bottom&&monthLabelRect.bottom>identityRect.top:null,monthBelowIdentity:identityRect&&monthLabelRect?monthLabelRect.top>=identityRect.bottom:null,readOnlyHeights:readOnly.map(node=>node.getBoundingClientRect().height),minimumToggle:Math.min(...heights),maximumToggle:Math.max(...heights),firstHeights:heights.slice(0,8),listStyle:list?{height:list.getBoundingClientRect().height,alignContent:getComputedStyle(list).alignContent,gridAutoRows:getComputedStyle(list).gridAutoRows}:null,undersized:innerWidth<=700?visible.map(node=>{const r=node.getBoundingClientRect();return{label:node.getAttribute('aria-label')||node.textContent?.trim(),width:r.width,height:r.height}}).filter(item=>item.width<44||item.height<44):[]}})()`)
    assert.equal(measured.pageOverflow, false, `${width}px page overflow`); assert.equal(measured.cardOverflow, false, `${width}px card overflow`); assert.equal(measured.heroMarginBottom, '0px'); assert.ok(measured.heroSummaryGap >= 12 && measured.heroSummaryGap <= 16, `${width}px hero/summary gap ${measured.heroSummaryGap}`); if(width<=700){assert.ok(measured.monthSize.width>=150&&measured.monthSize.width<=190,`${width}px month selector width ${measured.monthSize.width}`);assert.ok(measured.monthSize.height>=44&&measured.monthSize.height<=48,`${width}px month selector height ${measured.monthSize.height}`);assert.equal(width>=420?measured.monthBesideIdentity:measured.monthBelowIdentity,true,`${width}px month placement`)} assert.ok(measured.readOnlyHeights.every((height:number)=>height <= (width > 768 ? 70 : 100)), `${width}px non-working summaries are not compact`); assert.ok(measured.minimumToggle >= 44); assert.ok(measured.maximumToggle <= (width > 768 ? 82 : 144), `${width}px inconsistent collapsed card height ${measured.maximumToggle}`); assert.deepEqual(measured.undersized, [], `${width}px undersized controls`)
    results.push(measured); if (width === 1440 || width === 390) await screenshot(cdp, `collapsed-${width}.png`)
  }
  await setViewport(cdp, 390)
  assert.equal(await cdp.evaluate<boolean>(`(()=>{const button=document.querySelector('.timesheet-day-toggle');if(!button)return false;button.focus();return document.activeElement===button})()`), true)
  assert.equal(await cdp.evaluate<string>(`document.querySelector('.timesheet-day-toggle')?.tagName||''`), 'BUTTON')
  await cdp.evaluate(`document.querySelector('.timesheet-day-toggle')?.click()`); await sleep(80)
  assert.equal(await cdp.evaluate<boolean>(`document.querySelector('.timesheet-day-toggle')?.getAttribute('aria-expanded')==='true'&&!!document.querySelector('.timesheet-day-details')`), true)
  assert.deepEqual(await cdp.evaluate<any>(`(()=>{const input=document.querySelector('[aria-label="First shift time in, 24-hour HH:mm"]');return{value:input?.value,type:input?.type,inputMode:input?.inputMode,pattern:input?.pattern,hasAmPm:/AM|PM/i.test(input?.value||''),floatingPicker:!!document.querySelector('.timesheet-time-popover'),pickerActions:Array.from(document.querySelectorAll('button')).filter(node=>['Clear','Cancel','Set Time'].includes(node.textContent?.trim()||'')).length,ot:document.querySelector('.timesheet-overtime-entry input')?.value,actions:Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).map(node=>node.textContent?.trim())}})()`), { value: '18:00', type: 'text', inputMode: 'numeric', pattern: '[0-9:]*', hasAmPm: false, floatingPicker: false, pickerActions: 0, ot: '01:30', actions: ['Save Draft','Confirm Day'] })
  const beforeInvalid = await cdp.evaluate<any>(`(()=>({timeOut:document.querySelector('[aria-label="First shift time out, 24-hour HH:mm"]')?.value,secondIn:document.querySelector('[aria-label="Second shift time in, 24-hour HH:mm"]')?.value,secondOut:document.querySelector('[aria-label="Second shift time out, 24-hour HH:mm"]')?.value,ot:document.querySelector('.timesheet-overtime-entry input')?.value}))()`)
  await cdp.evaluate(`(()=>{const input=document.querySelector('[aria-label="First shift time in, 24-hour HH:mm"]');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'2999');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'2999'}))})()`); await sleep(50)
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Save Draft')?.click()`); await sleep(50)
  assert.deepEqual(await cdp.evaluate<any>(`(()=>{const input=document.querySelector('[aria-label="First shift time in, 24-hour HH:mm"]');return{value:input?.value,invalid:input?.getAttribute('aria-invalid'),error:document.querySelector('.timesheet-time-error')?.textContent?.trim(),others:{timeOut:document.querySelector('[aria-label="First shift time out, 24-hour HH:mm"]')?.value,secondIn:document.querySelector('[aria-label="Second shift time in, 24-hour HH:mm"]')?.value,secondOut:document.querySelector('[aria-label="Second shift time out, 24-hour HH:mm"]')?.value,ot:document.querySelector('.timesheet-overtime-entry input')?.value}}})()`), { value: '29:99', invalid: 'true', error: 'Enter a valid 24-hour time (HH:mm).', others: beforeInvalid })
  await cdp.evaluate(`(()=>{const input=document.querySelector('[aria-label="First shift time in, 24-hour HH:mm"]');input.focus();const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,'1900');input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'1900'}));input.blur()})()`); await sleep(50)
  assert.deepEqual(await cdp.evaluate<any>(`(()=>{const input=document.querySelector('[aria-label="First shift time in, 24-hour HH:mm"]');return{value:input?.value,invalid:input?.getAttribute('aria-invalid'),error:!!document.querySelector('.timesheet-time-error'),floatingPicker:!!document.querySelector('.timesheet-time-popover')}})()`), { value: '19:00', invalid: 'false', error: false, floatingPicker: false })
  await screenshot(cdp, 'inline-time-entry-390.png')
  const expandedResults: Record<string, unknown>[] = []
  for (const width of [1440,1024,430,390,360]) {
    await setViewport(cdp, width); await sleep(60)
    const measured = await cdp.evaluate<any>(`(()=>{const root=document.documentElement;const fields=Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-time-input'));const rects=fields.map(node=>node.getBoundingClientRect());return{width:innerWidth,pageOverflow:root.scrollWidth>root.clientWidth+1,detailsOverflow:document.querySelector('.timesheet-day-details')?.scrollWidth>document.querySelector('.timesheet-day-details')?.clientWidth+1,fieldCount:fields.length,minFieldHeight:Math.min(...rects.map(rect=>rect.height)),clipped:rects.some(rect=>rect.left<0||rect.right>innerWidth),floatingPicker:!!document.querySelector('.timesheet-time-popover')}})()`)
    assert.equal(measured.pageOverflow, false, `${width}px expanded page overflow`); assert.equal(measured.detailsOverflow, false, `${width}px expanded details overflow`); assert.equal(measured.fieldCount, 4); assert.ok(measured.minFieldHeight >= (width <= 768 ? 44 : 40)); assert.equal(measured.clipped, false); assert.equal(measured.floatingPicker, false)
    expandedResults.push(measured); if (width === 430 || width === 360) await screenshot(cdp, `inline-time-entry-${width}.png`)
  }
  await setViewport(cdp, 390)
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Save Draft')?.click()`)
  for(let attempt=0;attempt<80&&!await cdp.evaluate<boolean>(`document.querySelector('.timesheet-message')?.textContent?.includes('Draft saved')||false`);attempt++) await sleep(50)
  assert.equal(await cdp.evaluate<boolean>(`document.querySelector('.timesheet-message')?.textContent?.includes('Draft saved')||false`), true)
  await cdp.evaluate(`Array.from(document.querySelectorAll('.timesheet-day-details .timesheet-actions button')).find(node=>node.textContent?.trim()==='Confirm Day')?.click()`)
  for(let attempt=0;attempt<80&&!await cdp.evaluate<boolean>(`document.querySelector('.timesheet-message')?.textContent?.includes('Day confirmed')||false`);attempt++) await sleep(50)
  const savedDay = await cdp.evaluate<any>(`fetch('/api/my-timesheet?month=${testMonth}').then(response=>response.json()).then(view=>view.days.find(day=>day.date==='${testDate(1)}'))`)
  assert.equal(savedDay.firstShift.timeIn, '19:00'); assert.equal(savedDay.firstShift.timeOut, '02:00'); assert.equal(savedDay.totalMinutes, 420); assert.equal(savedDay.state, 'confirmed')
  await screenshot(cdp, 'expanded-390.png'); await setViewport(cdp, 1440); await screenshot(cdp, 'expanded-1440.png')
  await setViewport(cdp, 390)
  await cdp.evaluate(`(()=>{document.querySelector('.timesheet-day-toggle[aria-expanded="true"]')?.click();const conflict=document.querySelector('.timesheet-day.roster-conflict');conflict?.scrollIntoView({block:'center'});conflict?.querySelector('.timesheet-day-toggle')?.click()})()`); await sleep(80)
  assert.equal(await cdp.evaluate<boolean>(`!!document.querySelector('.timesheet-day.roster-conflict .timesheet-roster-warning')`), true)
  await screenshot(cdp, 'roster-conflict-390.png')
  assert.deepEqual(cdp.errors, [])
  console.log(JSON.stringify({ status: 'PASS', isolatedSchema027: true, widths: [1440,1024,768,430,390,360], confirmedCollapsedByDefault: true, zeroWorkNonWorkingDaysReadOnly: true, nonWorkingEntryControlsHidden: true, conflictStillExpandable: true, nativeButtonFocusAndDisclosure: true, inlineTwentyFourHourEntry: { inputMode: 'numeric', autoFormatted: '19:00', amPmShown: false, fieldError: true, floatingPicker: false }, manualOvertimeEntry: { directTyping:true, editing:true, clearing:true, draftSaved:'01:30', confirmed:'01:15', reopened:'01:15', overLimitRejected:'02:01', persistedStatus:'pending', workingHoursIndependent:true }, saveAndConfirm: { firstShift: '19:00–02:00', overnightMinutes: 420, state: 'confirmed' }, compactMonthSelector: true, heroSummaryGap: '12px', overnightDisplay: true, offAndLeaveLabels: true, recordedWorkOnOffPreservedAndFlagged: true, overtimeStatus: true, touchTargets: true, results, expandedResults, screenshots: ['collapsed-1440.png','collapsed-390.png','expanded-1440.png','expanded-390.png','inline-time-entry-360.png','inline-time-entry-390.png','inline-time-entry-430.png','roster-conflict-390.png'].map(name => `artifacts/employee-timesheet-mobile-first/${name}`), canonicalDatabaseTouched: false }, null, 2))
} finally {
  socket?.close(); for (const process of processes.reverse()) if (process.exitCode === null) process.kill(); await sleep(300); await fixture.cleanup()
}
