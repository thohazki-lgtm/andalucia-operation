import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const [app, planner, routes, authorization] = await Promise.all([
  readFile('src/App.tsx', 'utf8'),
  readFile('src/leave-planner.tsx', 'utf8'),
  readFile('server/index.ts', 'utf8'),
  readFile('server/authorization-service.ts', 'utf8')
])

assert.match(app, /<LeavePlannerWorkspace[\s\S]*selfStaffId=\{employeeSafeAccess \? user\.staffId : null\}/)
for (const tab of ['Planner', 'Employee Entitlements', 'Leave History', 'Leave Types', 'Entitlement Policies', 'Public Holiday Calendar']) assert.match(app, new RegExp(`label: '${tab}'`))
assert.doesNotMatch(app, /const tabs = selfStaffId \?/)
assert.match(app, /section === 'history' && \(selfStaffId \? <EmployeeLeavePlannerSubmodule section="history"/)
assert.match(app, /section === 'employee-entitlements' && \(selfStaffId \? <EmployeeLeavePlannerSubmodule section="employee-entitlements"/)
assert.match(app, /section === 'entitlement-policies' && \(selfStaffId \? <EmployeeLeavePlannerSubmodule section="entitlement-policies"/)
assert.match(app, /section === 'public-holidays' && \(selfStaffId \? <EmployeeLeavePlannerSubmodule section="public-holidays"/)
assert.match(app, /<LeaveTypesPanel[\s\S]*readOnly=\{Boolean\(selfStaffId\)\}/)
assert.match(app, /employeeSnapshot=\{employeeSafeAccess \? employeeSnapshot : null\}/)
assert.match(app, /setEmployeeSnapshot\(snapshot\)/)

const staffAccess = await readFile('src/staff-access.tsx', 'utf8')
assert.match(staffAccess, /export function EmployeeLeavePlannerSubmodule/)
assert.match(staffAccess, /employee-readonly-pill">READ ONLY/)
assert.match(staffAccess, /MY CONFIRMED CALENDAR/)
assert.match(staffAccess, /Management controls policy and entitlement changes/)

assert.match(planner, /<Planner selfStaffId=\{selfStaffId\}/)
assert.match(planner, /readOnly=\{Boolean\(selfStaffId\)\}/)
assert.match(planner, /\{!readOnly && <details className="accumulated-off-opening">/)
assert.match(planner, /\{!readOnly && <div className="leave-period-actions">/)
assert.match(planner, /minimumDate = selfStaffId \? addCalendarDays\(serviceDate\(\), 1\) : serviceDate\(\)/)
assert.match(planner, /selfStaffId \? 0 : period\?\.accumulatedOffDaysAllocated/)
assert.match(planner, /selfStaffId \? '' : period\?\.managerNote/)
assert.match(planner, /Book My Future Leave/)

assert.match(authorization, /\['book_own_future_leave', 'Book Own Future Leave'/)
assert.match(authorization, /employee_self_service:[^\n]*'book_own_future_leave'/)
assert.match(routes, /authorizedLeavePlannerReadContext\(request\)/)
assert.match(routes, /authorizedPlannedLeaveCreateContext\(request, input\.staffId\)/)
assert.match(routes, /principal\.staffId !== staffId/)
assert.match(routes, /requireOutletPermission\(principal, 'book_own_future_leave', outlet\.id\)/)
assert.match(routes, /input\.startDate <= serviceDate\(\)/)
assert.match(routes, /managerNote: '', accumulatedOffDaysAllocated: 0/)
assert.match(routes, /request\.method === 'PUT' && plannedLeaveMatch\) \{ assertTrustedOrigin\(request\); const context = await authorizedWorkforceContext\(request\)/)
assert.match(routes, /request\.method === 'POST' && plannedLeaveCancelMatch\) \{ assertTrustedOrigin\(request\); const context = await authorizedWorkforceContext\(request\)/)

console.log('Staff Leave Planner self-service guards passed.')
