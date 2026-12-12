import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { listWindowsPorts, openWindowsPort, validateWindowsOptions } from '../lib/serial-windows.js'

const options = { path: 'com12', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false }
assert.equal(validateWindowsOptions(options).path, 'COM12')
for (const path of ['COM0', 'COM01', 'COM5000', 'COM1;calc', '/dev/ttyUSB0']) assert.throws(() => validateWindowsOptions({ ...options, path }))
assert.deepEqual((await listWindowsPorts({ execFile: (_file, args, settings, done) => {
  assert.equal(settings.shell, false)
  assert.ok(args.includes('-EncodedCommand'))
  done(null, 'COM12\r\nCOM2\r\nCOM2\r\nINVALID\r\n')
} })).map(item => item.path), ['COM2', 'COM12'])

let child, spawnOptions, argv
const writes = []
function fakeSpawn(_file, args, settings) {
  spawnOptions = settings
  argv = args
  child = new EventEmitter()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new Writable({ write(chunk, _encoding, callback) { writes.push(Buffer.from(chunk)); callback() }, final(callback) { callback(); setImmediate(() => child.emit('close', 0, null)) } })
  child.kill = () => { setImmediate(() => child.emit('close', null, 'SIGTERM')); return true }
  setImmediate(() => child.stderr.write('LSSH_SERIAL_READY\n'))
  return child
}
const received = []
const closed = []
const port = await openWindowsPort(options, { onData: bytes => received.push(bytes), onClose: error => closed.push(error) }, { spawn: fakeSpawn, timeoutMs: 500 })
assert.equal(spawnOptions.shell, false)
assert.equal(spawnOptions.env.DSH_SERIAL_PORT, 'COM12')
assert.ok(!argv.some(value => value.includes('COM12')))
child.stdout.write(Buffer.from([0, 255, 13]))
let acknowledged = false
const writing = port.write(Buffer.from([1, 2, 3])).then(() => { acknowledged = true })
await new Promise(resolve => setImmediate(resolve))
assert.equal(acknowledged, false, 'a successful pipe write is not a serial write acknowledgement')
const frame = Buffer.concat(writes)
assert.equal(frame.readUInt32LE(0), 1)
assert.equal(frame.readUInt32LE(4), 3)
assert.deepEqual(frame.subarray(8), Buffer.from([1, 2, 3]))
child.stderr.write('LSSH_SERIAL_ACK:1\n')
await writing
assert.deepEqual(Buffer.concat(received), Buffer.from([0, 255, 13]))
await Promise.all([port.close(), port.close()])
assert.deepEqual(closed, [null])
await assert.rejects(port.write(Buffer.from('x')), /关闭/)

await assert.rejects(openWindowsPort(options, { onData() {}, onClose() {} }, { timeoutMs: 500, spawn: () => {
  const failed = new EventEmitter()
  failed.stdin = new PassThrough()
  failed.stdout = new PassThrough()
  failed.stderr = new PassThrough()
  failed.kill = () => true
  setImmediate(() => { failed.stderr.write('LSSH_SERIAL_ERROR:Port unavailable\n'); failed.emit('close', 1, null) })
  return failed
} }), /Port unavailable/)

let stuck
const stuckEvents = []
const stuckPort = await openWindowsPort(options, { onData() {}, onClose: error => stuckEvents.push(error) }, { timeoutMs: 100, exitTimeoutMs: 15, spawn: () => {
  stuck = new EventEmitter()
  stuck.pid = 123
  stuck.stdin = new Writable({ write(_chunk, _encoding, cb) { cb() }, final(cb) { cb() } })
  stuck.stdout = new PassThrough()
  stuck.stderr = new PassThrough()
  stuck.kill = () => false
  setImmediate(() => stuck.stderr.write('LSSH_SERIAL_READY\n'))
  return stuck
} })
await assert.rejects(stuckPort.close(), /无法确认/)
assert.equal(stuckEvents.length, 0, 'resource must not be marked released before process exit')
stuck.emit('close', null, 'SIGTERM')
assert.equal(stuckEvents.length, 1)
await stuckPort.close()

let slow
const keepAlive = setInterval(() => {}, 100)
try {
  let startupError
  try {
    await openWindowsPort(options, { onData() {}, onClose() {} }, { timeoutMs: 15, exitTimeoutMs: 15, spawn: () => {
      slow = new EventEmitter()
      slow.pid = 321
      slow.stdin = new PassThrough()
      slow.stdout = new PassThrough()
      slow.stderr = new PassThrough()
      slow.kill = () => false
      return slow
    } })
  } catch (error) { startupError = error }
  assert.match(startupError.message, /超时/)
  assert.ok(startupError.releaseAfter instanceof Promise)
  slow.emit('close', null, 'SIGTERM')
  await startupError.releaseAfter
} finally { clearInterval(keepAlive) }
console.log('Windows serial subprocess contract tests passed (no Windows hardware)')
