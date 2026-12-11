import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pendingMap, updatePending } from '../src/client/pending-requests.js'

const ui = { serverId: 'one', pending: { sha256: 'ui' } }
const ai = { serverId: 'one', scope: 'ai', pending: { sha256: 'ai' } }
let pending = pendingMap([ui, ai])
assert.equal(Object.keys(pending).length, 2)
pending = updatePending(pending, ui, false)
assert.equal(pending['ai:one'], ai)
const auth = { serverId: 'one', scope: 'ai', requestId: 'new' }
pending = updatePending(pending, auth, true)
pending = updatePending(pending, { ...auth, requestId: 'old' }, false)
assert.equal(pending['ai:one'], auth)

const app = readFileSync(new URL('../src/client/app.js', import.meta.url), 'utf8')
assert.doesNotMatch(app, /autoConnectRef|connectNow\(/)
assert.match(app, /选择服务器只切换视图/)
console.log('SSH isolation UI tests passed')
