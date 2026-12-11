import { createSshManager } from './ssh.js'

// Each entry owns one manager and therefore exactly one SSH transport.
export function createUiSessions(hub, services, createManager = createSshManager) {
  const sessions = new Map()
  function get(connectionId) {
    const entry = sessions.get(connectionId)
    if (!entry) throw hub.fail('input/invalid', 'SSH 会话不存在或已关闭', { connectionId })
    return entry
  }
  function create(serverId) {
    const connectionId = hub.newId('ssh')
    let dispose = () => {}
    const isolated = Object.create(hub)
    isolated.onDispose = fn => { dispose = fn }
    isolated.emit = event => hub.emit({ ...event, type: event.type === 'ssh' ? 'ui-session-state' : event.type, scope: 'ui-session', connectionId })
    const manager = createManager(isolated, services)
    const entry = { connectionId, serverId, manager, dispose }
    sessions.set(connectionId, entry)
    try {
      const state = manager.connect(serverId)
      return { connectionId, serverId, state }
    } catch (error) {
      sessions.delete(connectionId)
      dispose()
      throw error
    }
  }
  function close(connectionId) {
    const entry = get(connectionId)
    sessions.delete(connectionId)
    entry.manager.disconnect(entry.serverId)
    entry.dispose()
    hub.emit({ type: 'ui-session-closed', scope: 'ui-session', connectionId, serverId: entry.serverId })
    return { ok: true }
  }
  function list() {
    return Array.from(sessions.values(), entry => ({
      connectionId: entry.connectionId,
      serverId: entry.serverId,
      state: entry.manager.getState(entry.serverId),
      hostkeys: entry.manager.listPendingHostkeys(),
      auths: entry.manager.listPendingAuths()
    }))
  }
  function closeServer(serverId) {
    for (const entry of [...sessions.values()]) if (entry.serverId === serverId) close(entry.connectionId)
  }
  function dispose() {
    for (const id of [...sessions.keys()]) close(id)
  }
  hub.onDispose(dispose)
  return { create, get, close, list, closeServer }
}

export function install(hub, services) {
  const pool = createUiSessions(hub, services)
  services.uiSessions = pool
  hub.rpc('ui.session.create', payload => pool.create(payload && payload.serverId))
  hub.rpc('ui.session.list', () => ({ sessions: pool.list() }))
  hub.rpc('ui.session.close', payload => pool.close(payload && payload.connectionId))
  for (const [name, operation] of [['connect', 'connect'], ['reconnect', 'reconnect'], ['stopRetry', 'stopRetry']]) {
    hub.rpc('ui.session.' + name, payload => {
      const entry = pool.get(payload && payload.connectionId)
      return { state: entry.manager[operation](entry.serverId) }
    })
  }
  hub.rpc('ui.session.hostkey', payload => {
    const entry = pool.get(payload && payload.connectionId)
    return entry.manager.answerHostKey(entry.serverId, !!payload.accept, !!payload.remember, payload.requestId)
  })
  hub.rpc('ui.session.auth', payload => {
    const entry = pool.get(payload && payload.connectionId)
    if (payload.cancel) entry.manager.cancelAuth(entry.serverId, payload.requestId)
    else entry.manager.answerAuth(entry.serverId, payload.requestId, payload.responses || [])
    return { ok: true }
  })
  hub.rpc('ui.session.openTerminal', async payload => {
    const entry = pool.get(payload && payload.connectionId)
    const handle = await entry.manager.openShell(entry.serverId, payload)
    try { pool.get(entry.connectionId) } catch (error) { handle.close(); throw error }
    return { terminalId: handle.id, cwd: handle.cwd || null, home: handle.home || null }
  })
  for (const [endpoint, method] of [['input', 'writeTerminal'], ['resize', 'resizeTerminal'], ['closeTerminal', 'closeTerminal']]) {
    hub.rpc('ui.session.' + endpoint, payload => {
      const entry = pool.get(payload && payload.connectionId)
      if (endpoint === 'input') entry.manager[method](payload.terminalId, Buffer.from(String(payload.data || ''), 'base64'))
      else if (endpoint === 'resize') entry.manager[method](payload.terminalId, payload.cols, payload.rows)
      else entry.manager[method](payload.terminalId)
      return { ok: true }
    })
  }
}
