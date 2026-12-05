import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AuthPrincipal, TrainingCompletionInput, TrainingEligibilityState, TrainingParticipationState } from '../src/domain.js'
import { TrainingRepository } from './training-repository.js'
import { TrainingR2Service } from './training-r2-service.js'
import { ANDALUCIA_SCOPE_ID } from './outlet-membership-repository.js'
import { createDisposableDevelopmentStore } from './test-store-fixture.js'

const fixture = await createDisposableDevelopmentStore('training-r2-service')

try {
  const db = fixture.db
  const repository = new TrainingRepository(db)
  await repository.initialize()
  const service = new TrainingR2Service(db, repository)
  const actorRow = (await db.query<any>("select id,login_identifier,display_name from user_accounts where status='active' order by created_at limit 1")).rows[0]
  assert.ok(actorRow)
  const principal: AuthPrincipal = { userId: actorRow.id, loginIdentifier: actorRow.login_identifier, displayName: actorRow.display_name, sessionId: randomUUID(), staffId: null, roleKeys: ['owner'], permissionKeys: ['manage_training'], globalScope: true, allowedOutletScopeIds: [], isOwner: true }
  for (const [value, label, metadata, order] of [
    ['synthetic_on', 'Synthetic Duty', { displayCode: 'ON', dutyClassification: 'working', countsAsWorking: true }, 1],
    ['synthetic_off', 'Synthetic Off', { displayCode: 'OFF', dutyClassification: 'off', countsAsWorking: false }, 2],
    ['synthetic_al', 'Synthetic Annual Leave', { displayCode: 'AL', dutyClassification: 'annualLeave', countsAsWorking: false }, 3]
  ] as const) await db.query("insert into configuration_options(id,group_key,value,label,metadata,active,sort_order) values($1,'duty_codes',$2,$3,$4,true,$5)", [randomUUID(), value, label, JSON.stringify(metadata), order])
  const dutyCodes = (await db.query<any>("select value,metadata from configuration_options where group_key='duty_codes' and active=true")).rows
  const workingCode = dutyCodes.find(row => row.metadata?.countsAsWorking === true)?.value
  const offCode = dutyCodes.find(row => row.metadata?.displayCode === 'OFF' || row.value === 'OFF')?.value
  const annualLeaveCode = dutyCodes.find(row => row.metadata?.displayCode === 'AL' || row.value === 'AL')?.value
  assert.ok(workingCode && offCode && annualLeaveCode)
  const staffIds: string[] = []
  for (let index = 1; index <= 5; index += 1) {
    const staffId = randomUUID(); staffIds.push(staffId)
    await db.query("insert into staff(id,staff_number,full_name,position_key,employment_status_key,join_date) values($1,$2,$3,'waiter',$4,'2026-01-01')", [staffId, `TS${index}`, `Training Service ${index}`, index === 5 ? 'inactive' : 'active'])
    await db.query("insert into staff_membership_history(id,staff_id,outlet_scope_id,membership_dimension,effective_from,source,reason,review_status,reviewed_at,reviewed_by,is_current_baseline,created_by,updated_by) values($1,$2,$3,'regular_outlet','2026-01-01','system','Synthetic isolated fixture','approved',now(),'Synthetic Test',true,'Synthetic Test','Synthetic Test')", [randomUUID(), staffId, ANDALUCIA_SCOPE_ID])
  }
  for (const [staffId, dutyCode] of [[staffIds[0], workingCode], [staffIds[1], offCode], [staffIds[2], annualLeaveCode], [staffIds[4], workingCode]]) {
    await db.query("insert into duty_roster_entries(id,staff_id,duty_date,duty_code_value) values($1,$2,'2026-09-10',$3)", [randomUUID(), staffId, dutyCode])
  }
  const beforeCounts = (await db.query<any>('select (select count(*)::int from training_sessions) sessions,(select count(*)::int from training_session_completion_evidence) completions,(select count(*)::int from training_session_staff_evidence) evidence')).rows[0]
  const planned = (await db.query<any>("select value from configuration_options where group_key='training_statuses' and active=true and coalesce(metadata->>'trainingStage','planned') in ('planned','upcoming') order by sort_order limit 1")).rows[0]?.value
  const category = (await db.query<any>("select value from configuration_options where group_key='training_categories' and active=true order by sort_order limit 1")).rows[0]?.value
  assert.ok(planned && category)
  const inactiveStaffId = staffIds[4]
  const sessionId = randomUUID()
  await repository.save({ id: sessionId, title: `R2 isolated ${sessionId.slice(0, 8)}`, category, date: '2026-09-10', time: '17:00', startTime: '17:00', endTime: '18:00', trainer: 'Isolated Manager', location: 'Andalucía', status: planned, notes: '', active: true, attendees: [], source: 'manual' }, 'Isolated R2 Test')
  const initial = await service.detail(sessionId)
  assert.equal(initial.operationalStatus, 'awaiting_confirmation')
  assert.equal(initial.completion, null)
  assert.equal(initial.staff.length, 4)
  assert.equal(initial.staff.some(item => item.staffId === inactiveStaffId), false)
  assert.ok(initial.staff.some(item => item.recommendedEligibility === 'eligible'))
  assert.equal(initial.staff.filter(item => item.recommendedEligibility === 'excluded_off').length, 1)
  assert.equal(initial.staff.filter(item => item.recommendedEligibility === 'excluded_annual_leave').length, 1)
  assert.equal(initial.staff.filter(item => item.recommendedEligibility === 'requires_review').length, 1)
  const scheduledSelection = initial.staff.map((item, index) => ({ staffId: item.staffId, selectedForSession: index < 2 && !['excluded_off','excluded_annual_leave'].includes(item.recommendedEligibility), eligibilityState: item.eligibilityState, participationState: item.participationState }))
  const scheduledDetail = await service.updateParticipants(sessionId, { staff: scheduledSelection }, principal)
  assert.equal(scheduledDetail.session.attendees.length, scheduledSelection.filter(item => item.selectedForSession).length)
  assert.ok(scheduledDetail.session.attendees.every(item => item.attendanceStatus === null))
  assert.equal(new Set(scheduledDetail.session.attendees.map(item => item.staffId)).size, scheduledDetail.session.attendees.length)
  const decisions: TrainingCompletionInput['staff'] = initial.staff.map((item, index) => {
    const eligibilityState: TrainingEligibilityState = item.recommendedEligibility === 'requires_review' ? 'eligible' : item.recommendedEligibility
    const participationState: TrainingParticipationState = eligibilityState === 'eligible' ? (index === initial.staff.length - 1 ? 'did_not_participate' : 'participated') : 'not_applicable'
    return { staffId: item.staffId, eligibilityState, participationState, evidenceNote: item.recommendedEligibility === 'requires_review' ? 'Manager confirmed isolated eligibility.' : '' }
  })
  const completed = await service.confirm(sessionId, { actualDurationMinutes: 60, staff: decisions }, principal)
  assert.equal(completed.operationalStatus, 'completed')
  assert.equal(completed.completion?.creditedMinutesPerParticipant, 30)
  assert.equal(completed.completion?.requiresReviewCount, 0)
  assert.equal(completed.completion?.participantCount, decisions.filter(item => item.participationState === 'participated').length)
  assert.equal(completed.completion?.creditedMinutes, completed.completion!.participantCount * 30)
  assert.equal(completed.sessionTrainingHours, completed.completion!.creditedMinutes / 60)
  const completionIdentity = (await db.query<any>('select confirmed_by_user_id,confirmed_by_name_snapshot,confirmed_at from training_session_completion_evidence where id=$1', [completed.completion!.id])).rows[0]
  assert.equal(completionIdentity.confirmed_by_user_id, principal.userId)
  assert.equal(completionIdentity.confirmed_by_name_snapshot, principal.displayName)
  assert.ok(completionIdentity.confirmed_at)
  await assert.rejects(() => service.confirm(sessionId, { actualDurationMinutes: 60, staff: decisions }, principal), /already been confirmed/)
  const performance = await service.performance('2026-09')
  assert.ok(performance.sessionsCompleted >= 1)
  assert.ok(performance.trainingHours >= completed.sessionTrainingHours)
  assert.equal(performance.target.creditCapMinutes, 30)
  assert.equal(performance.staffCoverage.length, 4)
  assert.ok(performance.staffCovered > 0)
  const participatingStaffId = decisions.find(item => item.participationState === 'participated')!.staffId
  const nonParticipatingStaffId = decisions.find(item => item.participationState === 'did_not_participate')?.staffId
  const staffHistory = await repository.staffHistory(participatingStaffId)
  assert.equal(staffHistory.length, 1)
  assert.deepEqual({ trainingId: staffHistory[0].trainingId, actualDurationMinutes: staffHistory[0].actualDurationMinutes, creditedMinutes: staffHistory[0].creditedMinutes, participationStatus: staffHistory[0].participationStatus }, { trainingId: sessionId, actualDurationMinutes: 60, creditedMinutes: 30, participationStatus: 'participated' })
  assert.ok(staffHistory[0].confirmedAt)
  const coverage = performance.staffCoverage.find(item => item.staffId === participatingStaffId)
  assert.deepEqual({ sessions: coverage?.sessionsAttended, creditedMinutes: coverage?.creditedMinutes }, { sessions: staffHistory.length, creditedMinutes: staffHistory.reduce((total, item) => total + item.creditedMinutes, 0) })
  if (nonParticipatingStaffId) assert.equal((await repository.staffHistory(nonParticipatingStaffId)).length, 0)
  const correctedStaff = completed.staff.map((item, index) => ({ staffId: item.staffId, eligibilityState: item.eligibilityState, participationState: item.eligibilityState === 'eligible' ? (index === 0 ? 'did_not_participate' as const : item.participationState) : 'not_applicable' as const, evidenceNote: item.evidenceNote }))
  await assert.rejects(() => service.updateParticipants(sessionId, { correctionReason: 'no', staff: correctedStaff }, principal), /correction reason/i)
  const corrected = await service.updateParticipants(sessionId, { correctionReason: 'Manager corrected the confirmed attendance list.', staff: correctedStaff }, principal)
  assert.equal(corrected.completion?.revisionNumber, 2)
  assert.equal((await db.query<any>('select count(*)::int count from training_session_completion_evidence where training_session_id=$1', [sessionId])).rows[0].count, 2)
  const immutableOriginal = (await db.query<any>('select outcome,actual_duration_minutes,credited_minutes_per_participant from training_session_completion_evidence where id=$1', [completed.completion!.id])).rows[0]
  assert.deepEqual(immutableOriginal, { outcome: 'completed', actual_duration_minutes: 60, credited_minutes_per_participant: 30 })
  const correctedPerformance = await service.performance('2026-09')
  assert.equal(correctedPerformance.sessionsCompleted, performance.sessionsCompleted)
  assert.equal(correctedPerformance.creditedMinutes, corrected.completion!.creditedMinutes)
  assert.equal((await repository.staffHistory(participatingStaffId)).length, correctedStaff.find(item => item.staffId === participatingStaffId)?.participationState === 'participated' ? 1 : 0)
  const audit = (await db.query<any>("select action from audit_logs where entity_id=$1 or entity_id=$2", [sessionId, completed.completion!.id])).rows.map(row => row.action)
  assert.ok(audit.includes('completion_confirmed'))
  assert.ok(audit.includes('participants_confirmed'))
  assert.ok(audit.includes('participants_updated'))
  assert.ok(audit.includes('participants_corrected'))
  if (initial.staff.some(item => item.recommendedEligibility === 'requires_review')) assert.ok(audit.includes('eligibility_corrected'))
  const sessionScope = (await db.query<any>('select outlet_scope_id from training_sessions where id=$1', [sessionId])).rows[0]?.outlet_scope_id
  assert.equal(sessionScope, ANDALUCIA_SCOPE_ID)
  const afterCounts = (await db.query<any>('select (select count(*)::int from training_sessions) sessions,(select count(*)::int from training_session_completion_evidence) completions,(select count(*)::int from training_session_staff_evidence) evidence')).rows[0]
  assert.equal(afterCounts.sessions, beforeCounts.sessions + 1)
  assert.equal(afterCounts.completions, beforeCounts.completions + 2)
  assert.equal(afterCounts.evidence, beforeCounts.evidence + 8)
  const cancelledStatus = (await db.query<any>("select value from configuration_options where group_key='training_statuses' and active=true and metadata->>'trainingStage'='cancelled' order by sort_order limit 1")).rows[0]?.value
  assert.ok(cancelledStatus)
  const unconfirmedId = randomUUID(); const cancelledId = randomUUID()
  await repository.save({ id: unconfirmedId, title: 'R2 isolated unconfirmed', category, date: '2026-09-09', time: '17:00', startTime: '17:00', endTime: '17:30', trainer: 'Isolated Manager', location: 'Andalucía', status: planned, notes: '', active: true, attendees: [], source: 'manual' }, 'Isolated R2 Test')
  await repository.save({ id: cancelledId, title: 'R2 isolated cancelled', category, date: '2026-09-09', time: '18:00', startTime: '18:00', endTime: '18:30', trainer: 'Isolated Manager', location: 'Andalucía', status: cancelledStatus, notes: '', active: true, attendees: [], source: 'manual' }, 'Isolated R2 Test')
  assert.equal((await service.detail(unconfirmedId)).completion, null)
  assert.equal((await service.detail(cancelledId)).operationalStatus, 'cancelled')
  const zeroCreditPerformance = await service.performance('2026-09')
  assert.equal(zeroCreditPerformance.sessionsCompleted, correctedPerformance.sessionsCompleted)
  assert.equal(zeroCreditPerformance.creditedMinutes, correctedPerformance.creditedMinutes)
  assert.equal(zeroCreditPerformance.trainingHours, correctedPerformance.trainingHours)
  const legacySessionId = randomUUID()
  const legacyCompletionId = randomUUID()
  await repository.save({ id: legacySessionId, title: 'R2 legacy completed session without staff evidence', category, date: '2026-09-10', time: '16:00', startTime: '16:00', endTime: '16:30', trainer: 'Legacy Import', location: 'Andalucía', status: planned, notes: '', active: true, attendees: [], source: 'hr_calendar' }, 'Isolated R2 Test')
  await db.query(`insert into training_session_completion_evidence(id,training_session_id,outlet_scope_id,revision_number,outcome,actual_duration_minutes,credited_minutes_per_participant,calculation_policy_version,confirmed_by_user_id,confirmed_by_name_snapshot,confirmed_at)
    values($1,$2,$3,1,'completed',30,30,'training-credit-v1',$4,$5,now())`, [legacyCompletionId, legacySessionId, ANDALUCIA_SCOPE_ID, principal.userId, principal.displayName])
  const legacyDetail = await service.detail(legacySessionId)
  assert.equal(legacyDetail.operationalStatus, 'completed')
  assert.equal(legacyDetail.staff.length, initial.staff.length)
  assert.equal(legacyDetail.staff.some(item => item.staffId === inactiveStaffId), false)
  assert.ok(legacyDetail.staff.every(item => item.creditedMinutes === 0))
  const legacyCorrection = legacyDetail.staff.map(item => ({ staffId: item.staffId, eligibilityState: item.recommendedEligibility === 'requires_review' ? 'eligible' as const : item.recommendedEligibility, participationState: item.recommendedEligibility === 'eligible' || item.recommendedEligibility === 'requires_review' ? 'did_not_participate' as const : 'not_applicable' as const, evidenceNote: item.recommendedEligibility === 'requires_review' ? 'Manager reviewed legacy attendance.' : '' }))
  const correctedLegacy = await service.updateParticipants(legacySessionId, { correctionReason: 'Rebuilt missing legacy attendance cards.', staff: legacyCorrection }, principal)
  assert.equal(correctedLegacy.completion?.revisionNumber, 2)
  assert.equal(correctedLegacy.staff.length, initial.staff.length)
  assert.equal((await db.query<any>('select count(*)::int count from training_session_staff_evidence where completion_evidence_id=$1', [legacyCompletionId])).rows[0].count, 0)
  assert.equal((await db.query<any>('select count(*)::int count from training_session_staff_evidence where completion_evidence_id=$1', [correctedLegacy.completion!.id])).rows[0].count, initial.staff.length)
  const secondSessionId = randomUUID()
  await repository.save({ id: secondSessionId, title: 'R2 isolated second confirmed session', category, date: '2026-09-11', time: '17:00', startTime: '17:00', endTime: '17:45', trainer: 'Isolated Manager', location: 'Andalucía', status: planned, notes: '', active: true, attendees: [], source: 'manual' }, 'Isolated R2 Test')
  const secondInitial = await service.detail(secondSessionId)
  const secondDecisions: TrainingCompletionInput['staff'] = secondInitial.staff.map(item => { const eligibilityState: TrainingEligibilityState = item.staffId === participatingStaffId ? 'eligible' : item.recommendedEligibility === 'requires_review' ? 'excluded_off' : item.recommendedEligibility; return { staffId: item.staffId, eligibilityState, participationState: item.staffId === participatingStaffId ? 'participated' : eligibilityState === 'eligible' ? 'did_not_participate' : 'not_applicable', evidenceNote: item.recommendedEligibility === 'requires_review' ? 'Manager resolved isolated eligibility.' : '' } })
  await service.confirm(secondSessionId, { actualDurationMinutes: 45, staff: secondDecisions }, principal)
  const multipleSessionHistory = await repository.staffHistory(participatingStaffId)
  assert.equal(multipleSessionHistory.length, (correctedStaff.find(item => item.staffId === participatingStaffId)?.participationState === 'participated' ? 1 : 0) + 1)
  const multipleSessionPerformance = await service.performance('2026-09')
  const multipleSessionCoverage = multipleSessionPerformance.staffCoverage.find(item => item.staffId === participatingStaffId)
  assert.deepEqual({ sessions: multipleSessionCoverage?.sessionsAttended, creditedMinutes: multipleSessionCoverage?.creditedMinutes }, { sessions: multipleSessionHistory.length, creditedMinutes: multipleSessionHistory.reduce((total, item) => total + item.creditedMinutes, 0) })
  const supersededReviewId = randomUUID()
  const currentReviewId = randomUUID()
  const draftReviewId = randomUUID()
  await db.query(`insert into staff_membership_baseline_reviews(id,outlet_scope_id,baseline_month,status,revision_number,review_type,is_current_revision,is_authoritative,approved_at,approved_by,created_by,updated_by)
    values($1,$2,'2026-12','superseded',1,'initial',false,false,now(),'Synthetic Test','Synthetic Test','Synthetic Test'),
          ($3,$2,'2026-12','approved',2,'correction',true,true,now(),'Synthetic Test','Synthetic Test','Synthetic Test'),
          ($4,$2,'2026-12','correction_in_review',3,'correction',false,false,null,null,'Synthetic Test','Synthetic Test')`, [supersededReviewId, ANDALUCIA_SCOPE_ID, currentReviewId, draftReviewId])
  const decemberCurrentStaffIds: string[] = []
  const decemberSupersededStaffIds: string[] = []
  for (let index = 6; index <= 13; index += 1) {
    const staffId = randomUUID()
    await db.query("insert into staff(id,staff_number,full_name,position_key,employment_status_key,join_date) values($1,$2,$3,'waiter','active','2026-12-01')", [staffId, `TS${index}`, `Training Service ${index}`])
    if (index <= 11) decemberCurrentStaffIds.push(staffId)
    else decemberSupersededStaffIds.push(staffId)
  }
  for (const [index, staffId] of decemberCurrentStaffIds.entries()) {
    if (index === 0) {
      await db.query("insert into staff_membership_history(id,staff_id,outlet_scope_id,membership_dimension,effective_from,effective_to,source,reason,review_status,reviewed_at,reviewed_by,baseline_revision_id,is_current_baseline,created_by,updated_by) values($1,$2,$3,'regular_outlet','2026-12-01','2026-12-15','baseline_manager_review','Current December fixture','approved',now(),'Synthetic Test',$4,true,'Synthetic Test','Synthetic Test'),($5,$2,$3,'regular_outlet','2026-12-16','2026-12-31','baseline_manager_review','Current December fixture','approved',now(),'Synthetic Test',$4,true,'Synthetic Test','Synthetic Test')", [randomUUID(), staffId, ANDALUCIA_SCOPE_ID, currentReviewId, randomUUID()])
    } else {
      await db.query("insert into staff_membership_history(id,staff_id,outlet_scope_id,membership_dimension,effective_from,effective_to,source,reason,review_status,reviewed_at,reviewed_by,baseline_revision_id,is_current_baseline,created_by,updated_by) values($1,$2,$3,'regular_outlet','2026-12-01','2026-12-31','baseline_manager_review','Current December fixture','approved',now(),'Synthetic Test',$4,true,'Synthetic Test','Synthetic Test')", [randomUUID(), staffId, ANDALUCIA_SCOPE_ID, currentReviewId])
    }
  }
  for (const staffId of decemberSupersededStaffIds) await db.query("insert into staff_membership_history(id,staff_id,outlet_scope_id,membership_dimension,effective_from,effective_to,source,reason,review_status,reviewed_at,reviewed_by,baseline_revision_id,is_current_baseline,created_by,updated_by) values($1,$2,$3,'regular_outlet','2026-12-01','2026-12-31','baseline_manager_review','Superseded December fixture','approved',now(),'Synthetic Test',$4,false,'Synthetic Test','Synthetic Test')", [randomUUID(), staffId, ANDALUCIA_SCOPE_ID, supersededReviewId])
  const decemberSessionId = randomUUID()
  await repository.save({ id: decemberSessionId, title: 'R2 current December membership', category, date: '2026-12-10', time: '17:00', startTime: '17:00', endTime: '17:30', trainer: 'Isolated Manager', location: 'Andalucía', status: planned, notes: '', active: true, attendees: [], source: 'manual' }, 'Isolated R2 Test')
  const decemberDetail = await service.detail(decemberSessionId)
  const decemberPerformance = await service.performance('2026-12')
  assert.equal((await db.query<any>("select count(*)::int count from staff where employment_status_key='active' and join_date<='2026-12-31'")).rows[0].count, 12)
  assert.equal(decemberDetail.staff.length, 10)
  assert.equal(decemberPerformance.eligibleHeadcount, 10)
  assert.equal(decemberPerformance.staffCoverage.length, 10)
  assert.equal(new Set(decemberPerformance.staffCoverage.map(item => item.staffId)).size, 10)
  assert.equal(decemberSupersededStaffIds.some(staffId => decemberDetail.staff.some(item => item.staffId === staffId)), false)
  assert.equal(decemberSupersededStaffIds.some(staffId => decemberPerformance.staffCoverage.some(item => item.staffId === staffId)), false)
  await db.close()
  console.log(JSON.stringify({ status: 'PASS', isolated: true, staffCandidates: initial.staff.length, inactiveStaffExcluded: true, offExcluded: 1, annualLeaveExcluded: 1, managerReviewResolved: 1, participantCreditCapMinutes: completed.completion?.creditedMinutesPerParticipant, creditedMinutes: completed.completion?.creditedMinutes, performanceHours: performance.trainingHours, hoursPerHead: performance.hoursPerHead, staffCovered: performance.staffCovered, decemberActiveStaff: 12, decemberCurrentApprovedMembers: decemberPerformance.eligibleHeadcount, decemberSupersededMembersExcluded: decemberSupersededStaffIds.length, decemberDuplicateIdentityCountedOnce: true, unconfirmedCredit: 0, cancelledCredit: 0, authenticatedCompletionActor: completionIdentity.confirmed_by_name_snapshot, auditActions: audit }, null, 2))
} finally {
  await fixture.cleanup()
}
