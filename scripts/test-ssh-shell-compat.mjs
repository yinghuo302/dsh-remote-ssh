import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHub } from '../lib/hub.js'
import * as store from '../lib/store.js'
import * as secrets from '../lib/secrets.js'
import * as servers from '../lib/servers.js'
import * as ssh from '../lib/ssh.js'
import { registerAiTools } from '../lib/ai-tools.js'
import { startMockServer, MOCK_PASSWORD } from './mock-ssh-server.mjs'

const busybox = spawnSync('busybox', ['sh', '-c', ':'])
const shell = busybox.status === 0 ? ['busybox', 'sh'] : ['/bin/sh']
const dir = mkdtempSync(join(tmpdir(), 'dsh-shell-compat-'))
const mockServers = []
const hub = createHub({ ctx: { webServer: { register() { return () => {} } } }, dataDir: join(dir, 'data') })
const events = []
hub.emit = event => events.push(event)
let disposeTools, gate
try {
  for (const mod of [store, secrets, servers, ssh]) await mod.install(hub, hub.services)
  const tools = new Map()
  disposeTools = registerAiTools({ tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } }, on(name, handler) { if (name === 'tools/pre-execute') gate = handler; return () => {} } }, hub)
  async function connect(options) {
    const mock = await startMockServer(options)
    mockServers.push(mock)
    const saved = hub.services.servers.save({ server: { name: 'compat', host: '127.0.0.1', port: mock.port, username: 'tester', auth: 'password', aiExecMode: options.aiExecMode || 'exec', aiPtyWake: options.aiPtyWake === true }, password: MOCK_PASSWORD }).server
    assert.equal(saved.aiExecMode, options.aiExecMode || 'exec')
    assert.equal(saved.aiPtyWake, options.aiPtyWake === true)
    hub.services.aiSsh.connect(saved.id)
    let challenge
    for (let i = 0; i < 200 && !challenge; i++) {
      challenge = events.find(event => event.type === 'hostkey' && event.scope === 'ai' && event.serverId === saved.id && event.pending)?.pending
      if (!challenge) await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.ok(challenge, 'AI connection must verify host key')
    hub.services.aiSsh.answerHostKey(saved.id, true, true, challenge.requestId)
    await hub.services.aiSsh.requireReady(saved.id)
    return { mock, id: saved.id }
  }
  const signal = new AbortController().signal
  const run = async (id, command) => {
    const token = Symbol('ssh-test')
    const args = { serverId: id, command }
    const decision = await gate({ name: 'ssh_exec', token, arguments: args }, async () => ({ kind: 'allow' }))
    assert.equal(decision.kind, 'ask')
    return tools.get('ssh_exec').execute(args, { signal, token })
  }
  const normal = await connect({})
  const normalBase = normal.mock.stats.commands.length
  assert.equal(normalBase, 0, 'AI connections must not automatically execute pwd')
  const direct = await run(normal.id, 'uname -a')
  assert.equal(direct.stdout.trim(), 'Linux mock 6.0 x86_64')
  assert.equal(direct.executionMode, 'exec')
  assert.deepEqual(normal.mock.stats.commands.slice(normalBase), ['uname -a'])
  assert.equal(normal.mock.stats.shells, 0)
  hub.services.aiSsh.disconnect(normal.id)

  const rejected = await connect({ rejectExec: true, aiExecMode: 'shell', realShell: shell, fragmentShellOutput: true })
  const rejectedBase = rejected.mock.stats.commands.length
  assert.equal(rejectedBase, 0, 'AI shell mode must not execute a background pwd or a probe')
  assert.equal(hub.services.servers.list().servers.find(item => item.id === rejected.id).aiExecMode, 'shell')
  assert.throws(() => hub.services.servers.save({ server: { id: rejected.id, aiExecMode: 'invalid' } }), error => error.code === 'input/invalid')
  assert.throws(() => hub.services.servers.save({ server: { id: rejected.id, aiPtyWake: 'true' } }), error => error.code === 'input/invalid')
  assert.equal(hub.services.servers.save({ server: { id: rejected.id, name: 'updated' } }).server.aiExecMode, 'shell')
  const command = "printf 'one %s\\n' \"a'b\"; printf 'problem\\n' >&2; exit 7"
  const result = await run(rejected.id, command)
  assert.equal(result.executionMode, 'shell')
  assert.equal(result.outputMerged, false)
  assert.equal(result.code, 7)
  assert.equal(result.stdout, "one a'b\n")
  assert.equal(result.stderr, 'problem\n')
  assert.deepEqual(rejected.mock.stats.commands.slice(rejectedBase), [])
  const multiline = await run(rejected.id, "printf '%s' 'line one\nline two'")
  assert.equal(multiline.stdout, 'line one\nline two')
  assert.equal(multiline.code, 0)
  assert.deepEqual(rejected.mock.stats.commands.slice(rejectedBase), [])
  hub.services.aiSsh.disconnect(rejected.id)

  const pty = await connect({ rejectExec: true, aiExecMode: 'shell-pty', requirePtyForShell: true, echoPty: true, realShell: shell })
  const ptyBase = pty.mock.stats.commands.length
  const merged = await run(pty.id, "printf out; printf err >&2; exit 3")
  assert.equal(merged.code, 3)
  assert.equal(merged.executionMode, 'shell')
  assert.equal(merged.outputMerged, true)
  assert.ok(merged.stdout.includes('out') && merged.stdout.includes('err'))
  assert.equal(merged.stderr, '')
  assert.deepEqual(pty.mock.stats.commands.slice(ptyBase), [])
  await assert.rejects(run(pty.id, 'x'.repeat(1000)), error => error.code === 'ssh/shell-command-too-long')
  assert.equal(pty.mock.stats.shells, 1, 'oversized command must not start a PTY shell')
  assert.equal(pty.mock.stats.shellWakes, 0, 'wake is off by default')
  hub.services.aiSsh.disconnect(pty.id)

  const wake = await connect({ rejectExec: true, aiExecMode: 'shell-pty', aiPtyWake: true, requirePtyForShell: true, requireWake: true, realShell: shell })
  assert.equal(hub.services.servers.list().servers.find(item => item.id === wake.id).aiPtyWake, true)
  assert.equal(hub.services.servers.save({ server: { id: wake.id, name: 'wake-up' } }).server.aiPtyWake, true)
  hub.services.servers.save({ server: { id: wake.id, aiPtyWake: false } })
  const staleArgs = { serverId: wake.id, command: 'echo NOT_SENT' }
  const staleToken = Symbol('stale-approval')
  await gate({ name: 'ssh_exec', token: staleToken, arguments: staleArgs }, async () => ({ kind: 'allow' }))
  hub.services.servers.save({ server: { id: wake.id, aiPtyWake: true } })
  await assert.rejects(tools.get('ssh_exec').execute(staleArgs, { signal, token: staleToken }), error => error.code === 'ssh/config-changed')
  assert.equal(wake.mock.stats.shells, 0, 'configuration change after approval must prevent opening the shell')
  const wakeResult = await run(wake.id, 'echo READY')
  assert.equal(wakeResult.code, 0)
  assert.equal(wakeResult.stdout, 'READY\n')
  const utf8 = await run(wake.id, "printf 'ABC123\\n'; printf '\\344\\270\\255\\346\\226\\207\\n'")
  assert.equal(utf8.code, 0)
  assert.equal(utf8.stdout, 'ABC123\n中文\n')
  assert.equal(wake.mock.stats.shellWakes, 2)
  assert.deepEqual(wake.mock.stats.commands, [])
  assert.equal(hub.services.servers.save({ server: { id: wake.id, aiExecMode: 'exec' } }).server.aiPtyWake, false)
  assert.equal(hub.services.servers.save({ server: { id: wake.id, aiExecMode: 'shell-pty' } }).server.aiPtyWake, false)
  assert.equal(hub.services.servers.save({ server: { id: wake.id, aiPtyWake: true } }).server.aiPtyWake, true)
  const changed = hub.services.servers.save({ server: { id: wake.id, host: '127.0.0.2', aiPtyWake: true } }).server
  assert.equal(changed.aiPtyWake, false, 'changing target revokes wake permission')
  const changedArgs = { serverId: wake.id, command: 'echo SHOULD_NOT_EXECUTE' }
  const blocked = await gate({ name: 'ssh_exec', token: Symbol(), arguments: changedArgs }, async () => ({ kind: 'allow' }))
  assert.equal(blocked.kind, 'deny', 'do not ask for approval against the wrong target')
  await assert.rejects(hub.services.aiSsh.execForAi(wake.id, changedArgs.command, signal, 'stale'), error => error.code === 'ssh/target-changed')
  assert.equal(wake.mock.stats.shells, 2, 'changing target must not send to the old connection')
  hub.services.aiSsh.disconnect(wake.id)

  const wrongMode = await connect({ aiExecMode: 'shell', requirePtyForShell: true, realShell: shell })
  await assert.rejects(run(wrongMode.id, 'dangerous-operation'), error => error.code === 'ssh/shell-open-failed')
  assert.equal(wrongMode.mock.stats.shellRequests, 1, 'failed shell request must not trigger an automatic PTY retry')
  assert.equal(wrongMode.mock.stats.shells, 0)
  hub.services.aiSsh.disconnect(wrongMode.id)

  const forbidden = await connect({ rejectExecCommand: 'dangerous-operation', realShell: shell })
  const forbiddenBase = forbidden.mock.stats.commands.length
  await assert.rejects(run(forbidden.id, 'dangerous-operation'), error => error.code === 'ssh/exec-rejected')
  assert.deepEqual(forbidden.mock.stats.commands.slice(forbiddenBase), ['dangerous-operation'])
  assert.equal(forbidden.mock.stats.shells, 0, 'never retry a real command after exec rejection')
  hub.services.aiSsh.disconnect(forbidden.id)

  const unknown = await connect({ omitExecStatusFor: 'dangerous-operation', realShell: shell })
  await assert.rejects(run(unknown.id, 'dangerous-operation'), error => error.code === 'ssh/exec-status-unknown')
  assert.equal(unknown.mock.stats.commands.filter(value => value === 'dangerous-operation').length, 1)
  assert.equal(unknown.mock.stats.shells, 0)
  hub.services.aiSsh.disconnect(unknown.id)

  const dropped = await connect({ rejectExec: true, aiExecMode: 'shell', dropShellAfterInput: true })
  await assert.rejects(run(dropped.id, 'dangerous-operation'), error => error.code === 'ssh/shell-incomplete')
  assert.equal(dropped.mock.stats.commands.filter(value => value === 'dangerous-operation').length, 0)
  assert.equal(dropped.mock.stats.shells, 1, 'do not replay on an incomplete shell')
  hub.services.aiSsh.disconnect(dropped.id)

  const fpMock = await startMockServer()
  mockServers.push(fpMock)
  const fpServer = hub.services.servers.save({ server: { name: 'fingerprint', host: '127.0.0.1', port: fpMock.port, username: 'tester', auth: 'password' }, password: MOCK_PASSWORD }).server
  hub.services.ssh.connect(fpServer.id)
  let fpPending
  for (let i = 0; i < 200 && !fpPending; i++) {
    fpPending = events.find(event => event.type === 'hostkey' && !event.scope && event.serverId === fpServer.id && event.pending)?.pending
    if (!fpPending) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(fpPending)
  const originalWrite = hub.services.store.write
  try {
    hub.services.store.write = () => false
    hub.services.ssh.answerHostKey(fpServer.id, true, true, fpPending.requestId)
  } finally { hub.services.store.write = originalWrite }
  assert.ok(events.some(event => event.type === 'toast' && event.level === 'warn' && event.message.includes('保存失败')))
  await hub.services.ssh.requireReady(fpServer.id)
  hub.services.ssh.disconnect(fpServer.id)

  const aiFpMock = await startMockServer()
  mockServers.push(aiFpMock)
  const aiFpServer = hub.services.servers.save({ server: { name: 'ai-fingerprint', host: '127.0.0.1', port: aiFpMock.port, username: 'tester', auth: 'password', aiExecMode: 'shell-pty' }, password: MOCK_PASSWORD }).server
  hub.services.aiSsh.connect(aiFpServer.id)
  let aiFpPending
  for (let i = 0; i < 200 && !aiFpPending; i++) {
    aiFpPending = events.find(event => event.type === 'hostkey' && event.scope === 'ai' && event.serverId === aiFpServer.id && event.pending)?.pending
    if (!aiFpPending) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(aiFpPending)
  try {
    hub.services.store.write = () => false
    hub.services.aiSsh.answerHostKey(aiFpServer.id, true, true, aiFpPending.requestId)
  } finally { hub.services.store.write = originalWrite }
  assert.ok(events.some(event => event.type === 'toast' && event.scope === 'ai' && event.kind === 'hostkey-save-failed'))
  await hub.services.aiSsh.requireReady(aiFpServer.id)
  hub.services.aiSsh.disconnect(aiFpServer.id)
  console.log('SSH manual shell compatibility and no-replay tests passed (' + shell.join(' ') + ')')
} finally {
  disposeTools?.()
  hub.dispose()
  for (const mock of mockServers) await mock.close()
  assert.ok(dir.startsWith(join(tmpdir(), 'dsh-shell-compat-')))
  rmSync(dir, { recursive: true, force: true })
}
