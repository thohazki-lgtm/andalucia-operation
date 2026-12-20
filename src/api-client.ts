export type ApiErrorCategory = 'validation' | 'authentication' | 'permission' | 'conflict' | 'throttling' | 'service' | 'network' | 'timeout' | 'cancelled' | 'outcome_unknown' | 'unexpected'

export const apiSessionExpiredEvent = 'andalucia:session-expired'

type SafeErrorPayload = { code?: unknown; message?: unknown }

export type ApiRequestPolicy = {
  timeoutMs?: number
  maxReadRetries?: number
  retryDelaysMs?: number[]
}

const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,79}$/
const RETRYABLE_READ_STATUS = new Set([429, 502, 503, 504])
const DEFAULT_READ_TIMEOUT_MS = 15_000
const DEFAULT_WRITE_TIMEOUT_MS = 20_000
const DEFAULT_MAX_READ_RETRIES = 2
const MAX_AUTOMATIC_RETRY_AFTER_MS = 5_000

export class ApiError extends Error {
  readonly name = 'ApiError'
  constructor(message: string, public readonly details: {
    status?: number
    code?: string
    category: ApiErrorCategory
    retriable: boolean
    method: string
    outcomeUnknown?: boolean
    retryAfterMs?: number
    cause?: unknown
  }) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause })
  }

  get status() { return this.details.status }
  get code() { return this.details.code }
  get category() { return this.details.category }
  get retriable() { return this.details.retriable }
  get outcomeUnknown() { return this.details.outcomeUnknown === true }
  get retryAfterMs() { return this.details.retryAfterMs }
}

const methodOf = (init?: RequestInit) => (init?.method || 'GET').toUpperCase()
const isReadMethod = (method: string) => method === 'GET' || method === 'HEAD'
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false

function retryAfterMs(response: Response) {
  const raw = response.headers.get('Retry-After')?.trim()
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000)
  const timestamp = Date.parse(raw)
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : undefined
}

function categoryForStatus(status: number): ApiErrorCategory {
  if (status === 400 || status === 422) return 'validation'
  if (status === 401) return 'authentication'
  if (status === 403) return 'permission'
  if (status === 409) return 'conflict'
  if (status === 429) return 'throttling'
  if (status >= 500) return 'service'
  return 'unexpected'
}

function safeCode(payload: SafeErrorPayload) {
  return typeof payload.code === 'string' && SAFE_CODE.test(payload.code) ? payload.code : undefined
}

function safeBackendMessage(payload: SafeErrorPayload, status: number) {
  if (status >= 500) return undefined
  if (typeof payload.message !== 'string') return undefined
  const value = payload.message.trim()
  return value && value.length <= 500 ? value : undefined
}

function httpMessage(status: number, category: ApiErrorCategory, payload: SafeErrorPayload, code?: string, retryMs?: number) {
  const backend = safeBackendMessage(payload, status)
  if (status === 401 && code === 'UNAUTHORIZED') return 'Your Andalucía session has expired. Sign in again to continue; unsaved entries remain on this screen.'
  if (backend) return backend
  if (category === 'validation') return 'Some information is incomplete or invalid. Review the highlighted details and try again.'
  if (category === 'authentication') return 'Authentication is required. Sign in again to continue.'
  if (category === 'permission') return 'Your account is not permitted to complete this action.'
  if (category === 'conflict') return 'This information changed before your request was completed. Refresh and review the latest version.'
  if (category === 'throttling') return retryMs ? `Too many requests were received. Try again in ${Math.max(1, Math.ceil(retryMs / 1_000))} seconds.` : 'Too many requests were received. Wait briefly, then try again.'
  if (category === 'service') return 'The Andalucía service is temporarily unavailable. Your information on this screen has been preserved.'
  return `The request could not be completed (HTTP ${status}).`
}

function dispatchSessionExpired(code?: string) {
  if (code !== 'UNAUTHORIZED' || typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(apiSessionExpiredEvent, { detail: { code } }))
}

async function responseError(response: Response, method: string) {
  let payload: SafeErrorPayload = {}
  try { payload = await response.clone().json() as SafeErrorPayload } catch { /* Non-JSON errors are classified by status. */ }
  const code = safeCode(payload)
  const category = categoryForStatus(response.status)
  const retryMs = retryAfterMs(response)
  const retriable = isReadMethod(method) && RETRYABLE_READ_STATUS.has(response.status) && (retryMs === undefined || retryMs <= MAX_AUTOMATIC_RETRY_AFTER_MS)
  dispatchSessionExpired(code)
  return new ApiError(httpMessage(response.status, category, payload, code, retryMs), {
    status: response.status,
    code,
    category,
    retriable,
    method,
    retryAfterMs: retryMs,
  })
}

function transportError(error: unknown, method: string, timedOut: boolean, externallyCancelled: boolean) {
  if (externallyCancelled) return new ApiError('The request was cancelled.', { category: 'cancelled', retriable: false, method, cause: error })
  const read = isReadMethod(method)
  if (timedOut) {
    if (!read) return new ApiError('The connection timed out after submission. The outcome is unknown; verify the latest record before trying again.', { category: 'outcome_unknown', retriable: false, method, outcomeUnknown: true, cause: error })
    return new ApiError('The Andalucía service took too long to respond. Check your connection and try again.', { category: 'timeout', retriable: true, method, cause: error })
  }
  if (!read) return new ApiError('The connection was interrupted after submission. The outcome is unknown; verify the latest record before trying again.', { category: 'outcome_unknown', retriable: false, method, outcomeUnknown: true, cause: error })
  return new ApiError(online() ? 'The connection to Andalucía was interrupted. Check your connection and try again.' : 'This device appears to be offline. Reconnect, then try again.', { category: 'network', retriable: true, method, cause: error })
}

function wait(ms: number, signal?: AbortSignal | null) {
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timer)
      reject(signal?.reason || new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted)
      resolve()
    }, ms)
    signal?.addEventListener('abort', aborted, { once: true })
  })
}

function retryDelay(attempt: number, retryMs: number | undefined, policy: ApiRequestPolicy) {
  if (retryMs !== undefined) return retryMs
  if (policy.retryDelaysMs?.[attempt] !== undefined) return Math.max(0, policy.retryDelaysMs[attempt])
  const base = 180 * (2 ** attempt)
  return base + Math.floor(Math.random() * 120)
}

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}, policy: ApiRequestPolicy = {}) {
  const method = methodOf(init)
  const read = isReadMethod(method)
  const maxRetries = read ? Math.max(0, Math.min(DEFAULT_MAX_READ_RETRIES, policy.maxReadRetries ?? DEFAULT_MAX_READ_RETRIES)) : 0
  const timeoutMs = Math.max(1, policy.timeoutMs ?? (read ? DEFAULT_READ_TIMEOUT_MS : DEFAULT_WRITE_TIMEOUT_MS))
  const deadline = Date.now() + timeoutMs
  let lastError: ApiError | undefined

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (init.signal?.aborted) throw transportError(init.signal.reason, method, false, true)
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) throw transportError(new DOMException('Request deadline exceeded', 'TimeoutError'), method, true, false)
    const controller = new AbortController()
    let timedOut = false
    const externalAbort = () => controller.abort(init.signal?.reason)
    init.signal?.addEventListener('abort', externalAbort, { once: true })
    const timer = setTimeout(() => { timedOut = true; controller.abort(new DOMException('Request deadline exceeded', 'TimeoutError')) }, remainingMs)
    try {
      const response = await fetch(input, { ...init, signal: controller.signal })
      if (response.ok) return response
      lastError = await responseError(response, method)
    } catch (error) {
      if (error instanceof ApiError) lastError = error
      else lastError = transportError(error, method, timedOut, init.signal?.aborted === true)
    } finally {
      clearTimeout(timer)
      init.signal?.removeEventListener('abort', externalAbort)
    }
    if (!lastError.retriable || attempt >= maxRetries) throw lastError
    const delayMs = retryDelay(attempt, lastError.retryAfterMs, policy)
    if (Date.now() + delayMs >= deadline) throw transportError(new DOMException('Request deadline exceeded', 'TimeoutError'), method, true, false)
    try { await wait(delayMs, init.signal) }
    catch (error) { throw transportError(error, method, false, true) }
  }
  throw lastError || new ApiError('The request could not be completed.', { category: 'unexpected', retriable: false, method })
}

export async function apiRequest<T>(path: string, init: RequestInit = {}, policy?: ApiRequestPolicy): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const response = await apiFetch(path, { ...init, headers }, policy)
  if (response.status === 204) return undefined as T
  const payload = await response.text()
  return (payload ? JSON.parse(payload) : undefined) as T
}
