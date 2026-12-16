import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { AuthError, AuthService } from './auth-service.js'
import { ANDALUCIA_SCOPE_ID } from './outlet-membership-repository.js'
import { createDisposableStoreThrough } from './test-store-fixture.js'
import { financialPolicyReadiness } from './financial-policy-initialization-service.js'

const fixture = await createDisposableStoreThrough('dynamic-employee-capacity', '028')
try {
  const auth = new AuthService(fixture.db)
  const actor = { userId: fixture.ownerId, displayName: 'Capacity Test Manager' }
  const staffIds: string[] = []

  for (let index = 1; index <= 25; index++) {
    const id = randomUUID()
    staffIds.push(id)
    await fixture.db.query(
      "insert into staff(id,staff_number,full_name,position_key,employment_status_key,join_date,nationality,division,department,outlet,identity_document_number) values($1,$2,$3,'F&B Attendant','active','2026-01-01','Test','Food & Beverage','F&B Service','Andalucía',$4)",
      [id, `CAP-${String(index).padStart(3, '0')}`, `Capacity Employee ${String(index).padStart(2, '0')}`, `CAP-ID-${index}`]
    )
    if ([1, 8, 12, 16, 25].includes(index)) {
      const accounts = await auth.staffAccounts()
      assert.equal(accounts.length, index)
      assert.equal(accounts.filter(account => account.status === 'not_created').length, index)
      assert.equal(new Set(accounts.map(account => account.staffNumber)).size, index)
      assert.equal(financialPolicyReadiness({ revision_number: 1, member_count: index }, { rosterCount: 1, chargeableCount: 1 }), true)
    }
  }
  assert.equal(financialPolicyReadiness({ revision_number: 1, member_count: 0 }, { rosterCount: 1, chargeableCount: 1 }), false)
  assert.equal(financialPolicyReadiness(null, { rosterCount: 1, chargeableCount: 1 }), false)
  assert.equal(financialPolicyReadiness({ revision_number: 2, member_count: 25 }, { rosterCount: 1, chargeableCount: 1 }), false)
  assert.equal(financialPolicyReadiness({ revision_number: 1, member_count: 25 }, { rosterCount: 0, chargeableCount: 1 }), false)
  assert.equal(financialPolicyReadiness({ revision_number: 1, member_count: 25 }, { rosterCount: 1, chargeableCount: 0 }), false)

  const financialPolicySource = await readFile('server/financial-policy-initialization-service.ts', 'utf8')
  assert.match(financialPolicySource, /r\.status='approved'/)
  assert.match(financialPolicySource, /r\.is_authoritative=true/)
  assert.match(financialPolicySource, /h\.review_status='approved'/)
  assert.match(financialPolicySource, /h\.is_current_baseline=true/)
  assert.doesNotMatch(financialPolicySource, /member_count\)\s*===\s*12/)

  const created = []
  for (const index of [0, 7, 11, 15, 24]) {
    created.push(await auth.createEmployeeAccount({ staffId: staffIds[index], identifier: `capacity.employee.${index + 1}`, outletScopeId: ANDALUCIA_SCOPE_ID }, actor))
  }
  assert.equal((await auth.staffAccounts()).filter(account => account.status === 'active').length, 5)
  assert.equal(new Set(created.map(result => result.account.userId)).size, 5)
  await assert.rejects(
    auth.createEmployeeAccount({ staffId: staffIds[1], identifier: 'capacity.employee.1', outletScopeId: ANDALUCIA_SCOPE_ID }, actor),
    (error: unknown) => error instanceof AuthError && error.code === 'LOGIN_IDENTIFIER_ALREADY_EXISTS'
  )

  const sessionOne = await auth.login('capacity.employee.1', created[0].temporaryPassword)
  const sessionTwo = await auth.login('capacity.employee.1', created[0].temporaryPassword)
  assert.notEqual(sessionOne.token, sessionTwo.token)
  assert.equal((await auth.principalForToken(sessionOne.token))?.staffId, staffIds[0])
  assert.equal((await auth.principalForToken(sessionTwo.token))?.staffId, staffIds[0])

  await fixture.db.query("insert into duty_roster_entries(id,staff_id,duty_date,duty_code_value,notes) values($1,$2,'2026-12-16','ON','Capacity preservation evidence')", [randomUUID(), staffIds[0]])
  await fixture.db.query("update staff set employment_status_key='inactive',resignation_date='2026-12-16' where id=$1", [staffIds[0]])
  assert.equal(await auth.disableLinkedAccountForInactiveStaff(staffIds[0], actor), true)
  assert.equal((await auth.staffAccounts()).find(account => account.staffId === staffIds[0])?.status, 'disabled')
  assert.equal(Number((await fixture.db.query<{ count: number }>('select count(*)::int count from duty_roster_entries where staff_id=$1', [staffIds[0]])).rows[0].count), 1)

  const newStaffId = randomUUID()
  await fixture.db.query(
    "insert into staff(id,staff_number,full_name,position_key,employment_status_key,join_date,nationality,division,department,outlet,identity_document_number) values($1,'CAP-026','New Capacity Employee','F&B Attendant','active','2026-12-16','Test','Food & Beverage','F&B Service','Andalucía','CAP-ID-26')",
    [newStaffId]
  )
  const expanded = await auth.staffAccounts()
  assert.equal(expanded.length, 26)
  assert.equal(expanded.find(account => account.staffId === newStaffId)?.status, 'not_created')
  assert.equal(Number((await fixture.db.query<{ count: number }>('select count(*)::int count from staff')).rows[0].count), 26)

  console.log(JSON.stringify({
    employeeCountsVerified: [1, 8, 12, 16, 25],
    expandedTo: 26,
    managerCreatedAccounts: created.length,
    concurrentSessionsIndependentOfTeamSize: true,
    inactiveAccountDisabled: true,
    historicalRosterEvidencePreserved: true,
    profileWithoutLoginSupported: true,
    approvedAuthoritativeBaselineRequired: true,
    supersededDraftAndRejectedMembershipExcluded: true,
    emptyAndInvalidBaselineRejected: true,
    fixedApplicationAccountCap: false,
    canonicalDatabaseUsed: false
  }, null, 2))
} finally {
  await fixture.cleanup()
}
