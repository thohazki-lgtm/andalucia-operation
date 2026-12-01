import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile('src/App.tsx', 'utf8')
const styles = await readFile('src/styles.css', 'utf8')
const corporateTheme = await readFile('src/corporate-theme.css', 'utf8')
const server = await readFile('server/index.ts', 'utf8')

assert.match(app, /page === 'Staff Management'[\s\S]*?<StaffManagement[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Employees must reuse the approved Staff Management component.')
assert.match(app, /className=\{`staff-section-bar\$\{readOnly \? ' employee-staff-section-bar' : ''\}`\}/, 'The employee view must reuse the shared Staff Management tab frame.')
assert.match(app, /readOnly && <button[\s\S]*?section === 'profile'[\s\S]*?>My Profile<\/button>/, 'Employees must receive My Profile as the second Staff Management sub-module.')
assert.doesNotMatch(app, /\(canManageTimesheets \|\| readOnly\)[\s\S]*?>Timesheets<\/button>/, 'Employees must not receive a Timesheets tab beside Team Directory.')
assert.match(app, /section === 'directory' && <div className="staff-management-directory-layout">/, 'Team Directory must be the only directory-tab content.')
assert.match(app, /readOnly && section === 'profile' && selfStaff && <section className="employee-profile-submodule"[\s\S]*?<StaffProfileDrawer inline/, 'My Profile must render only when its employee sub-module is selected.')
assert.match(app, /readOnly && <section className="employee-staff-timesheet" aria-label="Staff Timesheet">[\s\S]*?<MyTimesheetPage \/><\/section>/, 'Staff Timesheet must remain a separate section directly below the selected Staff Management content.')
assert.match(app, /section === 'timesheets' && !readOnly && canManageTimesheets && <ManagerTimesheets \/>/, 'Manager Timesheets must remain manager-only.')
assert.doesNotMatch(app, /section === 'directory'[\s\S]{0,240}?<StaffProfileDrawer inline/, 'My Profile must not render permanently beneath Team Directory.')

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
assert.match(styles, /\.employee-profile-submodule \.employee-inline-profile-card\.staff-profile-drawer\{[\s\S]*?width:100%;max-width:none/)
assert.match(styles, /\.employee-staff-timesheet\{[\s\S]*?border:1px solid var\(--ao-staff-gold\)/)
assert.match(styles, /@media\(max-width:700px\)\{[\s\S]*?\.employee-staff-section-bar \.staff-section-tabs\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\);width:100%\}/)
assert.match(corporateTheme, /\.staff-profile-header/)

assert.match(server, /if \(request\.method === 'POST' && url\.pathname === '\/api\/staff'\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /if \(request\.method === 'PUT' && match\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /async function authorizedStaffContext[\s\S]*?requireOutletPermission\(principal, 'manage_staff', outlet\.id\)/)

const timesheetRender = app.match(/page === 'My Timesheet'[^\n]+/)?.[0] || ''
assert.match(timesheetRender, /<MyTimesheetPage/)
assert.doesNotMatch(timesheetRender, /ManagerTimesheets/)

console.log(JSON.stringify({ twoEqualTabs: ['Team Directory', 'My Profile'], directoryContentIsolated: true, profileContentIsolated: true, staffTimesheetBelowSubmodules: true, sharedProfilePopup: true, permanentProfileRemovedFromDirectory: true, employeeMutationsHidden: true, employeeMutationApisProtected: true, colleagueFieldsRedacted: true, managerPathPreserved: true, myTimesheetUnchanged: true }, null, 2))
