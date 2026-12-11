export function markClosedSession(closedIds, id) {
  closedIds.add(id)
  if (closedIds.size > 2048) closedIds.delete(closedIds.values().next().value)
}

export function updateSessionPanel(current, connectionId, name, value) {
  if (!connectionId || !['quick', 'disks', 'transfers'].includes(name)) return current
  const panels = current[connectionId] || {}
  return { ...current, [connectionId]: { ...panels, [name]: value === undefined ? !panels[name] : !!value } }
}

export function nextActiveSession(sessions, closedId, closingIds, standalone = false) {
  if (standalone) return null
  return Object.values(sessions).find(item => item.connectionId !== closedId && !closingIds.has(item.connectionId)) || null
}
