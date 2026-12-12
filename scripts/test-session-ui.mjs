import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sessionFileScope, parseSessionFileScope, routeSessionFileRequest } from '../src/client/file-scope.js'
import { markClosedSession, nextActiveSession } from '../src/client/session-tabs.js'
import { repairLayout } from '../src/client/layout-repair.js'

const scope = sessionFileScope('server-a', 'connection-a')
assert.deepEqual(parseSessionFileScope(scope), { serverId: 'server-a', connectionId: 'connection-a' })
assert.deepEqual(routeSessionFileRequest('files.list', { serverId: scope, path: '/' }), { endpoint: 'ui.session.files.list', payload: { serverId: 'server-a', connectionId: 'connection-a', path: '/' } })
assert.deepEqual(routeSessionFileRequest('transfer.beginDownload', { serverId: scope }), { endpoint: 'transfer.beginDownload', payload: { serverId: 'server-a', connectionId: 'connection-a' } })
assert.deepEqual(routeSessionFileRequest('files.list', { serverId: 'legacy' }), { endpoint: 'files.list', payload: { serverId: 'legacy' } })
const sessions = { a: { connectionId: 'a', serverId: 'one' }, b: { connectionId: 'b', serverId: 'two' } }
assert.equal(nextActiveSession(sessions, 'a', new Set()).connectionId, 'b')
assert.equal(nextActiveSession({ a: sessions.a }, 'a', new Set()), null)
assert.equal(nextActiveSession(sessions, 'a', new Set(['b'])), null)
assert.equal(nextActiveSession(sessions, 'a', new Set(), true), null)
const closed = new Set()
for (let i = 0; i < 2100; i++) markClosedSession(closed, 'id-' + i)
assert.equal(closed.size, 2048)
assert.ok(!closed.has('id-0') && closed.has('id-2099'))
const empty = repairLayout({ tabs: [], panels: [{ key: 'p', tabId: null }], ratios: [1], activeKey: 'p' })
assert.deepEqual(empty.tabs, [])
assert.deepEqual(empty.panels, [])
assert.equal(empty.activeKey, null)
assert.deepEqual(repairLayout({ tabs: [], panels: [] }).tabs, [])
const app = readFileSync(new URL('../src/client/app.js', import.meta.url), 'utf8')
assert.match(app, /role: 'tablist', 'aria-label': '连接会话'/)
assert.match(app, /SerialWorkspace/)
assert.match(app, /serial\.close/)
assert.match(app, /rpc\('ui\.session\.close', \{ connectionId \}\)/)
assert.match(app, /sessionList\.map\(session/)
const workbench = readFileSync(new URL('../src/client/workspace.js', import.meta.url), 'utf8')
assert.match(workbench, /connectionId && tab\?\.kind === 'term'/)
console.log('SSH session UI routing tests passed')
