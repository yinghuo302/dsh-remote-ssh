import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execInteractiveShell } from '../lib/ssh-shell-exec.js'

const fail = (code, message) => Object.assign(new Error(message), { code })
let channel
const client = { shell(_pty, callback) {
  channel = new EventEmitter()
  channel.stderr = new EventEmitter()
  channel.close = () => { channel.closed = true; channel.emit('close') }
  channel.write = payload => {
    const nonce = /DSH_([a-f0-9]{32})_BEGIN/.exec(payload)[1]
    const output = Buffer.from(`banner\x1eDSH_${nonce}_BEGIN\x1f中文abcdefgh\x1eDSH_${nonce}_END:7\x1f`)
    for (const byte of output) channel.emit('data', Buffer.from([byte]))
  }
  callback(null, channel)
} }
const keepAlive = setInterval(() => {}, 100)
try {
  const result = await execInteractiveShell({ client, command: 'irrelevant', wakePty: true, timeoutMs: 5000, maxOutput: 8, serverId: 'test', fail })
  assert.equal(result.code, 7)
  assert.equal(result.stdout, '中文ab')
  assert.equal(result.truncated, true)
  assert.equal(result.outputIncomplete, true)
  assert.equal(channel.closed, true)
} finally { clearInterval(keepAlive) }

let late
let wrote = false
const controller = new AbortController()
const waiting = execInteractiveShell({ client: { shell(_pty, callback) { late = callback } }, command: 'x', signal: controller.signal, timeoutMs: 1000, maxOutput: 100, serverId: 'test', fail })
controller.abort()
await assert.rejects(waiting, error => error.code === 'ssh/aborted')
const abandoned = { close() { this.closed = true }, write() { wrote = true } }
late(null, abandoned)
assert.equal(abandoned.closed, true)
assert.equal(wrote, false)
const controller2 = new AbortController()
let active
const activeWait = execInteractiveShell({ client: { shell(_options, callback) {
  active = new EventEmitter()
  active.stderr = new EventEmitter()
  active.write = () => {}
  active.close = () => active.emit('close')
  callback(null, active)
} }, command: 'x', signal: controller2.signal, timeoutMs: 1000, maxOutput: 100, serverId: 'test', fail })
controller2.abort()
await assert.rejects(activeWait, error => error.code === 'ssh/aborted')

const writes = []
let wakeChannel
const wakeClient = { shell(options, callback) {
  assert.ok(options && options.term)
  wakeChannel = new EventEmitter()
  wakeChannel.stderr = new EventEmitter()
  wakeChannel.close = () => wakeChannel.emit('close')
  wakeChannel.write = value => {
    writes.push(value)
    if (value === '\r') return
    const nonce = /DSH_([a-f0-9]{32})_BEGIN/.exec(value)[1]
    wakeChannel.emit('data', Buffer.from(`\x1eDSH_${nonce}_BEGIN\x1fREADY\x1eDSH_${nonce}_END:0\x1f`))
    wakeChannel.emit('close')
  }
  callback(null, wakeChannel)
} }
const guard = setInterval(() => {}, 100)
try {
  const result = await execInteractiveShell({ client: wakeClient, command: 'echo READY', usePty: true, wakePty: true, timeoutMs: 5000, maxOutput: 100, serverId: 'test', fail })
  assert.equal(result.stdout, 'READY')
  assert.equal(writes.length, 2)
  assert.equal(writes[0], '\r')
} finally { clearInterval(guard) }
const abortedWrites = []
const wakeAbort = new AbortController()
const wakePending = execInteractiveShell({ client: { shell(_options, callback) {
  const stream = new EventEmitter()
  stream.stderr = new EventEmitter()
  stream.close = () => stream.emit('close')
  stream.write = value => abortedWrites.push(value)
  callback(null, stream)
} }, command: 'echo READY', usePty: true, wakePty: true, signal: wakeAbort.signal, timeoutMs: 5000, maxOutput: 100, serverId: 'test', fail })
wakeAbort.abort()
await assert.rejects(wakePending, error => error.code === 'ssh/aborted')
assert.deepEqual(abortedWrites, ['\r'], 'cancel during wake must not send the command')

let delayedOpen, allowed = true
const guardedWrites = []
const guardedWait = execInteractiveShell({ client: { shell(_options, callback) { delayedOpen = callback } }, command: 'danger', usePty: true, wakePty: true, stillAuthorized: () => allowed, timeoutMs: 5000, maxOutput: 100, serverId: 'test', fail })
allowed = false
const guardedChannel = new EventEmitter()
guardedChannel.stderr = new EventEmitter()
guardedChannel.write = value => guardedWrites.push(value)
guardedChannel.close = () => guardedChannel.emit('close')
delayedOpen(null, guardedChannel)
await assert.rejects(guardedWait, error => error.code === 'ssh/config-changed')
assert.deepEqual(guardedWrites, [], 'revocation before channel open prevents even the wake')

allowed = true
const duringWrites = []
const duringWait = execInteractiveShell({ client: { shell(_options, callback) {
  const stream = new EventEmitter()
  stream.stderr = new EventEmitter()
  stream.close = () => stream.emit('close')
  stream.write = value => duringWrites.push(value)
  callback(null, stream)
} }, command: 'danger', usePty: true, wakePty: true, stillAuthorized: () => allowed, timeoutMs: 5000, maxOutput: 100, serverId: 'test', fail })
allowed = false
const duringGuard = setInterval(() => {}, 100)
try { await assert.rejects(duringWait, error => error.code === 'ssh/config-changed' && error.message.includes('回车可能已发送')) } finally { clearInterval(duringGuard) }
assert.deepEqual(duringWrites, ['\r'], 'revocation during wake prevents sending the command')
console.log('SSH shell framing, truncation and cancellation tests passed')
