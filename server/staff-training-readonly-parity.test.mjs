import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
const page = await readFile(new URL('../src/training-r2.tsx', import.meta.url), 'utf8')
const server = await readFile(new URL('./index.ts', import.meta.url), 'utf8')

assert.match(app, /page === 'Training'[\s\S]*?<TrainingPage[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Staff and manager accounts must share the approved Training presentation with an explicit read-only boundary.')
assert.doesNotMatch(app, /page === 'Training'[\s\S]{0,300}EmployeeSafeModule/, 'Staff Training must not fall back to the legacy relevant-session list.')

assert.match(page, /\{!readOnly && <div className="training-r2-actions">[\s\S]*?Import HR Calendar[\s\S]*?Add Training/, 'Import and add controls must remain manager-only.')
assert.match(page, /next && !readOnly[\s\S]*?>View details</, 'The next-session pop-up action must remain manager-only.')
assert.match(page, /onView=\{readOnly \? undefined : setDetailId\}/, 'Calendar and list session pop-ups must be disabled for staff.')
assert.match(page, /!readOnly && detailId[\s\S]*?<TrainingDetailDrawer/, 'Training details and their participant controls must never mount for staff.')
assert.match(page, /!readOnly && editing[\s\S]*?<TrainingForm/, 'Training creation and editing forms must never mount for staff.')
assert.match(page, /!readOnly && preview[\s\S]*?<TrainingImportReview/, 'Training import pop-ups must never mount for staff.')

const readContext = server.slice(server.indexOf('async function authorizedTrainingReadContext'), server.indexOf('async function authorizedWorkforceContext'))
assert.match(server, /GET' && url\.pathname === '\/api\/training'\) \{ await authorizedTrainingReadContext/, 'Training list reads must use the dedicated read-only policy.')
assert.match(server, /GET' && url\.pathname === '\/api\/training\/performance'\) \{ await authorizedTrainingReadContext/, 'Training performance reads must use the dedicated read-only policy.')
assert.match(readContext, /principal\.permissionKeys\.includes\('manage_training'\)/, 'Managers must retain the existing Training permission path.')
assert.match(readContext, /!principal\.staffId/, 'Staff Training reads must require a linked Staff profile.')
assert.match(readContext, /'view_staff_training'/, 'Staff Training reads must require the employee Training permission.')
assert.match(readContext, /'view_staff_directory'/, 'Team coverage must require the safe staff-directory permission.')

assert.match(server, /POST' && url\.pathname === '\/api\/training'[\s\S]*?authorizedTrainingContext\(request\)/, 'Training creation must remain protected by the manager authorization path.')
assert.match(server, /PUT' && trainingParticipantsMatch[\s\S]*?authorizedTrainingContext\(request\)/, 'Participant editing must remain protected by the manager authorization path.')
assert.doesNotMatch(server, /(?:POST|PUT|DELETE)'[^\n]*training[^\n]*authorizedTrainingReadContext/, 'Training mutations must never use the read-only authorization path.')

console.log('Staff Training read-only manager-layout parity guards passed.')
