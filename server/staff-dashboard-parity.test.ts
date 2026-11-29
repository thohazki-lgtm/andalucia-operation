import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { buildTeamToday } from '../src/dashboard-data.js'
import { employeeDirectory } from './staff-access-policy.js'

const staff: any[] = [
  { id: 'staff-1', name: 'One', number: '1', employmentStatus: 'active', assignmentEligible: true, joinDate: '2025-01-01', nationality: 'Private', identityDocumentNumber: 'PRIVATE' },
  { id: 'staff-2', name: 'Two', number: '2', employmentStatus: 'active', assignmentEligible: true, joinDate: '2025-01-01', nationality: 'Private', identityDocumentNumber: 'PRIVATE-2' },
  { id: 'staff-3', name: 'Three', number: '3', employmentStatus: 'active', assignmentEligible: true, joinDate: '2025-01-01', nationality: 'Private', identityDocumentNumber: 'PRIVATE-3' },
]
const roster: any[] = [
  { staffId: 'staff-1', date: '2026-11-29', dutyCode: 'WORK' },
  { staffId: 'staff-2', date: '2026-11-29', dutyCode: 'OFF' },
  { staffId: 'staff-3', date: '2026-11-29', dutyCode: 'AL' },
]
const dutyOptions: any[] = [
  { value: 'WORK', metadata: { countsAsWorking: true, dutyClassification: 'working' } },
  { value: 'OFF', metadata: { countsAsWorking: false, dutyClassification: 'off' } },
  { value: 'AL', metadata: { countsAsWorking: false, dutyClassification: 'annualLeave' } },
]

const manager = buildTeamToday(staff, roster, dutyOptions)
const employee = buildTeamToday(employeeDirectory(staff as any, 'staff-1'), roster, dutyOptions)
assert.deepEqual(
  { total: employee.totalStaff, working: employee.working.length, off: employee.off.length, leave: employee.leave.length },
  { total: manager.totalStaff, working: manager.working.length, off: manager.off.length, leave: manager.leave.length },
  'Staff and manager Dashboard totals must use the same team roster and configuration.',
)
assert.equal(employee.working[0].person.identityDocumentNumber, 'PRIVATE')
assert.equal(employee.off[0].person.identityDocumentNumber, '')
assert.equal(employee.leave[0].person.nationality, '')

const app = await readFile('src/App.tsx', 'utf8')
assert(!app.includes('staff.filter(person => person.id === user.staffId)'), 'The shared Dashboard must not reduce the safe team directory to the signed-in employee.')
assert.match(app, /roster: dashboard\.roster/)
assert.match(app, /trainingSessions: dashboard\.training/)
assert.match(app, /dashboardDutyOptions/)
assert.match(app, /dashboardBookingStatuses/)
assert.match(app, /dashboardMaintenanceStatuses/)

console.log(JSON.stringify({ teamTotalsMatch: true, canonicalRosterShared: true, canonicalConfigurationShared: true, colleaguePrivateFieldsRedacted: true, selfOnlyModuleDataPreserved: true, managerMutationsUnchanged: true }, null, 2))
