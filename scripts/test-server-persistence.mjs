import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createStore } from '../lib/store.js'
import { writeServers } from '../lib/servers.js'

const root = mkdtempSync(join(tmpdir(), 'dsh-persist-test-'))
try {
  const notDirectory = join(root, 'not-directory')
  writeFileSync(notDirectory, 'file')
  const store = createStore({ dataDir: notDirectory, log() {} })
  let notifications = 0
  store.watch('servers', () => { notifications++ })
  assert.equal(store.write('servers', { servers: [{ id: 'changed', aiExecMode: 'shell-pty' }] }, { requirePersistence: true }), false)
  assert.equal(notifications, 0)
  assert.deepEqual(store.read('servers'), { servers: [] }, 'failed durable write must not leave a changed in-memory mode')
  assert.throws(() => writeServers(store, [{ id: 'changed', aiExecMode: 'shell-pty' }]), error => error.code === 'fs/write-failed')
  assert.deepEqual(store.read('servers'), { servers: [] })
  assert.equal(store.write('quick', { commands: ['legacy'] }), false)
  assert.deepEqual(store.read('quick'), { commands: ['legacy'] }, 'other store callers retain their prior behavior')
  const healthyDir = join(root, 'healthy')
  const firstStore = createStore({ dataDir: healthyDir, log() {} })
  writeServers(firstStore, [{ id: 'one', aiExecMode: 'shell-pty', aiPtyWake: true }, { id: 'two', aiExecMode: 'shell-pty' }])
  const restartedStore = createStore({ dataDir: healthyDir, log() {} })
  const records = restartedStore.read('servers').servers
  assert.equal(records.find(record => record.id === 'one').aiPtyWake, true)
  assert.equal(records.find(record => record.id === 'two').aiPtyWake, undefined)
  console.log('Server settings persistence failure tests passed')
} finally {
  assert.ok(root.startsWith(join(tmpdir(), 'dsh-persist-test-')))
  rmSync(root, { recursive: true, force: true })
}
