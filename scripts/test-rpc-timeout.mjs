import assert from 'node:assert/strict'
import { rpc } from '../src/client/api.js'

const originalFetch = globalThis.fetch
try {
  globalThis.fetch = async (_url, options) => ({ status: 200, json: () => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
  }) })
  await assert.rejects(rpc('serial.read', {}, { timeoutMs: 5 }), error => error.code === 'TIMEOUT')
  const abort = new AbortController()
  const pending = rpc('serial.read', {}, { signal: abort.signal, timeoutMs: 1000 })
  await Promise.resolve()
  abort.abort()
  await assert.rejects(pending, error => error.code === 'ABORTED')
  globalThis.fetch = async () => ({ status: 200, json: async () => { throw new SyntaxError('bad JSON') } })
  await assert.rejects(rpc('serial.read', {}, { timeoutMs: 1000 }), error => error.code === 'BAD_RESPONSE')
  console.log('RPC response-body timeout and cancellation tests passed')
} finally { globalThis.fetch = originalFetch }
