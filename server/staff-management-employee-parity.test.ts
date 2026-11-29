import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile('src/App.tsx', 'utf8')
const styles = await readFile('src/styles.css', 'utf8')
const corporateTheme = await readFile('src/corporate-theme.css', 'utf8')
const server = await readFile('server/index.ts', 'utf8')

assert.match(app, /page === 'Staff Management'[\s\S]*?<StaffManagement[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Employees must reuse the approved Staff Management component.')
assert.doesNotMatch(app, /page === 'Staff Management'[\s\S]{0,180}?<EmployeeSafeModule/, 'The standalone employee profile must not replace Staff Management.')
assert.match(app, /className="staff-mobile-cards"/)
assert.match(app, /className=\{`staff-profile-drawer\$\{readOnly \? ' employee-readonly-profile' : ''\}`\}/)
assert.match(app, /className="staff-profile-scroll"/)
assert.match(app, /readOnly \? <><span className="employee-readonly-pill">READ ONLY<\/span><ActionButton onClick=\{onClose\}>Close<\/ActionButton><\/>/)
assert.match(app, /!readOnly && editor && <StaffForm/)
assert.match(app, /!readOnly && archiveCandidate && <Modal/)
assert.match(app, /showStaff && !employeeSafeAccess/)
assert.match(app, /const staffDragHandle = \(person: Staff\) => canManageStaff \?/, 'Employee cards must not expose reorder controls.')
assert.match(app, /readOnly && !isOwnProfile \? \[\['Name'/)
assert.match(app, /isOwnProfile && employeeLeave \? <EmployeeProfileLeaveAvailability/)
assert.match(app, /setTodayRoster\(snapshot\.dashboard\.roster\)/)
assert.match(app, /employeeSnapshot\.dashboard\.employmentStatuses/)
assert.match(app, /employeeSnapshot\.dashboard\.positions/)

assert.match(styles, /\.staff-mobile-cards/)
assert.match(styles, /\.staff-profile-scroll/)
assert.match(corporateTheme, /\.staff-profile-header/)

assert.match(server, /if \(request\.method === 'POST' && url\.pathname === '\/api\/staff'\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /if \(request\.method === 'PUT' && match\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /async function authorizedStaffContext[\s\S]*?requireOutletPermission\(principal, 'manage_staff', outlet\.id\)/)

const timesheetRender = app.match(/page === 'My Timesheet'[^\n]+/)?.[0] || ''
assert.match(timesheetRender, /<MyTimesheetPage/)
assert.doesNotMatch(timesheetRender, /ManagerTimesheets/)

console.log(JSON.stringify({ sharedDirectoryComponent: true, sharedProfileDrawer: true, responsiveClassesPreserved: true, employeeMutationsHidden: true, employeeMutationApisProtected: true, colleagueFieldsRedacted: true, ownLeaveOnly: true, managerPathPreserved: true, myTimesheetUnchanged: true }, null, 2))
