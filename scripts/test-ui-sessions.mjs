import assert from 'node:assert/strict'
import { createUiSessions } from '../lib/ui-sessions.js'

let seq = 0
let disposePool
const events = []
const hub = {
  newId: () => 'session-' + ++seq,
  onDispose(fn) { disposePool = fn },
  emit(event) { events.push(event) },
  fail(code, message) { return Object.assign(new Error(message), { code }) }
}
const instances = []
const dropped = []
const pool = createUiSessions(hub, { system: { drop: value => dropped.push(value.connectionId) } }, localHub => {
  let closed = false
  localHub.onDispose(() => { closed = true })
  const instance = {
    connect(serverId) { localHub.emit({ type: 'ssh', serverId }); return { status: 'connecting' } },
    disconnect() { closed = true },
    getState() { return { status: closed ? 'disconnected' : 'connected' } },
    listPendingHostkeys() { return [] },
    listPendingAuths() { return [] },
    isClosed() { return closed }
  }
  instances.push(instance)
  return instance
})
const a = pool.create('server')
const b = pool.create('server')
assert.notEqual(a.connectionId, b.connectionId)
assert.equal(events[0].connectionId, a.connectionId)
assert.equal(events[1].connectionId, b.connectionId)
assert.equal(pool.list().length, 2)
pool.close(a.connectionId)
assert.equal(instances[0].isClosed(), true)
assert.deepEqual(dropped, [a.connectionId])
assert.equal(instances[1].isClosed(), false)
assert.throws(() => pool.get(a.connectionId), /不存在/)
assert.equal(pool.get(b.connectionId).serverId, 'server')
disposePool()
assert.equal(instances[1].isClosed(), true)
assert.equal(pool.list().length, 0)
console.log('UI SSH session pool tests passed')
