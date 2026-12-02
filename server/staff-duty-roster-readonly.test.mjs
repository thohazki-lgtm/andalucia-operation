import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile('src/App.tsx', 'utf8')
const styles = await readFile('src/duty-roster.css', 'utf8')
const server = await readFile('server/index.ts', 'utf8')

assert.match(app, /page === 'Duty Roster'[\s\S]*?<DutyRosterPage[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Staff and manager accounts must share the approved Duty Roster presentation with an explicit read-only boundary.')
assert.doesNotMatch(app, /page === 'Duty Roster'[\s\S]{0,240}EmployeeSafeModule/, 'The staff Duty Roster must not fall back to the legacy assigned-schedule placeholder.')
assert.match(app, /snapshot\.dashboard\.dutyOptions[\s\S]*?snapshot\.dashboard\.positions/, 'The read-only roster must use the approved configured duty labels, colours, and designations.')
assert.match(app, /!readOnly && <nav className="duty-roster-tabs"/, 'Duty Code Settings navigation must be omitted for staff.')
assert.match(app, /readOnly \|\| section === 'roster'[\s\S]*?<Roster[\s\S]*?readOnly=\{readOnly\}/, 'Staff must always render the roster branch.')
assert.match(app, /function DutyCodeReadOnly[\s\S]*?role="img"[\s\S]*?aria-label=\{label\}/, 'Staff duty assignments must render as non-interactive, accessible content.')
assert.doesNotMatch(app.slice(app.indexOf('function DutyCodeReadOnly'), app.indexOf('type StaffDirectorySelectOption')), /<button|onClick|onChange/, 'Read-only duty assignments must expose no editing control.')
assert.match(app, /readOnly \? <DutyCodeReadOnly[\s\S]*?: <DutyCodeSelect/, 'Desktop and mobile staff rosters must replace the manager selector with the read-only duty display.')
assert.match(app, /\{!readOnly && <ActionButton variant="primary" icon="save"/, 'Save Changes must remain manager-only.')
assert.match(app, /const canManageMonth = !readOnly &&/, 'Month locking and reopening must remain manager-only.')
assert.match(app, /readOnly \? 'Read only team schedule'/, 'The staff footer must clearly identify the non-editable schedule.')
assert.match(styles, /\.duty-code-readonly \.duty-code-trigger \{[\s\S]*?cursor: default;[\s\S]*?justify-content: center;/, 'Read-only duty pills must retain the manager visual system without an editing affordance.')

assert.match(server, /url\.pathname === '\/api\/roster'\) \{ await authorizedRosterReadContext\(request\)/, 'Roster reads must use the dedicated read policy.')
assert.match(server, /url\.pathname === '\/api\/roster\/month-states'\) \{ await authorizedRosterReadContext\(request\)/, 'Roster month-state reads must use the dedicated read policy.')
const readPolicy = server.slice(server.indexOf('async function authorizedRosterReadContext'), server.indexOf('async function authorizedManagerTimesheet'))
assert.match(readPolicy, /manage_duty_roster/, 'Manager roster reads must preserve the existing management permission.')
assert.match(readPolicy, /!principal\.staffId/, 'Staff roster reads must require a linked Staff profile.')
assert.match(readPolicy, /'view_own_roster'/, 'Staff roster reads must require the roster permission.')
assert.match(readPolicy, /'view_staff_directory'/, 'Team-wide roster presentation must also require the safe directory permission.')
assert.match(server, /request\.method === 'POST' && url\.pathname === '\/api\/roster\/batch'[\s\S]*?authorizedWorkforceContext\(request\)/, 'Batch roster mutation must remain manager-only.')
assert.match(server, /request\.method === 'PUT' && rosterMatch[\s\S]*?authorizedWorkforceContext\(request\)/, 'Single roster mutation must remain manager-only.')
assert.match(server, /request\.method === 'POST' && rosterMonthActionMatch[\s\S]*?authorizedWorkforceContext\(request\)/, 'Month lock mutation must remain manager-only.')

console.log('Staff Duty Roster read-only parity guards passed.')
