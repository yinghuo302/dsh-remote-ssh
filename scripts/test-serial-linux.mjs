import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { isLinuxSerialPath, listLinuxPorts, openLinuxPort } from '../lib/serial-linux.js'
import { createSerialManager } from '../lib/serial.js'
import { registerAiTools } from '../lib/ai-tools.js'

assert.equal(isLinuxSerialPath('/tmp/link-to-ttyUSB0'), false)
assert.equal(isLinuxSerialPath('/dev/ttyUSB0'), true)
assert.equal(isLinuxSerialPath('/dev/serial/by-id/usb-device'), true)

const python = String.raw`
import os, pty, sys, json, select
master, slave = pty.openpty()
print(json.dumps({'path': os.ttyname(slave)}), flush=True)
for line in sys.stdin:
    cmd = json.loads(line)
    if cmd['op'] == 'send':
        os.write(master, bytes.fromhex(cmd['data']))
        print(json.dumps({'ok': True}), flush=True)
    elif cmd['op'] == 'read':
        data = b''
        while len(data) < cmd['length']:
            if not select.select([master], [], [], 3)[0]:
                raise TimeoutError('master read timed out')
            data += os.read(master, cmd['length'] - len(data))
        print(json.dumps({'data': data.hex()}), flush=True)
    elif cmd['op'] == 'hangup':
        os.close(master)
        os.close(slave)
        print(json.dumps({'ok': True}), flush=True)
        break
`
const child = spawn('python3', ['-u', '-c', python], { stdio: ['pipe', 'pipe', 'pipe'] })
const childExit = once(child, 'exit')
let stage = 'startup'
const watchdog = setTimeout(() => { child.kill('SIGKILL'); console.error('Serial PTY test timed out at ' + stage); process.exit(1) }, 20000)
let stderr = ''
child.stderr.on('data', chunk => { stderr += chunk })
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
async function response() {
  const result = await Promise.race([lines.next(), delay(5000).then(() => { throw new Error('Python response timed out') })])
  if (result.done) throw new Error(`Python exited: ${stderr}`)
  return JSON.parse(result.value)
}
async function command(value) {
  child.stdin.write(`${JSON.stringify(value)}\n`)
  return response()
}
async function waitFor(predicate) {
  for (let i = 0; i < 300; i++) { if (predicate()) return; await delay(10) }
  throw new Error('Timed out waiting for serial event')
}
let port
try {
  const { path } = await response()
  const options = { path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false }
  const handlers = { onData() {}, onClose() {} }
  const listed = await listLinuxPorts()
  assert.ok(Array.isArray(listed))
  assert.ok(listed.every(item => typeof item.path === 'string' && typeof item.label === 'string'))
  await assert.rejects(openLinuxPort(options, handlers), /path/i)
  await assert.rejects(openLinuxPort(options, handlers, { allowPty: true, expectedRdev: 'invalid' }), /changed/i)
  for (const badPath of ['/dev/null', '/dev/ttyUSB0/../null', '/dev/serial/by-id/../x', path + '/x']) {
    await assert.rejects(openLinuxPort({ ...options, path: badPath }, handlers, { allowPty: true }))
  }
  for (const patch of [{ baudRate: 0 }, { baudRate: '115200' }, { dataBits: 6 }, { stopBits: 3 }, { parity: 'mark' }, { rtscts: 1 }]) {
    await assert.rejects(openLinuxPort({ ...options, ...patch }, handlers, { allowPty: true }))
  }
  await assert.rejects(openLinuxPort({ ...options, baudRate: 12345 }, handlers, { allowPty: true }), /stty/i)
  let received = Buffer.alloc(0)
  const closes = []
  stage = 'open and exchange'
  port = await openLinuxPort(options, {
    onData(data) { received = Buffer.concat([received, data]) },
    onClose(error) { closes.push(error) },
  }, { allowPty: true })
  const inbound = Buffer.from([0, 1, 10, 13, 127, 128, 255])
  await command({ op: 'send', data: inbound.toString('hex') })
  await waitFor(() => received.length >= inbound.length)
  assert.deepEqual(received, inbound)
  const outbound = Buffer.from([255, 0, 10, 13, 42, 128])
  await Promise.all([port.write(outbound.subarray(0, 3)), port.write(outbound.subarray(3))])
  assert.equal((await command({ op: 'read', length: outbound.length })).data, outbound.toString('hex'))
  stage = 'close first port'
  await Promise.all([port.close(), port.close()])
  assert.deepEqual(closes, [null])
  await assert.rejects(port.write(Buffer.from('x')), /closed/i)
  port = undefined
  stage = 'AI tools over real PTY'
  let serialId = 0
  const hub = { fail: (code, message) => Object.assign(new Error(message), { code }), newId: () => 'test-' + ++serialId, emit() {}, services: {} }
  const manager = createSerialManager(hub, { platform: 'linux', canonicalize: async value => value, backend: { list: async () => [{ path }], open: (value, callbacks) => openLinuxPort(value, callbacks, { allowPty: true }) } })
  hub.services.serial = manager
  const tools = new Map()
  let gate
  const disposeTools = registerAiTools({ tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } }, on(name, listener) { if (name === 'tools/pre-execute') gate = listener; return () => {} } }, hub)
  try {
    const session = await tools.get('serial_open').execute(options)
    assert.equal((await gate({ name: 'serial_write' }, async () => ({ kind: 'allow' }))).kind, 'ask')
    await command({ op: 'send', data: Buffer.from('device ready').toString('hex') })
    await waitFor(() => manager.read({ id: session.id, cursor: 0 }).cursor >= 12)
    assert.equal((await tools.get('serial_read').execute({ id: session.id, cursor: 0 })).text, 'device ready')
    await tools.get('serial_write').execute({ id: session.id, text: 'hello\r' })
    assert.equal((await command({ op: 'read', length: 6 })).data, Buffer.from('hello\r').toString('hex'))
    await tools.get('serial_close').execute({ id: session.id })
  } finally { disposeTools(); manager.dispose() }
  let disconnected
  stage = 'open and unplug second port'
  port = await openLinuxPort(options, { onData() {}, onClose(error) { disconnected = error } }, { allowPty: true })
  await command({ op: 'hangup' })
  await waitFor(() => disconnected !== undefined)
  assert.ok(disconnected instanceof Error)
  await port.close()
  port = undefined
  stage = 'waiting for test peer'
  child.stdin.end()
  const [code, signal] = await childExit
  assert.equal(code, 0, `Python exited with ${code || signal}: ${stderr}`)
  console.log('Linux serial PTY tests passed')
} finally {
  if (port) await port.close()
  child.stdin.destroy()
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await childExit
  }
  clearTimeout(watchdog)
}
