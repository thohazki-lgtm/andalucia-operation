import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ApiError, apiFetch, apiRequest, apiSessionExpiredEvent } from '../src/api-client.js'
import { resolveReauthenticationTransition } from '../src/auth.js'

const originalFetch = globalThis.fetch
const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
const json = (status: number, body: object = {}, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const expectApiError = async (operation: Promise<unknown>, check: (error: ApiError) => void) => assert.rejects(operation, error => {
  assert(error instanceof ApiError)
  check(error)
  return true
})

try {
  const statusCategories = new Map<number, ApiError['category']>([
    [400, 'validation'], [401, 'authentication'], [403, 'permission'], [409, 'conflict'],
    [429, 'throttling'], [500, 'service'], [502, 'service'], [503, 'service'], [504, 'service'],
  ])
  for (const [status, category] of statusCategories) {
    globalThis.fetch = async () => json(status, { code: `SAFE_${status}`, message: `Safe ${status} message` }, status === 429 ? { 'Retry-After': '10' } : {})
    await expectApiError(apiRequest('/api/test', {}, { maxReadRetries: 0 }), error => {
      assert.equal(error.status, status)
      assert.equal(error.code, `SAFE_${status}`)
      assert.equal(error.category, category)
      assert.equal(error.details.method, 'GET')
    })
  }

  globalThis.fetch = async () => json(500, { code: 'unsafe code', message: 'Guest private details must not escape' })
  await expectApiError(apiRequest('/api/test', {}, { maxReadRetries: 0 }), error => {
    assert.equal(error.code, undefined)
    assert.equal(error.message.includes('Guest private details'), false)
  })

  let attempts = 0
  globalThis.fetch = async () => {
    attempts += 1
    if (attempts < 3) throw new TypeError(attempts === 1 ? 'getaddrinfo ENOTFOUND' : 'ECONNRESET')
    return json(200, { ok: true })
  }
  assert.deepEqual(await apiRequest('/api/test', {}, { retryDelaysMs: [0, 0] }), { ok: true })
  assert.equal(attempts, 3, 'GET must make no more than two retry attempts.')

  attempts = 0
  globalThis.fetch = async () => {
    attempts += 1
    if (attempts === 1) throw new TypeError('ECONNRESET')
    return new Response(null, { status: 200 })
  }
  assert.equal((await apiFetch('/api/test', { method: 'HEAD' }, { retryDelaysMs: [0] })).status, 200)
  assert.equal(attempts, 2, 'HEAD is eligible for the same bounded read retry policy.')

  attempts = 0
  globalThis.fetch = async () => { attempts += 1; return json(503) }
  await expectApiError(apiRequest('/api/test', {}, { retryDelaysMs: [0, 0] }), error => assert.equal(error.category, 'service'))
  assert.equal(attempts, 3, 'Persistent GET failure must stop after the bounded retry limit.')

  attempts = 0
  globalThis.fetch = async () => { attempts += 1; return attempts === 1 ? json(429, {}, { 'Retry-After': '0' }) : json(200, { ok: true }) }
  assert.deepEqual(await apiRequest('/api/test', {}, { retryDelaysMs: [0, 0] }), { ok: true })
  assert.equal(attempts, 2, 'An eligible short Retry-After response may retry once.')

  attempts = 0
  globalThis.fetch = async () => { attempts += 1; return json(429, {}, { 'Retry-After': '10' }) }
  await expectApiError(apiRequest('/api/test', {}, { retryDelaysMs: [0, 0] }), error => {
    assert.equal(error.retriable, false)
    assert.equal(error.retryAfterMs, 10_000)
  })
  assert.equal(attempts, 1, 'A long Retry-After must be returned to the user instead of delaying automatically.')

  globalThis.fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }))
  await expectApiError(apiRequest('/api/test', {}, { timeoutMs: 15, maxReadRetries: 0 }), error => {
    assert.equal(error.category, 'timeout')
    assert.equal(error.retriable, true)
  })

  const cancellation = new AbortController()
  cancellation.abort(new DOMException('Cancelled by test', 'AbortError'))
  attempts = 0
  globalThis.fetch = async () => { attempts += 1; return json(200) }
  await expectApiError(apiFetch('/api/test', { signal: cancellation.signal }), error => assert.equal(error.category, 'cancelled'))
  assert.equal(attempts, 0, 'A cancelled request must not reach fetch.')

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    attempts = 0
    globalThis.fetch = async () => { attempts += 1; return json(503) }
    await expectApiError(apiRequest('/api/test', { method, body: '{}' }, { retryDelaysMs: [0, 0] }), error => {
      assert.equal(error.retriable, false)
      assert.equal(error.details.method, method)
    })
    assert.equal(attempts, 1, `${method} must never be automatically repeated.`)
  }

  attempts = 0
  globalThis.fetch = async () => { attempts += 1; throw new TypeError('Response connection closed after write') }
  await expectApiError(apiRequest('/api/bookings', { method: 'POST', body: '{"guest":"Sensitive test guest"}' }), error => {
    assert.equal(error.category, 'outcome_unknown')
    assert.equal(error.outcomeUnknown, true)
    assert.match(error.message, /outcome is unknown/i)
    assert.equal(error.message.includes('Sensitive test guest'), false)
  })
  assert.equal(attempts, 1, 'A lost mutation response must not repeat the write.')

  attempts = 0
  globalThis.fetch = async (_input, init) => {
    attempts += 1
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }))
  }
  await expectApiError(apiRequest('/api/bookings', { method: 'POST', body: '{"guest":"Sensitive timeout guest"}' }, { timeoutMs: 15 }), error => {
    assert.equal(error.category, 'outcome_unknown')
    assert.equal(error.outcomeUnknown, true)
    assert.equal(error.message.includes('Sensitive timeout guest'), false)
  })
  assert.equal(attempts, 1, 'A timed-out mutation must not repeat the write.')

  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } })
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  await expectApiError(apiRequest('/api/test', {}, { maxReadRetries: 0 }), error => {
    assert.equal(error.category, 'network')
    assert.match(error.message, /offline/i)
  })

  const eventTarget = new EventTarget()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: eventTarget })
  let expiredEvents = 0
  eventTarget.addEventListener(apiSessionExpiredEvent, () => { expiredEvents += 1 })
  globalThis.fetch = async () => json(401, { code: 'UNAUTHORIZED', message: 'Authentication is required.' })
  await expectApiError(apiRequest('/api/secure', {}, { maxReadRetries: 0 }), error => {
    assert.equal(error.category, 'authentication')
    assert.match(error.message, /session has expired/i)
  })
  assert.equal(expiredEvents, 1)
  globalThis.fetch = async () => json(401, { code: 'INVALID_LOGIN', message: 'Invalid username/email or password.' })
  await expectApiError(apiRequest('/api/auth/login', { method: 'POST', body: '{}' }), error => assert.equal(error.code, 'INVALID_LOGIN'))
  assert.equal(expiredEvents, 1, 'Invalid credentials must not be treated as an expired authenticated session.')

  const managerId = '11111111-1111-4111-8111-111111111111'
  const staffId = '22222222-2222-4222-8222-222222222222'
  assert.deepEqual(resolveReauthenticationTransition(managerId, managerId, 7), { action: 'preserve', applicationSessionEpoch: 7 }, 'The exact same immutable user ID must preserve mounted drafts.')
  assert.deepEqual(resolveReauthenticationTransition(managerId, staffId, 7), { action: 'replace', applicationSessionEpoch: 8 }, 'A different user or role must receive a fresh mounted application tree.')
  assert.deepEqual(resolveReauthenticationTransition(managerId, '', 7), { action: 'reject', applicationSessionEpoch: 8 }, 'A missing authenticated user ID must fail closed and clear the old tree.')
  assert.deepEqual(resolveReauthenticationTransition('manager@example.test', 'manager@example.test', 7), { action: 'reject', applicationSessionEpoch: 8 }, 'Email or display identity must never substitute for the immutable application user ID.')

  const authSource = await readFile(new URL('../src/auth.tsx', import.meta.url), 'utf8')
  assert.match(authSource, /<Fragment key=\{`\$\{user\.userId\}:\$\{applicationSessionEpoch\}`\}>\{children\}<\/Fragment>/, 'The application tree must remount when the authenticated account changes.')
  assert.match(authSource, /SessionReauthentication onLogin=\{reauthenticate\}/, 'Expired sessions must use the identity-bound reauthentication path.')
  assert.doesNotMatch(authSource, /localStorage|sessionStorage/, 'Authentication recovery must not persist sensitive drafts in browser storage.')

  console.log(JSON.stringify({
    structuredStatusErrors: [...statusCategories.keys()],
    boundedReadAttempts: 3,
    mutationMethodsRepeated: 0,
    mutationResponseLoss: 'outcome_unknown',
    offlineAndTimeoutClassified: true,
    sessionExpiryEvent: true,
    sameUserDraftPreservation: true,
    crossAccountStateClearing: true,
    sensitivePayloadLogged: false,
  }, null, 2))
} finally {
  globalThis.fetch = originalFetch
  if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
  else delete (globalThis as { navigator?: unknown }).navigator
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor)
  else delete (globalThis as { window?: unknown }).window
}
