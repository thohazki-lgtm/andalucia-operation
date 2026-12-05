import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile('server/index.ts', 'utf8')
const route = source.split(/\r?\n/).find(line => line.includes("request.method === 'PUT' && trainingParticipantsMatch"))
assert(route, 'Training participant correction route is missing.')
assert(route.includes('assertTrustedOrigin(request)'), 'Training participant corrections must reject untrusted origins.')
assert(route.includes('authorizedTrainingContext(request)'), 'Training participant corrections must require manager Training permission.')
assert.match(source, /async function authorizedTrainingContext[\s\S]*?requireAuthenticatedUser\(request, auth\)[\s\S]*?requireOutletPermission\(principal, 'manage_training', outlet\.id\)/)
assert.match(source, /const trainingParticipantsMatch = url\.pathname\.match\(\/\^\\\/api\\\/training\\\/\(\[\^\/\]\+\)\\\/participants\$\//)

const employeePermissions = await readFile('server/authorization-service.ts', 'utf8')
const employeeRole = employeePermissions.match(/employee:\s*\[([^\]]*)\]/)?.[1] || ''
assert(!employeeRole.includes('manage_training'), 'Employee role must not receive Training participant editing permission.')

console.log(JSON.stringify({ status: 'PASS', trustedOriginRequired: true, outletScopedManagerPermissionRequired: true, employeeEditingRejected: true }, null, 2))
