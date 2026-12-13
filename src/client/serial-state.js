export function canApplySerialSnapshot(snapshot, epoch, revision) {
  return !!snapshot && typeof snapshot.epoch === 'string' && Number.isSafeInteger(snapshot.revision) && (snapshot.epoch !== epoch || snapshot.revision >= revision)
}

export function isNewSerialEvent(event, epoch, revision) {
  return !!event?.serial?.id && event.epoch === epoch && Number.isSafeInteger(event.revision) && event.revision > revision
}

export function applySerialEvent(current, event) {
  const serial = event?.serial
  if (!serial?.id) return current
  if (!event.removed) return { ...current, [serial.id]: serial }
  const next = { ...current }
  delete next[serial.id]
  return next
}

export async function readStableSerialSnapshot(read, revision, attempts = 3) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const before = revision()
    const value = await read()
    if (before === revision()) return { sessions: Object.fromEntries((value.sessions || []).map(session => [session.id, session])), epoch: value.epoch, revision: value.revision, outputNotifications: value.outputNotifications === 1 }
  }
  return null
}

export function canActivateOpenedSerial(sessions, id) {
  return sessions?.[id]?.status === 'connected'
}
