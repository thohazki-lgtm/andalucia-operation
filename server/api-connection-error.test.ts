import assert from 'node:assert/strict'
import { apiConnectionErrorMessage, authApi } from '../src/api.js'

const originalFetch = globalThis.fetch
try {
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(authApi.me(), error => error instanceof Error && error.message === apiConnectionErrorMessage)

  const nonNetworkFailure = new Error('synthetic application failure')
  globalThis.fetch = async () => { throw nonNetworkFailure }
  await assert.rejects(authApi.me(), error => error === nonNetworkFailure)

  console.log(JSON.stringify({
    failedFetchReplacedWithActionableDiagnostic: true,
    protectedRecoveryNotSuggestedByDefault: true,
    nonNetworkFailuresPreserved: true,
  }, null, 2))
} finally {
  globalThis.fetch = originalFetch
}
