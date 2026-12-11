import assert from 'node:assert/strict'
import { registerAiTools } from '../lib/ai-tools.js'

const tools = new Map()
let gate
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  on(name, listener) { assert.equal(name, 'tools/pre-execute'); gate = listener; return () => { gate = null } }
}
let state = 'disconnected'
let seenSignal
const hub = { services: {
  store: { read: () => ({ servers: [{ id: 'one', host: 'example', username: 'u', secret: { password: 'secret-ciphertext' } }] }) },
  aiSsh: {
    getState: () => ({ status: state }),
    connect: () => { state = 'connecting'; return { status: state } },
    disconnect: () => { state = 'disconnected'; return { status: state } },
    exec: async (_id, command, signal) => { seenSignal = signal; return { code: 0, stdout: command, stderr: '', truncated: false } }
  }
} }
const dispose = registerAiTools(ctx, hub)
assert.equal(tools.size, 4)
const list = await tools.get('ssh_list_servers').execute()
assert.equal(list.servers[0].id, 'one')
assert.ok(!JSON.stringify(list).includes('secret-ciphertext'))
assert.equal((await tools.get('ssh_connect').execute({ serverId: 'one' })).state.status, 'connecting')
const signal = new AbortController().signal
await assert.rejects(tools.get('ssh_exec').execute({ serverId: 'one', command: 'pwd' }, { signal }), /not connected/)
state = 'connected'
assert.equal((await tools.get('ssh_exec').execute({ serverId: 'one', command: 'pwd' }, { signal })).stdout, 'pwd')
assert.equal(seenSignal, signal)
assert.equal((await tools.get('ssh_disconnect').execute({ serverId: 'one' })).state.status, 'disconnected')
assert.equal((await gate({ name: 'ssh_exec' }, async () => ({ kind: 'allow' }))).kind, 'ask')
assert.equal((await gate({ name: 'ssh_connect' }, async () => ({ kind: 'deny', reason: 'policy' }))).kind, 'deny')
assert.equal((await gate({ name: 'other' }, async () => ({ kind: 'allow' }))).kind, 'allow')
dispose()
assert.equal(tools.size, 0)
assert.equal(gate, null)
console.log('AI SSH tool tests passed')
