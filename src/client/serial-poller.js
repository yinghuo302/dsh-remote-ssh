const ACTIVE_INTERVAL = 250

// Keep idle backoff within a quarter of the 512 KiB host history at line rate.
export function serialIdleLimit(session, maximum = 1000) {
  const baudRate = Number(session?.baudRate)
  if (!Number.isFinite(baudRate) || baudRate <= 0) return ACTIVE_INTERVAL
  const dataBits = Number(session.dataBits) === 7 ? 7 : 8
  const stopBits = Number(session.stopBits) === 2 ? 2 : 1
  const bits = 1 + dataBits + stopBits + (session.parity && session.parity !== 'none' ? 1 : 0)
  return Math.max(ACTIVE_INTERVAL, Math.min(maximum, Math.floor(128 * 1024 * bits * 1000 / baudRate)))
}

// Drain buffered output immediately, then back off while the serial console is idle.
export function createSerialPoller({ read, onResult, onError, maxIdleMs = () => 1000, schedule = setTimeout, cancel = clearTimeout, now = Date.now }) {
  let stopped = false
  let busy = false
  let timer = null
  let timerDue = Infinity
  let wakePending = false
  let notificationPending = 0
  let lastStart = 0
  let delay = ACTIVE_INTERVAL

  const poll = async () => {
    if (stopped || busy) return
    busy = true
    lastStart = now()
    let next = Math.min(1000, maxIdleMs())
    let readVersion = null
    try {
      const result = await read()
      if (stopped) return
      onResult(result)
      if (Number.isSafeInteger(result.dataVersion)) readVersion = result.dataVersion
      if (result.more) { delay = ACTIVE_INTERVAL; next = 0 }
      else if (result.data) { delay = ACTIVE_INTERVAL; next = delay }
      else { delay = Math.min(maxIdleMs(), delay * 2); next = delay }
    } catch (error) {
      if (stopped) return
      if (onError(error) === false) { stopped = true; return }
      delay = ACTIVE_INTERVAL
    } finally { busy = false }
    if (stopped) return
    if (wakePending) { wakePending = false; notificationPending = 0; next = 0 }
    else if (notificationPending) {
      if (readVersion === null || readVersion < notificationPending) next = Math.min(next, Math.max(0, ACTIVE_INTERVAL - (now() - lastStart)))
      notificationPending = 0
    }
    timerDue = now() + next
    timer = schedule(() => { timer = null; timerDue = Infinity; void poll() }, next)
  }
  const wake = () => {
    if (stopped) return
    delay = ACTIVE_INTERVAL
    if (busy) { wakePending = true; return }
    if (timer !== null) { cancel(timer); timer = null; timerDue = Infinity }
    void poll()
  }
  const notify = version => {
    if (stopped || !Number.isSafeInteger(version) || version < 1) return
    delay = ACTIVE_INTERVAL
    if (busy) { notificationPending = Math.max(notificationPending, version); return }
    const target = Math.max(now(), lastStart + ACTIVE_INTERVAL)
    if (timer !== null && timerDue <= target) return
    if (timer !== null) cancel(timer)
    timerDue = target
    timer = schedule(() => { timer = null; timerDue = Infinity; void poll() }, Math.max(0, target - now()))
  }
  return {
    start: wake,
    wake,
    notify,
    stop() { stopped = true; if (timer !== null) cancel(timer); timer = null; timerDue = Infinity }
  }
}
