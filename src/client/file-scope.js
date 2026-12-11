const PREFIX = 'ui-session:'

export function sessionFileScope(serverId, connectionId) {
  return PREFIX + encodeURIComponent(connectionId) + ':' + encodeURIComponent(serverId)
}

export function parseSessionFileScope(value) {
  if (typeof value !== 'string' || !value.startsWith(PREFIX)) return null
  const parts = value.slice(PREFIX.length).split(':')
  if (parts.length !== 2) throw new Error('无效的 SSH 会话文件范围')
  const connectionId = decodeURIComponent(parts[0])
  const serverId = decodeURIComponent(parts[1])
  if (!connectionId || !serverId) throw new Error('无效的 SSH 会话文件范围')
  return { connectionId, serverId }
}

export function routeSessionFileRequest(endpoint, payload) {
  if (!payload || typeof payload !== 'object') return { endpoint, payload }
  const binding = parseSessionFileScope(payload.serverId)
  if (!binding) return { endpoint, payload }
  if (endpoint.startsWith('files.')) return { endpoint: 'ui.session.' + endpoint, payload: { ...payload, ...binding } }
  if (endpoint === 'transfer.beginUpload' || endpoint === 'transfer.beginDownload' || endpoint === 'system.stats') return { endpoint, payload: { ...payload, ...binding } }
  return { endpoint, payload }
}
