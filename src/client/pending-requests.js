export function pendingKey(request) {
  if (request.scope === 'ui-session') return 'ui-session:' + request.connectionId
  return (request.scope === 'ai' ? 'ai:' : 'ui:') + request.serverId
}

export function updatePending(current, request, active) {
  const next = { ...current }
  const key = pendingKey(request)
  if (active) next[key] = request
  else if (!request.requestId || next[key]?.requestId === request.requestId) delete next[key]
  return next
}

export function pendingMap(entries) {
  return entries.reduce((current, request) => updatePending(current, request, true), {})
}
