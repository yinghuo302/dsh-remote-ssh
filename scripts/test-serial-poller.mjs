import assert from 'node:assert/strict'
import { createSerialPoller, serialIdleLimit } from '../src/client/serial-poller.js'

assert.equal(serialIdleLimit({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' }), 1000)
assert.equal(serialIdleLimit({ baudRate: 4000000, dataBits: 7, stopBits: 1, parity: 'none' }), 294)
assert.equal(serialIdleLimit({}), 250)
assert.equal(serialIdleLimit({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' }, 5000), 5000)
assert.equal(serialIdleLimit({ baudRate: 4000000, dataBits: 7, stopBits: 1, parity: 'none' }, 5000), 294)

const flush = () => new Promise(resolve => setImmediate(resolve))
function clock() {
  let id = 0
  let current = 0
  const tasks = new Map()
  return {
    schedule(fn, ms) { const key = ++id; tasks.set(key, { fn, ms }); return key },
    cancel(key) { tasks.delete(key) },
    get size() { return tasks.size },
    get delay() { return [...tasks.values()][0]?.ms },
    now() { return current },
    advance(ms) { current += ms },
    fire() { const [key, task] = tasks.entries().next().value; tasks.delete(key); current += task.ms; task.fn() }
  }
}
const time = clock()
const responses = [
  { data: '', more: false }, { data: '', more: false }, { data: '', more: false }, { data: '', more: false },
  { data: 'YQ==', more: false }, { data: 'Yg==', more: true }, { data: '', more: false }
]
let reads = 0
const seen = []
const poller = createSerialPoller({ read: async () => { reads++; return responses.shift() }, onResult: result => seen.push(result), onError: error => { throw error }, schedule: time.schedule, cancel: time.cancel })
poller.start()
await flush()
for (const delay of [500, 1000, 1000, 1000, 250, 0, 500]) {
  assert.equal(time.delay, delay)
  if (responses.length) { time.fire(); await flush() }
}
assert.equal(reads, 7)
assert.equal(seen[4].data, 'YQ==')
responses.push({ data: 'Yw==', more: false })
poller.wake()
assert.equal(time.size, 0, 'wake cancels the idle timer')
await flush()
assert.equal(reads, 8)
assert.equal(time.delay, 250)
poller.stop()
assert.equal(time.size, 0)

const notifyTime = clock()
let notifyReads = 0
let notifyResult = { data: '', more: false }
const notifyPoller = createSerialPoller({ read: async () => { notifyReads++; return notifyResult }, onResult() {}, onError() {}, maxIdleMs: () => 5000, schedule: notifyTime.schedule, cancel: notifyTime.cancel, now: notifyTime.now })
notifyPoller.start()
await flush()
for (const delay of [500, 1000, 2000, 4000]) { assert.equal(notifyTime.delay, delay); notifyTime.fire(); await flush() }
assert.equal(notifyTime.delay, 5000, 'notification-capable idle sessions back off to five seconds')
notifyTime.advance(300)
notifyResult = { data: 'YQ==', more: true }
notifyPoller.notify(1)
assert.equal(notifyTime.delay, 0, 'new output wakes a long-idle reader immediately')
notifyPoller.notify(1)
assert.equal(notifyTime.size, 1, 'notifications coalesce')
notifyTime.fire()
await flush()
assert.equal(notifyTime.delay, 0, 'backlog is drained immediately')
notifyPoller.notify(1)
assert.equal(notifyTime.delay, 0, 'a notification must not delay backlog draining')
notifyTime.fire()
await flush()
notifyPoller.stop()
assert.equal(notifyReads, 7)

const highSpeedTime = clock()
const highSpeed = createSerialPoller({ read: async () => ({ data: '', more: false }), onResult() {}, onError() {}, maxIdleMs: () => serialIdleLimit({ baudRate: 4000000, dataBits: 7, stopBits: 1 }), schedule: highSpeedTime.schedule, cancel: highSpeedTime.cancel })
highSpeed.start()
await flush()
assert.equal(highSpeedTime.delay, 294, 'high baud rates must use the shorter buffer-aware idle cap')
highSpeed.stop()
const highErrorTime = clock()
const highError = createSerialPoller({ read: async () => { throw new Error('timeout') }, onResult() {}, onError() {}, maxIdleMs: () => 294, schedule: highErrorTime.schedule, cancel: highErrorTime.cancel })
highError.start()
await flush()
assert.equal(highErrorTime.delay, 294, 'retry respects the high-baud buffer budget')
highError.stop()

const coveredTime = clock()
let finishCovered
const covered = createSerialPoller({ read: () => new Promise(resolve => { finishCovered = resolve }), onResult() {}, onError() {}, maxIdleMs: () => 5000, schedule: coveredTime.schedule, cancel: coveredTime.cancel, now: coveredTime.now })
covered.start()
covered.notify(5)
finishCovered({ data: '', more: false, cursor: 5, dataVersion: 5 })
await flush()
assert.equal(coveredTime.delay, 500, 'a completed read covering a notification must not trigger an extra immediate poll')
covered.stop()
const uncoveredTime = clock()
let finishUncovered
const uncovered = createSerialPoller({ read: () => new Promise(resolve => { finishUncovered = resolve }), onResult() {}, onError() {}, schedule: uncoveredTime.schedule, cancel: uncoveredTime.cancel, now: uncoveredTime.now })
uncovered.start()
uncovered.notify(6)
finishUncovered({ data: '', more: false, cursor: 5, dataVersion: 5 })
await flush()
assert.equal(uncoveredTime.delay, 250, 'notifications beyond the returned data version need a prompt follow-up')
uncovered.stop()

const pendingTime = clock()
let resolveRead
let pendingCalls = 0
const pending = createSerialPoller({ read: () => { pendingCalls++; return new Promise(resolve => { resolveRead = resolve }) }, onResult() {}, onError() {}, schedule: pendingTime.schedule, cancel: pendingTime.cancel })
pending.start()
pending.wake()
pending.wake()
assert.equal(pendingCalls, 1, 'a wake must not overlap an in-flight read')
resolveRead({ data: '', more: false })
await flush()
assert.equal(pendingTime.delay, 0, 'wake during an in-flight read schedules an immediate follow-up')
pendingTime.fire()
assert.equal(pendingCalls, 2)
pending.stop()
resolveRead({ data: 'bGF0ZQ==', more: false })
await flush()
assert.equal(pendingTime.size, 0, 'stopped pollers ignore late responses')

const errorTime = clock()
let errorCount = 0
const errors = createSerialPoller({ read: async () => { throw new Error('disconnected') }, onResult() {}, onError() { errorCount++; return errorCount === 2 ? false : undefined }, schedule: errorTime.schedule, cancel: errorTime.cancel })
errors.start()
await flush()
assert.equal(errorTime.delay, 1000)
errorTime.fire()
await flush()
assert.equal(errorTime.size, 0, 'terminal error stops retries')
errors.wake()
assert.equal(errorCount, 2)
console.log('Serial adaptive polling tests passed')
