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
let seenSignal
const hub = { services: {
  store: { read: () => ({ servers: [{ id: 'one', host: 'example', username: 'u', secret: { password: 'secret-ciphertext' } }] }) },
  serial: {
    listPorts: async () => ({ ports: [{ path: 'COM1' }] }),
    list: () => ({ sessions: [{ id: 'serial_1' }] }),
    open: async options => ({ id: 'serial_1', path: options.path }),
    read: () => ({ id: 'serial_1', data: Buffer.from('ok').toString('base64'), cursor: 2, dropped: false }),
    write: async ({ data }) => ({ bytes: Buffer.from(data, 'base64').length }),
    close: async () => ({ closed: true })
  },
  aiSsh: {
    getState: () => ({ status: state }),
    connect: () => { state = 'connecting'; return { status: state } },
    disconnect: () => { state = 'disconnected'; return { status: state } },
    execForAi: async (_id, command, signal) => { seenSignal = signal; return { code: 0, stdout: command, stderr: '', truncated: false } }
  }
} }
const dispose = registerAiTools(ctx, hub)
assert.equal(tools.size, 10)
const list = await tools.get('ssh_list_servers').execute()
assert.equal(list.servers[0].id, 'one')
assert.ok(!JSON.stringify(list).includes('secret-ciphertext'))
assert.equal((await tools.get('ssh_connect').execute({ serverId: 'one' })).state.status, 'connecting')
const signal = new AbortController().signal
await assert.rejects(tools.get('ssh_exec').execute({ serverId: 'one', command: 'pwd' }, { signal }), /not connected/)
state = 'connected'
const token = Symbol('test')
await gate({ name: 'ssh_exec', token, arguments: { serverId: 'one', command: 'pwd' } }, async () => ({ kind: 'allow' }))
assert.equal((await tools.get('ssh_exec').execute({ serverId: 'one', command: 'pwd' }, { signal, token })).stdout, 'pwd')
assert.equal(seenSignal, signal)
assert.equal((await tools.get('ssh_disconnect').execute({ serverId: 'one' })).state.status, 'disconnected')
assert.equal((await gate({ name: 'ssh_exec', token: Symbol(), arguments: { serverId: 'one' } }, async () => ({ kind: 'allow' }))).kind, 'ask')
hub.services.store.read = () => ({ servers: [{ id: 'one', aiExecMode: 'shell-pty', aiPtyWake: true }] })
const wakeApproval = await gate({ name: 'ssh_exec', token: Symbol(), arguments: { serverId: 'one', command: 'pwd' } }, async () => ({ kind: 'allow' }))
assert.equal(wakeApproval.kind, 'ask')
assert.match(wakeApproval.reason, /first sends Enter/)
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
