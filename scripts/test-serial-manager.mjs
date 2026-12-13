import assert from 'node:assert/strict'
import { createSerialManager, normalizeSerialOptions, install } from '../lib/serial.js'

const events = []
let next = 0
const hub = { fail: (code, message) => Object.assign(new Error(message), { code }), newId: () => 'serial_' + ++next, emit: event => events.push(event) }
const transports = []
let held
let releaseQuarantined
let simulateStuck = true
const backend = {
  list: async () => [{ path: 'COM3', label: 'COM3' }],
  open: async (options, handlers) => {
    if (options.path === 'COM9') await new Promise(resolve => { held = resolve })
    if (options.path === 'COM8' && simulateStuck) throw Object.assign(new Error('stuck'), { releaseAfter: new Promise(resolve => { releaseQuarantined = resolve }) })
    const transport = { options, handlers, writes: [], closed: false, async write(data) { this.writes.push(data.toString()) }, async close() { this.closed = true; handlers.onClose(null) } }
    transports.push(transport)
    return transport
  }
}
const manager = createSerialManager(hub, { platform: 'win32', backend, canonicalize: async path => path.toUpperCase() })
assert.equal(normalizeSerialOptions({ path: 'COM3' }, hub.fail).baudRate, 115200)
for (const invalid of [{ path: '' }, { path: 'COM3', baudRate: 0 }, { path: 'COM3', parity: 'bad' }, { path: 'COM3', rtscts: 'true' }]) assert.throws(() => normalizeSerialOptions(invalid, hub.fail))
assert.deepEqual((await manager.listPorts()).ports, [{ path: 'COM3', label: 'COM3' }])
const first = await manager.open({ path: 'com3' })
await assert.rejects(manager.open({ path: 'COM3' }), error => error.code === 'serial/busy')
const transport = transports[0]
transport.handlers.onData(Buffer.from('hel'))
transport.handlers.onData(Buffer.from('lo'))
await new Promise(resolve => setTimeout(resolve, 75))
const outputEvents = events.filter(event => event.type === 'serial-output')
assert.deepEqual(outputEvents, [{ type: 'serial-output', id: first.id, version: 2 }], 'nearby data arrivals should coalesce without sharing output bytes')
assert.deepEqual(manager.read({ id: first.id, cursor: 0 }), { id: first.id, data: Buffer.from('hello').toString('base64'), cursor: 5, endCursor: 5, dropped: false, more: false, dataVersion: 2 })
assert.equal((await manager.write({ id: first.id, data: Buffer.from('abc').toString('base64') })).bytes, 3)
assert.deepEqual(transport.writes, ['abc'])
await assert.rejects(manager.write({ id: first.id, data: 'not base64' }), error => error.code === 'input/invalid')
transport.handlers.onData(Buffer.alloc(512 * 1024 + 5, 65))
const after = manager.read({ id: first.id, cursor: 0, maxBytes: 8 })
assert.equal(after.dropped, true)
assert.equal(after.cursor, 18)
assert.equal(after.more, true)
transport.handlers.onClose(new Error('unplugged'))
assert.equal(manager.list().sessions[0].status, 'error')
assert.equal(manager.read({ id: first.id, cursor: after.cursor, maxBytes: 8 }).cursor, 26)
assert.equal((await manager.close({ id: first.id })).closed, true)
assert.equal((await manager.close({ id: first.id })).closed, false)
await new Promise(resolve => setTimeout(resolve, 75))
assert.equal(events.filter(event => event.type === 'serial-output').length, 1, 'closing cancels pending notifications')
const opening = manager.open({ path: 'COM9' })
const openingRejected = assert.rejects(opening, error => error.code === 'serial/closed')
while (!held) await new Promise(resolve => setTimeout(resolve, 1))
const pending = manager.list().sessions[0]
const closing = manager.close({ id: pending.id })
await assert.rejects(manager.open({ path: 'com9' }), error => error.code === 'serial/busy')
held()
await closing
await openingRejected
assert.equal(transports.at(-1).closed, true)
assert.equal(manager.list().sessions.length, 0)
await assert.rejects(manager.open({ path: 'COM8' }), /stuck/)
const quarantined = manager.list().sessions[0]
assert.equal(quarantined.status, 'error')
await assert.rejects(manager.open({ path: 'com8' }), error => error.code === 'serial/busy')
await assert.rejects(manager.close({ id: quarantined.id }), error => error.code === 'serial/close-failed')
simulateStuck = false
releaseQuarantined()
await new Promise(resolve => setImmediate(resolve))
const reopened = await manager.open({ path: 'COM8' })
await manager.close({ id: reopened.id })
await manager.close({ id: quarantined.id })
manager.dispose()
await assert.rejects(manager.open({ path: 'COM3' }), error => error.code === 'serial/closed')
let finishClose
const delayedBackend = { list: async () => [], open: async () => ({ write: async () => {}, close: () => new Promise(resolve => { finishClose = resolve }) }) }
const oldManager = createSerialManager(hub, { platform: 'win32', backend: delayedBackend, canonicalize: async path => path.toUpperCase() })
await oldManager.open({ path: 'COM7' })
oldManager.dispose()
while (!finishClose) await new Promise(resolve => setTimeout(resolve, 1))
const newManager = createSerialManager(hub, { platform: 'win32', backend, canonicalize: async path => path.toUpperCase() })
await assert.rejects(newManager.open({ path: 'COM7' }), error => error.code === 'serial/busy')
finishClose()
await new Promise(resolve => setImmediate(resolve))
const afterReload = await newManager.open({ path: 'COM7' })
await newManager.close({ id: afterReload.id })
newManager.dispose()
assert.ok(events.every(event => ['serial-state', 'serial-output'].includes(event.type) && !('data' in event)))
const endpoints = new Map()
const disposers = []
const services = {}
install({ ...hub, rpc: (name, fn) => endpoints.set(name, fn), onDispose: fn => disposers.push(fn) }, services)
assert.throws(() => endpoints.get('serial.sessions')({}, { headers: { host: 'localhost:1234' } }), error => error.code === 'fs/forbidden')
assert.throws(() => endpoints.get('serial.sessions')({}, { headers: { host: 'localhost:1234', origin: 'http://evil.example' } }), error => error.code === 'fs/forbidden')
const snapshot = endpoints.get('serial.sessions')({}, { headers: { host: 'localhost:1234', origin: 'http://localhost:1234' } })
assert.deepEqual(snapshot.sessions, [])
assert.ok(Number.isSafeInteger(snapshot.revision))
assert.equal(typeof snapshot.epoch, 'string')
assert.equal(snapshot.outputNotifications, 1)
disposers.forEach(fn => fn())
console.log('Serial manager lifecycle and bounded-buffer tests passed')
