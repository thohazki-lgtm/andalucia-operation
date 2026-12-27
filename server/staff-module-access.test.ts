import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { accessibleApplicationPages, canAccessCustomizationCategory, hasManagerConfigurationRole } from '../src/module-access.js'
import type { AuthorizationPermissionKey, AuthorizationRoleKey } from '../src/domain.js'

const pagesFor = (...permissionKeys: AuthorizationPermissionKey[]) => accessibleApplicationPages({ permissionKeys })
const pagesForRole = (roleKeys: AuthorizationRoleKey[], ...permissionKeys: AuthorizationPermissionKey[]) => accessibleApplicationPages({ roleKeys, permissionKeys, isOwner: roleKeys.includes('owner') })

assert.deepEqual(
  pagesFor('view_own_roster', 'view_own_timesheet', 'edit_own_timesheet', 'confirm_own_timesheet_days', 'submit_own_timesheet_month'),
  ['Duty Roster', 'My Timesheet'],
  'A pure employee account may view only its own roster and self-service timesheet.'
)

const employeeModulePermissions: AuthorizationPermissionKey[] = ['view_staff_dashboard', 'view_staff_directory', 'view_own_roster', 'view_own_leave', 'view_staff_training', 'view_service_bookings', 'view_guest_occasions', 'view_own_earnings', 'view_maintenance', 'view_staff_reports', 'view_own_timesheet', 'manage_training', 'manage_bookings', 'manage_guest_occasions', 'manage_chargeables', 'manage_bill_tips', 'manage_incentives', 'manage_maintenance', 'manage_reports']
const employeePages = pagesForRole(['employee_self_service'], ...employeeModulePermissions)
assert.deepEqual(employeePages, ['Dashboard', 'Staff Management', 'Duty Roster', 'Leave Planner', 'Training', 'Bookings', 'Guest Occasions', 'Incentives & Bill Tips', 'Maintenance', 'Reports', 'My Timesheet'])
assert(!employeePages.includes('Customization Center'), 'Manager-equivalent operational permissions must never expose Customization Center to staff.')
assert.equal(hasManagerConfigurationRole({ roleKeys: ['employee_self_service'], permissionKeys: employeeModulePermissions }), false)
assert.equal(hasManagerConfigurationRole({ roleKeys: ['outlet_manager'], permissionKeys: ['view_own_timesheet'] }), true)
assert.equal(hasManagerConfigurationRole({ isOwner: true, permissionKeys: ['view_own_timesheet'] }), true)

assert.deepEqual(
  pagesFor('manage_training', 'manage_bookings', 'manage_guest_occasions', 'manage_chargeables', 'manage_maintenance'),
  [],
  'Operational permissions alone must not expose staff-dependent main modules or manager configuration.'
)

assert.deepEqual(
  pagesForRole(['outlet_manager'], 'manage_staff', 'manage_training'),
  ['Staff Management', 'Training', 'Customization Center'],
  'A staff-directory-authorized training manager should reuse the existing Training module.'
)

assert(!pagesFor('view_reports').includes('Reports'), 'The legacy report-view permission must not expose manager report APIs.')
assert(pagesFor('manage_reports').includes('Reports'), 'The report UI should be exposed with its verified backend permission.')
assert(!pagesFor('manage_staff', 'manage_chargeables', 'manage_incentives').includes('Incentives & Bill Tips'), 'Private financial UI requires Bill Tip authority as well as chargeable and incentive authority.')
assert(pagesFor('manage_staff', 'manage_chargeables', 'manage_incentives', 'manage_bill_tips').includes('Incentives & Bill Tips'))

assert(!canAccessCustomizationCategory({ roleKeys: ['employee_self_service'], permissionKeys: ['manage_staff', 'manage_training'] }, 'training'), 'Staff operational parity must not grant Training customization.')
assert(canAccessCustomizationCategory({ roleKeys: ['outlet_manager'], permissionKeys: ['manage_staff', 'manage_training'] }, 'training'))
assert(canAccessCustomizationCategory({ roleKeys: ['outlet_manager'], permissionKeys: ['manage_bookings'] }, 'bookings'))

const dashboardPermissions: AuthorizationPermissionKey[] = [
  'manage_staff', 'manage_duty_roster', 'manage_training', 'manage_bookings',
  'manage_guest_occasions', 'manage_maintenance', 'manage_reports'
]
assert.equal(pagesFor(...dashboardPermissions)[0], 'Dashboard', 'The approved Dashboard remains the first module only when every card data source is authorized.')
assert(!pagesFor(...dashboardPermissions.filter(permission => permission !== 'manage_reports')).includes('Dashboard'), 'Dashboard must not appear with a confidential reporting permission gap.')

const appSource = await readFile('src/App.tsx', 'utf8')
const stylesSource = await readFile('src/styles.css', 'utf8')
assert.match(appSource, /const showEmployeeNavigation = !hasManagerConfigurationRole\(user\)/)
assert.match(appSource, /showEmployeeNavigation \? \[\.\.\.navigation, \.\.\.employeeNavigation\] : navigation/)
assert.match(appSource, /accessiblePageSet\.has\(page\)/, 'Rendered modules must be guarded independently of navigation visibility.')
assert.match(appSource, /if \(!accessiblePageSet\.has\(destination\)\) return/, 'Direct navigation must reject unauthorized destinations.')
assert.doesNotMatch(appSource, /employeeMode/, 'The old binary employee mode must not suppress valid multi-role authorization.')
assert.match(appSource, /const initialPage = visibleNavigation\[0\]\?\.label/, 'The first authorized module must remain the employee landing page.')
assert.match(appSource, /<Dashboard employeeSafe=\{employeeSafeAccess\}/, 'Employees must reuse the approved main Dashboard component.')
assert.match(appSource, /staffAccessApi\.snapshot\(date\)/, 'The shared Dashboard must load only the employee-safe snapshot for staff accounts.')
assert.match(appSource, /page === 'Duty Roster'[\s\S]{0,1200}?readOnly=\{employeeSafeAccess\}/, 'The previously approved staff Duty Roster behavior must remain unchanged.')
assert.match(appSource, /page === 'Leave Planner'[\s\S]{0,1200}?selfStaffId=\{employeeSafeAccess \? user\.staffId : null\}/, 'The previously approved staff Leave Planner behavior must remain unchanged.')
for (const component of ['TrainingPage', 'BookingsPage', 'GuestOccasionsPage', 'IncentivesBillTipsPage', 'MaintenancePage', 'ReportsPage']) {
  assert.match(appSource, new RegExp(`page === '[^']+'[^\\n]+<${component}`), `${component} must be shared directly by manager and staff.`)
}
assert.doesNotMatch(appSource, /page === '(?:Training|Bookings|Guest Occasions|Incentives & Bill Tips|Maintenance|Reports)'[^\n]+employeeSafeAccess \?/, 'The six parity modules must not fall back to a staff-specific wrapper.')
assert.match(stylesSource, /\.app-sidebar nav\{[^}]*overflow-y:auto/s, 'The mobile navigation must remain scrollable.')
assert.match(stylesSource, /\.employee-safe-grid span,[^{]+\{[^}]*font-family:var\(--ao-font-ui\)/s, 'Employee-safe body text and numbers must use the approved UI font token.')

console.log(JSON.stringify({
  employeeOperationalParityIsolated: true,
  staffDependentModulesRequireStaffDirectoryPermission: true,
  mainDashboardComponentPreserved: true,
  reportPermissionMatchesBackend: true,
  financialPermissionSetVerified: true,
  customizationManagerRoleFiltered: true,
  renderAndNavigationGuardsPresent: true,
  dashboardLandingAndReuseVerified: true,
  employeeSnapshotBindingVerified: true,
  mobileNavigationScrollVerified: true,
  employeeTypographyTokenVerified: true
}, null, 2))
