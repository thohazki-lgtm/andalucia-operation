import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const app = await readFile('src/App.tsx', 'utf8')
const styles = await readFile('src/styles.css', 'utf8')
const corporateTheme = await readFile('src/corporate-theme.css', 'utf8')
const server = await readFile('server/index.ts', 'utf8')

assert.match(app, /page === 'Staff Management'[\s\S]*?<StaffManagement[\s\S]*?readOnly=\{employeeSafeAccess\}/, 'Employees must reuse the approved Staff Management component.')
assert.match(app, /className=\{`staff-section-bar\$\{readOnly \? ' employee-staff-section-bar' : ''\}`\}/, 'The employee view must reuse the shared Staff Management tab frame.')
assert.match(app, /readOnly && <button[\s\S]*?section === 'profile'[\s\S]*?>My Profile<\/button>/, 'Employees must receive My Profile as the second Staff Management sub-module.')
assert.match(app, /readOnly && <button[\s\S]*?section === 'timesheets'[\s\S]*?>Timesheet<\/button>/, 'Employees must receive Timesheet as the third Staff Management sub-module.')
assert.match(app, /section === 'directory' && <div className="staff-management-directory-layout">/, 'Team Directory must be the only directory-tab content.')
assert.match(app, /readOnly && section === 'profile' && selfStaff && <section className="employee-profile-submodule"[\s\S]*?<StaffProfileDrawer inline/, 'My Profile must render only when its employee sub-module is selected.')
assert.match(app, /readOnly && section === 'timesheets' && <section className="employee-staff-timesheet" aria-label="Staff Timesheet">[\s\S]*?<MyTimesheetPage \/><\/section>/, 'Staff Timesheet must render only when its employee sub-module is selected.')
assert.equal(app.match(/<section className="employee-staff-timesheet" aria-label="Staff Timesheet">/g)?.length, 1, 'Staff Timesheet must mount exactly once.')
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

assert.match(styles, /\.employee-staff-section-bar \.staff-section-tabs\{[\s\S]*?grid-template-columns:repeat\(2,minmax\(0,1fr\)\);width:100%/)
assert.match(styles, /\.employee-staff-section-bar \.staff-section-tabs button\{width:100%;max-width:none\}/)
assert.match(styles, /\.employee-staff-section-bar \.staff-section-tabs button:nth-child\(3\)\{grid-column:1\/-1\}/, 'The employee Timesheet control must span the full navigation width.')
assert.match(styles, /\.employee-profile-submodule \.employee-inline-profile-card\.staff-profile-drawer\{[\s\S]*?width:100%;max-width:none/)
assert.match(styles, /\.employee-staff-timesheet\{[\s\S]*?width:100%;max-width:none[\s\S]*?border:1px solid #9bcbb4[\s\S]*?background:linear-gradient\(145deg,#e3f4e9 0%,#f2faf4 100%\)/)
assert.match(styles, /\.employee-staff-section-title\{[\s\S]*?background:linear-gradient\(90deg,#083f36 0%,#0c5c4d 52%,#15735e 100%\)/)
assert.match(styles, /\.employee-staff-timesheet \.timesheet-summary b\{font-family:var\(--ao-font-ui\);font-variant-numeric:tabular-nums\}/)
assert.match(styles, /\.employee-staff-section-title h2\{[\s\S]*?font:600 28px\/1\.1 var\(--ao-font-ui\)/, 'The embedded Timesheet heading must use Good Sans.')
assert.match(styles, /\.employee-staff-timesheet \.timesheet-hero h2\{font-family:var\(--ao-font-ui\)\}/, 'The employee name heading must use Good Sans.')
assert.match(styles, /\.employee-staff-timesheet \.timesheet-state\.confirmed\{border-color:#d6b66d;background:#f8f0d9;color:#74571d\}/, 'Confirmed Timesheet pills must use the approved gold palette.')
assert.doesNotMatch(styles.match(/\.employee-staff-timesheet\{[^}]+\}/)?.[0] || '', /gold|#fbf7e9|#c9ad6c/i, 'The employee Timesheet wrapper must not retain gold or cream styling.')
assert.match(styles, /@media\(max-width:700px\)\{[\s\S]*?\.employee-staff-section-bar \.staff-section-tabs\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\);width:100%\}/)
assert.match(corporateTheme, /\.staff-profile-header/)

assert.match(server, /if \(request\.method === 'POST' && url\.pathname === '\/api\/staff'\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /if \(request\.method === 'PUT' && match\) \{ assertTrustedOrigin\(request\); const context = await authorizedStaffContext\(request\)/)
assert.match(server, /async function authorizedStaffContext[\s\S]*?requireOutletPermission\(principal, 'manage_staff', outlet\.id\)/)

const timesheetRender = app.match(/page === 'My Timesheet'[^\n]+/)?.[0] || ''
assert.match(timesheetRender, /<MyTimesheetPage/)
assert.doesNotMatch(timesheetRender, /ManagerTimesheets/)

console.log(JSON.stringify({ employeeTabs: { firstRow: ['Team Directory', 'My Profile'], fullWidthSecondRow: 'Timesheet' }, directoryContentIsolated: true, profileContentIsolated: true, timesheetContentIsolated: true, timesheetTypography: 'Good Sans', confirmedPill: 'gold', sharedProfilePopup: true, permanentProfileRemovedFromDirectory: true, employeeMutationsHidden: true, employeeMutationApisProtected: true, colleagueFieldsRedacted: true, managerPathPreserved: true, myTimesheetUnchanged: true }, null, 2))
