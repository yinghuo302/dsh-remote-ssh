import assert from 'node:assert/strict'
import { registerAiTools } from '../lib/ai-tools.js'

const tools = new Map()
let gate
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  on(name, listener) {
    if (name === 'tools/pre-execute') { gate = listener; return () => { gate = null } }
    assert.equal(name, 'tools/result')
    return () => {}
  }
}
let state = 'disconnected'
const sensitive = { error: { message: '/home/private-user/.ssh/private-key' }, fingerprint: { sha256: 'secret' }, since: 12, future: { secret: true } }
let seenSignal
const hub = { services: {
  store: { read: () => ({ servers: [{ id: 'one', name: '设备一', host: 'private-host.example', port: 2222, username: 'private-user', auth: 'key', keyPath: '/home/private-user/.ssh/private-key', agentSocket: '/tmp/private-agent.sock', hostFingerprint: { sha256: 'private-fingerprint' }, secret: { password: 'secret-ciphertext', privateKey: 'secret-private-key' }, futureField: { nested: 'future-secret' } }, { id: 'two', name: { nested: 'name-secret' }, host: 'fallback-private-host' }] }) },
  serial: {
    listPorts: async () => ({ ports: [{ path: 'COM1' }] }),
    list: () => ({ sessions: [{ id: 'serial_1' }] }),
    open: async options => ({ id: 'serial_1', path: options.path }),
    read: () => ({ id: 'serial_1', data: Buffer.from('ok').toString('base64'), cursor: 2, dropped: false }),
    write: async ({ data }) => ({ bytes: Buffer.from(data, 'base64').length }),
    close: async () => ({ closed: true })
  },
  aiSsh: {
    getActiveTarget: () => null,
    getState: id => id === 'two' ? { ...sensitive, status: 'unsafe-text', authPending: true, hostKeyPending: true } : { ...sensitive, status: state },
    connect: () => { state = 'connecting'; return { ...sensitive, status: state } },
    disconnect: () => { state = 'disconnected'; return { ...sensitive, status: state } },
    execForAi: async (_id, command, signal) => { seenSignal = signal; return { code: 0, stdout: command, stderr: '', truncated: false } }
  }
} }
const dispose = registerAiTools(ctx, hub)
assert.equal(tools.size, 10)
const list = await tools.get('ssh_list_servers').execute()
assert.deepEqual(list, { servers: [
  { id: 'one', name: '设备一', state: { status: 'disconnected' } },
  { id: 'two', name: 'two', state: { status: 'unknown', authPending: true, hostKeyPending: true } }
] })
assert.deepEqual(JSON.parse(tools.get('ssh_list_servers').output.render({}, list)[0].text), list)
const args = { serverId: 'one' }
async function approve(name) {
  const token = Symbol(name)
  const decision = await gate({ name, token, arguments: args }, async () => ({ kind: 'allow' }))
  assert.equal(decision.kind, 'ask')
  for (const message of [decision.displayReason.zh, decision.displayReason.en]) {
    assert.match(message, /private-user@private-host.example:2222 · 设备一/)
    assert.doesNotMatch(message, /private-key|agent.sock|ciphertext/)
  }
  assert.doesNotMatch(decision.reason, /private-host|private-user/)
  return { token }
}
await approve('ssh_exec')
await assert.rejects(tools.get('ssh_connect').execute(args), /approval/)
const stale = await approve('ssh_connect')
const read = hub.services.store.read
hub.services.store.read = () => ({ servers: [{ id: 'one', host: '::1', username: 'tester', name: '::1' }] })
assert.equal((await tools.get('ssh_list_servers').execute()).servers[0].name, 'one')
const ipv6 = await gate({ name: 'ssh_connect', token: Symbol(), arguments: args }, async () => ({ kind: 'allow' }))
assert.ok(ipv6.displayReason.zh.includes('tester@[::1]:22'))
await assert.rejects(tools.get('ssh_connect').execute(args, stale), /changed/)
assert.equal(state, 'disconnected')
hub.services.store.read = read
assert.deepEqual(await tools.get('ssh_connect').execute(args, await approve('ssh_connect')), { serverId: 'one', state: { status: 'connecting' } })
const signal = new AbortController().signal
await assert.rejects(tools.get('ssh_exec').execute({ serverId: 'one', command: 'pwd' }, { signal }), /not connected/)
state = 'connected'
const token = Symbol('test')
await gate({ name: 'ssh_exec', token, arguments: { serverId: 'one', command: 'pwd' } }, async () => ({ kind: 'allow' }))
assert.equal((await tools.get('ssh_exec').execute({ serverId: 'one', command: 'pwd' }, { signal, token })).stdout, 'pwd')
assert.equal(seenSignal, signal)
assert.deepEqual(await tools.get('ssh_disconnect').execute(args, await approve('ssh_disconnect')), { serverId: 'one', state: { status: 'disconnected' } })
assert.equal((await gate({ name: 'ssh_exec', token: Symbol(), arguments: { serverId: 'one' } }, async () => ({ kind: 'allow' }))).kind, 'ask')
hub.services.store.read = () => ({ servers: [{ id: 'one', host: 'example', username: 'tester', aiExecMode: 'shell-pty', aiPtyWake: true }] })
const wakeApproval = await gate({ name: 'ssh_exec', token: Symbol(), arguments: { serverId: 'one', command: 'pwd' } }, async () => ({ kind: 'allow' }))
assert.equal(wakeApproval.kind, 'ask')
assert.match(wakeApproval.reason, /first sends Enter/)
assert.match(wakeApproval.displayReason.zh, /tester@example:22.*先发送回车/)
const existingAsk = await gate({ name: 'ssh_exec', token: Symbol(), arguments: { serverId: 'one' } }, async () => ({ kind: 'ask', reason: 'original', displayReason: { en: 'original' } }))
assert.match(existingAsk.reason, /original.*first sends Enter/)
assert.match(existingAsk.displayReason.en, /original.*first sends Enter/)
assert.equal((await gate({ name: 'ssh_exec', arguments: { serverId: 'one' } }, async () => ({ kind: 'deny', reason: 'policy' }))).kind, 'deny')
assert.equal((await gate({ name: 'ssh_connect' }, async () => ({ kind: 'deny', reason: 'policy' }))).kind, 'deny')
for (const name of ['serial_list_ports', 'serial_list_sessions', 'serial_open', 'serial_read', 'serial_write', 'serial_close']) assert.equal((await gate({ name }, async () => ({ kind: 'allow' }))).kind, 'ask')
assert.equal((await tools.get('serial_read').execute({ id: 'serial_1' })).text, 'ok')
assert.equal((await tools.get('serial_write').execute({ id: 'serial_1', text: 'abc' })).bytes, 3)
assert.equal((await gate({ name: 'other' }, async () => ({ kind: 'allow' }))).kind, 'allow')
dispose()
assert.equal(tools.size, 0)
assert.equal(gate, null)
console.log('AI SSH tool tests passed')
