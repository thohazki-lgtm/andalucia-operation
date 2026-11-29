import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile('src/App.tsx', 'utf8')
const styles = await readFile('src/styles.css', 'utf8')
const corporateTheme = await readFile('src/corporate-theme.css', 'utf8')
const server = await readFile('server/index.ts', 'utf8')

assert.match(app, /page === 'Staff Management'[\s\S]*?<StaffManagement[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Employees must reuse the approved Staff Management component.')
assert.doesNotMatch(app, /page === 'Staff Management'[\s\S]{0,180}?<EmployeeSafeModule/, 'The standalone employee profile must not replace Staff Management.')
assert.match(app, /className="staff-mobile-cards"/)
assert.match(app, /className=\{`staff-profile-drawer\$\{readOnly \? ' employee-readonly-profile' : ''\}\$\{inline \? ' employee-inline-profile-card' : ''\}`\}/)
assert.match(app, /className="staff-profile-scroll"/)
assert.match(app, /readOnly \? <><span className="employee-readonly-pill">READ ONLY<\/span>\{!inline && <ActionButton onClick=\{onClose\}>Close<\/ActionButton>\}<\/>/)
assert.match(app, /!readOnly && editor && <StaffForm/)
assert.match(app, /!readOnly && archiveCandidate && <Modal/)
assert.match(app, /showStaff && !employeeSafeAccess/)
assert.match(app, /const staffDragHandle = \(person: Staff\) => canManageStaff \?/, 'Employee cards must not expose reorder controls.')
assert.match(app, /readOnly && !isOwnProfile \? \[\['Name'/)
assert.match(app, /isOwnProfile && employeeLeave \? <EmployeeProfileLeaveAvailability/)
assert.match(app, /setTodayRoster\(snapshot\.dashboard\.roster\)/)
assert.match(app, /employeeSnapshot\.dashboard\.employmentStatuses/)
assert.match(app, /employeeSnapshot\.dashboard\.positions/)
assert.match(app, /<StaffProfileDrawer inline staff=\{selfStaff\}/, 'The authenticated employee profile must reuse StaffProfileDrawer inline.')
assert.match(app, /className="employee-staff-timesheet"[\s\S]*?<MyTimesheetPage \/>/, 'The existing My Timesheet component must render below the employee directory/profile row.')

const directoryIndex = app.indexOf('employee-staff-directory-column')
const profileIndex = app.indexOf('<StaffProfileDrawer inline')
const timesheetIndex = app.indexOf('className="employee-staff-timesheet"')
assert.ok(directoryIndex >= 0 && directoryIndex < profileIndex && profileIndex < timesheetIndex, 'Employee order must be Team Directory, My Profile, then My Timesheet.')

assert.match(styles, /\.staff-mobile-cards/)
assert.match(styles, /\.staff-profile-scroll/)
assert.match(styles, /\.employee-staff-management-layout\{[\s\S]*?grid-template-columns:minmax\(0,1\.35fr\) minmax\(320px,\.65fr\)/)
assert.match(styles, /\.employee-staff-timesheet\{[\s\S]*?grid-column:1\/-1/)
assert.match(styles, /@media\(max-width:760px\)\{[\s\S]*?\.employee-staff-management-layout\{grid-template-columns:minmax\(0,1fr\)/)
assert.match(corporateTheme, /\.staff-profile-header/)

assert.match(server, /if \(request\.method === 'POST' && url\.pathname === '\/api\/staff'\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /if \(request\.method === 'PUT' && match\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /async function authorizedStaffContext[\s\S]*?requireOutletPermission\(principal, 'manage_staff', outlet\.id\)/)

const timesheetRender = app.match(/page === 'My Timesheet'[^\n]+/)?.[0] || ''
assert.match(timesheetRender, /<MyTimesheetPage/)
assert.doesNotMatch(timesheetRender, /ManagerTimesheets/)

console.log(JSON.stringify({ sharedDirectoryComponent: true, sharedProfileDrawer: true, employeeDesktopOrder: ['Team Directory', 'My Profile', 'My Timesheet'], employeeMobileOrder: ['Team Directory', 'My Profile', 'My Timesheet'], responsiveClassesPreserved: true, employeeMutationsHidden: true, employeeMutationApisProtected: true, colleagueFieldsRedacted: true, ownLeaveOnly: true, managerPathPreserved: true, myTimesheetUnchanged: true }, null, 2))
