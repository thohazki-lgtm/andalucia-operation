import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { AuthorizationService, permissionDefinitions } from './authorization-service.js'

const legacyIds = new Map([
  ['view_staff_training', '00000000-0000-4000-8000-000000002032'],
  ['view_service_bookings', '00000000-0000-4000-8000-000000002033'],
  ['view_guest_occasions', '00000000-0000-4000-8000-000000002034'],
  ['view_own_earnings', '00000000-0000-4000-8000-000000002035'],
  ['view_maintenance', '00000000-0000-4000-8000-000000002036'],
  ['view_staff_reports', '00000000-0000-4000-8000-000000002037']
] as const)
const futureLeaveId = '00000000-0000-4000-8000-000000002038'
const employeeRoleId = '00000000-0000-4000-8000-000000001005'
const actor = 'Legacy authorization fixture'

assert.equal(permissionDefinitions.find(permission => permission.key === 'book_own_future_leave')?.id, futureLeaveId)
for (const [permissionKey, id] of legacyIds) {
  assert.equal(permissionDefinitions.find(permission => permission.key === permissionKey)?.id, id)
}
assert.equal(new Set(permissionDefinitions.map(permission => permission.id)).size, permissionDefinitions.length)

const folder = await mkdtemp(join(tmpdir(), 'andalucia-authorization-id-stability-'))
const db = new PGlite(join(folder, 'postgres'))
try {
  await db.exec(await readFile('database/schema.sql', 'utf8'))
  await db.query("insert into authorization_roles(id,role_key,display_name,active,global_scope,created_by,updated_by) values($1,'employee_self_service','Employee Self Service',true,false,$2,$2)", [employeeRoleId, actor])
  for (const [permissionKey, id] of legacyIds) {
    await db.query('insert into authorization_permissions(id,permission_key,display_name,description,active,created_by,updated_by) values($1,$2,$2,$2,true,$3,$3)', [id, permissionKey, actor])
  }
  const trainingId = legacyIds.get('view_staff_training')!
  await db.query('insert into authorization_role_permissions(role_id,permission_id,created_by) values($1,$2,$3)', [employeeRoleId, trainingId, actor])

  const authorization = new AuthorizationService(db)
  await authorization.initialize()
  const permissionCountAfterFirstInitialization = Number((await db.query<{ count: number }>('select count(*)::int count from authorization_permissions')).rows[0].count)
  const relationshipCountAfterFirstInitialization = Number((await db.query<{ count: number }>('select count(*)::int count from authorization_role_permissions')).rows[0].count)
  await authorization.initialize()

  for (const [permissionKey, id] of legacyIds) {
    const row = (await db.query<{ id: string }>('select id from authorization_permissions where permission_key=$1', [permissionKey])).rows[0]
    assert.equal(row.id, id)
  }
  assert.equal((await db.query<{ id: string }>("select id from authorization_permissions where permission_key='book_own_future_leave'")).rows[0].id, futureLeaveId)
  assert.equal(Number((await db.query<{ count: number }>('select count(*)::int count from authorization_permissions')).rows[0].count), permissionCountAfterFirstInitialization)
  assert.equal(Number((await db.query<{ count: number }>('select count(*)::int count from authorization_role_permissions')).rows[0].count), relationshipCountAfterFirstInitialization)
  assert.equal(Number((await db.query<{ count: number }>('select count(*)::int count from authorization_role_permissions where role_id=$1 and permission_id=$2', [employeeRoleId, trainingId])).rows[0].count), 1)
  assert.equal(Number((await db.query<{ count: number }>("select count(*)::int count from authorization_role_permissions rp join authorization_permissions p on p.id=rp.permission_id where rp.role_id=$1 and p.permission_key='book_own_future_leave'", [employeeRoleId])).rows[0].count), 1)

  console.log(JSON.stringify({ legacyPermissionIdsPreserved: true, futureLeavePermissionAllocatedAfterLegacyRange: true, existingRoleRelationshipPreserved: true, repeatedInitializationIdempotent: true }, null, 2))
} finally {
  await db.close()
  await rm(folder, { recursive: true, force: true })
}
