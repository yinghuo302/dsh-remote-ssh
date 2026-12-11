import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../lib/hub.js'
import * as store from '../lib/store.js'
import * as secrets from '../lib/secrets.js'
import * as servers from '../lib/servers.js'
import * as ssh from '../lib/ssh.js'
import { startMockServer, MOCK_PASSWORD } from './mock-ssh-server.mjs'

const dir = mkdtempSync(join(tmpdir(), 'dsh-sftp-lazy-'))
const mock = await startMockServer({ pwdOutput: '' })
const hub = createHub({ ctx: { webServer: { register() { return () => {} } } }, dataDir: dir })
const events = []
hub.emit = event => events.push(event)
try {
  for (const mod of [store, secrets, servers, ssh]) await mod.install(hub, hub.services)
  const { server } = hub.services.servers.save({ server: { name: 'test', host: '127.0.0.1', port: mock.port, username: 'tester', auth: 'password' }, password: MOCK_PASSWORD })
  hub.services.ssh.connect(server.id)
  let pending
  for (let i = 0; i < 100 && !pending; i++) {
    await new Promise(resolve => setTimeout(resolve, 25))
    pending = events.find(event => event.type === 'hostkey' && event.pending)?.pending
  }
  assert.ok(pending, 'host key request arrived')
  hub.services.ssh.answerHostKey(server.id, true, false, pending.requestId)
  await hub.services.ssh.requireReady(server.id)
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(mock.stats.sftpSessions, 0, 'failed pwd must not open SFTP during connection')
  assert.equal(await hub.services.ssh.getHome(server.id), '/home/tester')
  assert.equal(mock.stats.sftpSessions, 1, 'explicit home request may open SFTP')
  console.log('SFTP lazy connection tests passed')
} finally {
  hub.dispose()
  await mock.close()
  rmSync(dir, { recursive: true, force: true })
}
