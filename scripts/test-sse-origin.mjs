import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHub } from '../lib/hub.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-sse-origin-'))
const routes = new Map()
const hub = createHub({ ctx: { webServer: { register(route) { routes.set(route.path, route.handler); return () => {} } } }, dataDir: dir })
function response() {
  return { status: 0, headers: null, body: '', writeHead(status, headers) { this.status = status; this.headers = headers }, write(chunk) { this.body += chunk; return true }, end(chunk = '') { this.body += chunk }, on() {}, writableEnded: false, destroyed: false, writableLength: 0 }
}
try {
  const handler = routes.get('/dsh-remote-ssh/events')
  assert.equal(typeof handler, 'function')
  const rejected = response()
  handler({ method: 'GET', headers: { host: 'localhost:1234', origin: 'https://evil.example' }, on() {} }, rejected)
  assert.equal(rejected.status, 403)
  const crossSite = response()
  handler({ method: 'GET', headers: { host: 'localhost:1234', 'sec-fetch-site': 'cross-site' }, on() {} }, crossSite)
  assert.equal(crossSite.status, 403)
  assert.equal(hub.streamCount(), 0)
  const same = response()
  handler({ method: 'GET', headers: { host: 'localhost:1234', origin: 'http://localhost:1234' }, on() {} }, same)
  assert.equal(same.status, 200)
  assert.equal(hub.streamCount(), 1)
  const native = response()
  handler({ method: 'GET', headers: { host: 'localhost:1234' }, on() {} }, native)
  assert.equal(native.status, 200)
  assert.equal(hub.streamCount(), 2)
  console.log('SSE origin and compatibility tests passed')
} finally {
  hub.dispose()
  assert.ok(dir.startsWith(join(tmpdir(), 'dsh-sse-origin-')))
  rmSync(dir, { recursive: true, force: true })
}
