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
  const result = await execInteractiveShell({ client, command: 'irrelevant', timeoutMs: 5000, maxOutput: 8, serverId: 'test', fail })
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
console.log('SSH shell framing, truncation and cancellation tests passed')
