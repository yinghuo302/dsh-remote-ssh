import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer, createConnection } from 'node:net'
import { createHub } from '../lib/hub.js'
import { normalizeAgentSocket, resolveAgentSocket } from '../lib/agent-auth.js'
import { buildSavePayload } from '../src/client/server-form.js'
import * as store from '../lib/store.js'
import * as secrets from '../lib/secrets.js'
import * as servers from '../lib/servers.js'
import * as ssh from '../lib/ssh.js'
import * as uiSessions from '../lib/ui-sessions.js'
import { startMockServer } from './mock-ssh-server.mjs'

const failHub = { fail: (code, message) => Object.assign(new Error(message), { code }) }
assert.equal(resolveAgentSocket(failHub, null, { SSH_AUTH_SOCK: '/tmp/agent.sock' }, 'linux'), '/tmp/agent.sock')
assert.equal(resolveAgentSocket(failHub, '/tmp/override', { SSH_AUTH_SOCK: '/tmp/default' }, 'linux'), '/tmp/override')
assert.equal(resolveAgentSocket(failHub, null, {}, 'win32'), '\\\\.\\pipe\\openssh-ssh-agent')
assert.throws(() => resolveAgentSocket(failHub, null, {}, 'linux'), /未找到 SSH agent/)
assert.throws(() => normalizeAgentSocket('relative.sock', failHub, 'linux'), /绝对路径/)
assert.throws(() => normalizeAgentSocket('pageant', failHub, 'win32'), /命名管道/)
const form = { name: 'x', host: 'example.com', port: '22', username: 'u', auth: 'agent', agentSocket: '', password: 'stale', passphrase: 'stale', privateKeyText: 'stale', clearStored: true }
const formPayload = buildSavePayload(form, true, { id: 'server' }).payload
assert.equal(formPayload.server.auth, 'agent')
assert.equal(formPayload.server.agentSocket, null)
assert.equal(formPayload.server.aiExecMode, 'exec')
assert.equal(buildSavePayload({ ...form, aiExecMode: 'shell-pty' }, true, { id: 'server' }).payload.server.aiExecMode, 'shell-pty')
assert.equal(formPayload.server.aiPtyWake, false)
assert.equal(buildSavePayload({ ...form, aiExecMode: 'shell-pty', aiPtyWake: true }, true, { id: 'server' }).payload.server.aiPtyWake, true)
assert.equal(formPayload.clearPrivateKey, true)
assert.equal(formPayload.clearPassword, true)
assert.equal(formPayload.clearPassphrase, true)
assert.ok(!('password' in formPayload) && !('privateKeyText' in formPayload) && !('passphrase' in formPayload))
const keyTextPayload = buildSavePayload({ ...form, auth: 'keytext', clearStored: false, privateKeyText: 'key-data' }, true, { id: 'server' }).payload
assert.equal(keyTextPayload.server.keyPath, null)
const keyFilePayload = buildSavePayload({ ...form, auth: 'key', keyPath: '/tmp/key', clearStored: false }, true, { id: 'server' }).payload
assert.equal(keyFilePayload.clearPrivateKey, true)

if (process.platform === 'win32') {
  console.log('SSH agent Unix integration skipped on Windows; socket validation passed')
  process.exit(0)
}
const dir = mkdtempSync(join(tmpdir(), 'dsh-agent-test-'))
const socket = join(dir, 'agent.sock')
const key = join(dir, 'id_ed25519')
const previous = process.env.SSH_AUTH_SOCK
let agent, mock, otherMock, proxy, hub
try {
  const keygen = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { encoding: 'utf8' })
  assert.equal(keygen.status, 0, 'ssh-keygen: ' + keygen.stderr)
  agent = spawn('ssh-agent', ['-D', '-a', socket], { stdio: ['ignore', 'pipe', 'pipe'] })
  agent.on('error', () => {})
  for (let i = 0; i < 100 && !existsSync(socket); i++) await new Promise(resolve => setTimeout(resolve, 25))
  assert.ok(existsSync(socket), 'temporary ssh-agent socket was not created')
  const add = spawnSync('ssh-add', [key], { env: { ...process.env, SSH_AUTH_SOCK: socket }, encoding: 'utf8' })
  assert.equal(add.status, 0, 'ssh-add: ' + add.stderr)
  process.env.SSH_AUTH_SOCK = socket
  mock = await startMockServer({ authorizedPublicKey: readFileSync(key + '.pub', 'utf8') })
  hub = createHub({ ctx: { webServer: { register() { return () => {} } } }, dataDir: join(dir, 'data') })
  const events = []
  hub.emit = event => events.push(event)
  for (const mod of [store, secrets, servers, ssh, uiSessions]) await mod.install(hub, hub.services)
  const draft = { name: 'agent', host: '127.0.0.1', port: mock.port, username: 'tester', auth: 'agent' }
  const pasted = hub.services.servers.save({ server: { ...draft, name: 'pasted', auth: 'key' }, privateKeyText: readFileSync(key, 'utf8') }).server
  assert.throws(() => hub.services.servers.test({ server: { id: pasted.id, auth: 'key', keyPath: null }, clearPrivateKey: true }), /密钥登录需要/)
  const saved = hub.services.servers.save({ server: draft }).server
  assert.equal(saved.auth, 'agent')
  assert.equal(saved.hasStoredKey, false)
  assert.equal(saved.passwordSet, false)
  await assert.rejects(hub.services.servers.test({ server: { id: saved.id } }), error => error.code === 'ssh/hostkey-untrusted')
  assert.equal(mock.stats.verifiedSignatures, 0, 'untrusted probe must not request agent signing')
  const session = hub.services.uiSessions.create(saved.id)
  let pending
  for (let i = 0; i < 200 && !pending; i++) {
    pending = events.find(event => event.type === 'hostkey' && event.connectionId === session.connectionId && event.pending)?.pending
    if (!pending) await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.ok(pending, 'UI session must request host key confirmation')
  const manager = hub.services.uiSessions.get(session.connectionId).manager
  manager.answerHostKey(saved.id, true, true, pending.requestId)
  await manager.requireReady(saved.id)
  assert.equal(mock.stats.verifiedSignatures, 1, 'persistent session must sign with the authorized agent key')
  const tested = await hub.services.servers.test({ server: { id: saved.id } })
  assert.equal(tested.authMethod, 'agent')
  assert.equal(mock.stats.verifiedSignatures, 2, 'trusted probe must sign with the authorized agent key')
  assert.equal((await manager.exec(saved.id, 'pwd')).stdout.trim(), '/home/tester')
  otherMock = await startMockServer({ authorizedPublicKey: readFileSync(key + '.pub', 'utf8') })
  await assert.rejects(hub.services.servers.test({ server: { id: saved.id, port: otherMock.port } }), error => error.code === 'ssh/hostkey-mismatch')
  assert.equal(otherMock.stats.verifiedSignatures, 0, 'changed host key must be rejected before agent signing')
  await otherMock.close()
  otherMock = null
  hub.services.aiSsh.connect(saved.id)
  await hub.services.aiSsh.requireReady(saved.id)
  assert.equal(mock.stats.verifiedSignatures, 3, 'AI connection must use the agent too')
  hub.services.aiSsh.disconnect(saved.id)
  hub.services.uiSessions.close(session.connectionId)
  const passwordRecord = hub.services.servers.save({ server: { ...draft, name: 'explicit', auth: 'password' }, password: 'unused-stored-password' }).server
  const explicit = hub.services.servers.save({ server: { ...passwordRecord, auth: 'agent', agentSocket: socket } }).server
  const originalDecrypt = hub.services.secrets.decrypt
  hub.services.secrets.decrypt = () => { throw new Error('agent mode must not decrypt stored credentials') }
  process.env.SSH_AUTH_SOCK = join(dir, 'missing.sock')
  const authBefore = mock.stats.authAttempts.length
  const second = hub.services.uiSessions.create(explicit.id)
  let secondPending
  for (let i = 0; i < 200 && !secondPending; i++) {
    secondPending = events.find(event => event.type === 'hostkey' && event.connectionId === second.connectionId && event.pending)?.pending
    if (!secondPending) await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.ok(secondPending)
  const secondManager = hub.services.uiSessions.get(second.connectionId).manager
  secondManager.answerHostKey(explicit.id, true, true, secondPending.requestId)
  await secondManager.requireReady(explicit.id)
  assert.equal(mock.stats.verifiedSignatures, 4, 'persistent agent login ignores stored secrets')
  assert.equal((await hub.services.servers.test({ server: { id: explicit.id } })).authMethod, 'agent')
  assert.equal(mock.stats.verifiedSignatures, 5, 'explicit socket overrides environment')
  hub.services.uiSessions.close(second.connectionId)
  assert.ok(mock.stats.authAttempts.slice(authBefore).every(item => item.method !== 'password'), 'agent must not fall back to the stored password')
  hub.services.secrets.decrypt = originalDecrypt
  await assert.rejects(hub.services.servers.test({ server: { id: saved.id } }), /agent|认证|连接/i)
  delete process.env.SSH_AUTH_SOCK
  assert.throws(() => hub.services.servers.test({ server: { id: saved.id } }), /未找到 SSH agent/)

  const secondKey = join(dir, 'second_ed25519')
  const keygen2 = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', secondKey], { encoding: 'utf8' })
  assert.equal(keygen2.status, 0, 'second ssh-keygen: ' + keygen2.stderr)
  const add2 = spawnSync('ssh-add', [secondKey], { env: { ...process.env, SSH_AUTH_SOCK: socket }, encoding: 'utf8' })
  assert.equal(add2.status, 0, 'second ssh-add: ' + add2.stderr)
  let rejectSign = true
  let rejectedSigns = 0
  const proxySocket = join(dir, 'proxy.sock')
  proxy = createServer(client => {
    client.on('error', () => {})
    let buffer = Buffer.alloc(0)
    const first = chunk => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length < 5) return
      client.off('data', first)
      if (buffer[4] === 13 && rejectSign) {
        rejectSign = false
        rejectedSigns += 1
        client.end(Buffer.from([0, 0, 0, 1, 5]))
        return
      }
      const upstream = createConnection(socket)
      upstream.on('error', () => client.destroy())
      upstream.write(buffer)
      client.pipe(upstream).pipe(client)
      client.on('close', () => upstream.destroy())
    }
    client.on('data', first)
  })
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(proxySocket, resolve))
  otherMock = await startMockServer({ authorizedPublicKey: [readFileSync(key + '.pub', 'utf8'), readFileSync(secondKey + '.pub', 'utf8')] })
  const multi = hub.services.servers.save({ server: { ...draft, name: 'multi-key', port: otherMock.port, agentSocket: proxySocket } }).server
  const multiSession = hub.services.uiSessions.create(multi.id)
  let multiPending
  for (let i = 0; i < 200 && !multiPending; i++) {
    multiPending = events.find(event => event.type === 'hostkey' && event.connectionId === multiSession.connectionId && event.pending)?.pending
    if (!multiPending) await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.ok(multiPending)
  const multiManager = hub.services.uiSessions.get(multiSession.connectionId).manager
  multiManager.answerHostKey(multi.id, true, true, multiPending.requestId)
  await multiManager.requireReady(multi.id)
  assert.equal(rejectedSigns, 1, 'first agent signature is intentionally rejected')
  assert.equal(otherMock.stats.verifiedSignatures, 1, 'persistent login retries the next agent key')
  rejectSign = true
  assert.equal((await hub.services.servers.test({ server: { id: multi.id } })).authMethod, 'agent')
  assert.equal(rejectedSigns, 2, 'probe also retried after an agent signing error')
  assert.equal(otherMock.stats.verifiedSignatures, 2)
  hub.services.uiSessions.close(multiSession.connectionId)
  console.log('SSH agent real signature and connection tests passed')
} finally {
  if (previous === undefined) delete process.env.SSH_AUTH_SOCK
  else process.env.SSH_AUTH_SOCK = previous
  if (hub) hub.dispose()
  if (otherMock) await otherMock.close()
  if (mock) await mock.close()
  if (proxy) await new Promise(resolve => proxy.close(resolve))
  if (agent && agent.exitCode === null) {
    const exited = once(agent, 'exit').catch(() => {})
    agent.kill('SIGTERM')
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 1000))])
    if (agent.exitCode === null && agent.signalCode === null) { agent.kill('SIGKILL'); await exited }
  }
  assert.ok(dir.startsWith(join(tmpdir(), 'dsh-agent-test-')), 'refuse to clean an unexpected path')
  rmSync(dir, { recursive: true, force: true })
}
