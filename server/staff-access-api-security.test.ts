import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile('server/index.ts', 'utf8')
const schemaCompatibilityIndex = source.indexOf('await repository.assertCompatibleSchema()')
const authorizationInitializationIndex = source.indexOf('await authorization.initialize()')
assert(schemaCompatibilityIndex >= 0 && authorizationInitializationIndex > schemaCompatibilityIndex, 'Employee-safe permissions must be initialized after Schema 028 compatibility is verified and before requests are served.')
const employeeRoute = source.slice(source.indexOf("url.pathname === '/api/staff-access/snapshot'"), source.indexOf("url.pathname === '/api/staff'"))
assert.match(employeeRoute, /authorizedEmployeeAccessContext\(request\)/)
assert.match(employeeRoute, /principal\.staffId/)
assert.match(employeeRoute, /roster\.filter\(item => item\.staffId === self\.id\)/)
assert.match(employeeRoute, /dashboard: \{ staff: safeDirectory, roster, training: employeeDashboardTraining\(sessions\)/)
assert.match(employeeRoute, /dutyOptions: staffConfiguration\.dutyCodes/)
assert.match(employeeRoute, /employmentStatuses: staffConfiguration\.employmentStatuses/)
assert.match(employeeRoute, /positions: staffConfiguration\.positions/)
assert.match(employeeRoute, /bookingStatuses: bookingConfiguration\.statuses/)
assert.match(employeeRoute, /occasionTypes: occasionConfiguration\.types/)
assert.match(employeeRoute, /maintenanceStatuses: maintenanceConfiguration\.statuses/)
assert.match(employeeRoute, /plannedLeave\.list\([^)]*principal\.staffId!/s)
assert.match(employeeRoute, /currentFinalized\?\.staff\.find\(item => item\.staffId === context\.principal\.staffId\)/)
assert.match(source, /url\.pathname === '\/api\/bookings'\) \{ await authorizedBookingsContext\(request\)/)
assert.match(source, /url\.pathname === '\/api\/bookings\/summary'\) \{ await authorizedBookingsContext\(request\)/)
assert.match(source, /url\.pathname === '\/api\/reports'\) \{ await authorizedReportsContext\(request\)/)
assert.match(source, /url\.pathname === '\/api\/reports\/manager-summary'\) \{ assertTrustedOrigin\(request\); const context = await authorizedReportsContext\(request\)/)
assert.match(source, /const permissions: AuthorizationPermissionKey\[\] = \['view_staff_dashboard',[\s\S]*?'view_staff_reports'\]/)
assert.match(source, /function assertManagerConfigurationAccess\([^)]*\)[\s\S]*?principal\.isOwner[\s\S]*?roleKeys\.includes\('outlet_manager'\)[\s\S]*?Customization Center configuration is restricted to managers\./)
for (const routeFragment of [
  "url.pathname === '/api/config/training/categories/reorder'",
  "url.pathname === '/api/config/training/categories/order'",
  'trainingCategoryMatch',
  "url.pathname === '/api/config/training/defaults'",
  'trainingWorkflowMatch',
  'bookingConfigMatch',
  "url.pathname === '/api/config/bookings/walk-in-fields/reset'",
  'chargeableConfigMatch',
  'wineCatalogMatch',
  'occasionConfigMatch',
  'maintenanceConfigMatch'
]) {
  const routeLine = source.split(/\r?\n/).find(line => line.includes('if (request.method') && line.includes(routeFragment))
  assert(routeLine, `Expected configuration route ${routeFragment}.`)
  assert(routeLine.includes('assertManagerConfigurationAccess(context.principal)'), `${routeFragment} must remain manager-only.`)
}
console.log('Staff access API security guards passed.')
