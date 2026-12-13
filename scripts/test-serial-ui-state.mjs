import assert from 'node:assert/strict'
import { applySerialEvent, isNewSerialEvent, canApplySerialSnapshot, canActivateOpenedSerial, readStableSerialSnapshot } from '../src/client/serial-state.js'

let revision = 0
let finishFirst
let calls = 0
const snapshot = readStableSerialSnapshot(async () => {
  calls++
  if (calls === 1) return new Promise(resolve => { finishFirst = resolve })
  return { sessions: [{ id: 'serial-a', status: 'error' }] }
}, () => revision)
revision++
finishFirst({ sessions: [{ id: 'serial-a', status: 'connected' }] })
const stable = await snapshot
assert.equal(calls, 2, 'stale open snapshot must be retried after an event')
assert.equal(stable.sessions['serial-a'].status, 'error')
assert.equal(stable.outputNotifications, false, 'older hosts must retain the faster fallback')
const notified = await readStableSerialSnapshot(async () => ({ sessions: [], epoch: 'v', revision: 1, outputNotifications: 1 }), () => 0)
assert.equal(notified.outputNotifications, true)
assert.equal(canActivateOpenedSerial(stable.sessions, 'serial-a'), false)
assert.equal(isNewSerialEvent({ serial: { id: 'serial-a', status: 'connected' }, epoch: 'old', revision: 4 }, 'old', 5), false, 'delayed pre-snapshot events must not revive sessions')
assert.equal(isNewSerialEvent({ serial: { id: 'serial-a', status: 'error' }, epoch: 'old', revision: 6 }, 'old', 5), true)
assert.equal(isNewSerialEvent({ serial: { id: 'serial-a' }, epoch: 'old', revision: 100 }, 'new', 1), false)
assert.equal(canApplySerialSnapshot({ epoch: 'new', revision: 0 }, 'old', 100), true, 'a restarted host starts a new epoch')
assert.equal(canApplySerialSnapshot({ epoch: 'new', revision: 0 }, 'new', 1), false)
assert.equal(canActivateOpenedSerial({}, 'serial-a'), false)
assert.equal(canActivateOpenedSerial({ 'serial-a': { status: 'connected' } }, 'serial-a'), true)
let state = applySerialEvent({}, { serial: { id: 'serial-a', status: 'connected' } })
state = applySerialEvent(state, { serial: { id: 'serial-a', status: 'error' }, removed: true })
assert.equal(state['serial-a'], undefined)
let volatile = 0
assert.equal(await readStableSerialSnapshot(async () => { volatile++; return { sessions: [] } }, () => volatile, 3), null)
console.log('Serial UI state reconciliation tests passed')
