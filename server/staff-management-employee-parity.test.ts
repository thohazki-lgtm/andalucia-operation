import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile('src/App.tsx', 'utf8')
const styles = await readFile('src/styles.css', 'utf8')
const corporateTheme = await readFile('src/corporate-theme.css', 'utf8')
const server = await readFile('server/index.ts', 'utf8')

assert.match(app, /page === 'Staff Management'[\s\S]*?<StaffManagement[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Employees must reuse the approved Staff Management component.')
assert.match(app, /className=\{`staff-section-bar\$\{readOnly \? ' employee-staff-section-bar' : ''\}`\}/, 'The employee view must reuse the shared Staff Management tab frame.')
assert.match(app, /\(canManageTimesheets \|\| readOnly\)[\s\S]*?>Timesheets<\/button>/, 'Employees must receive the Timesheets tab without manager permissions.')
assert.match(app, /section === 'directory' && <div className="staff-management-directory-layout">/, 'Team Directory must be the only directory-tab content.')
assert.match(app, /readOnly && <section className="employee-timesheet-tab" aria-label="My Timesheet" hidden=\{section !== 'timesheets'\}><MyTimesheetPage \/><\/section>/, 'My Timesheet must stay mounted for state preservation while only appearing on its selected tab.')
assert.match(app, /section === 'timesheets' && !readOnly && canManageTimesheets && <ManagerTimesheets \/>/, 'Manager Timesheets must remain manager-only.')
assert.doesNotMatch(app, /<StaffProfileDrawer inline/, 'Employees must open profiles in the existing popup instead of a permanent My Profile panel.')
assert.doesNotMatch(app, /employee-staff-management-layout|employee-staff-timesheet/, 'The obsolete combined three-section layout must be removed.')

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

assert.match(styles, /\.employee-staff-section-bar \.staff-section-tabs\{[\s\S]*?grid-template-columns:repeat\(2,minmax\(0,220px\)\);width:min\(100%,451px\)/)
assert.match(styles, /\.employee-staff-section-bar \.staff-section-tabs button\{width:100%;max-width:none\}/)
assert.match(styles, /\.employee-timesheet-tab\[hidden\]\{display:none\}/)
assert.match(styles, /@media\(max-width:700px\)\{[\s\S]*?\.employee-staff-section-bar \.staff-section-tabs\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\);width:100%\}/)
assert.match(corporateTheme, /\.staff-profile-header/)

assert.match(server, /if \(request\.method === 'POST' && url\.pathname === '\/api\/staff'\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /if \(request\.method === 'PUT' && match\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /async function authorizedStaffContext[\s\S]*?requireOutletPermission\(principal, 'manage_staff', outlet\.id\)/)

const timesheetRender = app.match(/page === 'My Timesheet'[^\n]+/)?.[0] || ''
assert.match(timesheetRender, /<MyTimesheetPage/)
assert.doesNotMatch(timesheetRender, /ManagerTimesheets/)

console.log(JSON.stringify({ twoEqualTabs: true, directoryContentIsolated: true, employeeTimesheetIsolated: true, timesheetStatePreserved: true, sharedProfilePopup: true, permanentProfileRemoved: true, employeeMutationsHidden: true, employeeMutationApisProtected: true, colleagueFieldsRedacted: true, managerPathPreserved: true, myTimesheetUnchanged: true }, null, 2))
