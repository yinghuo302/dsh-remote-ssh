import { realpath, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { isSameOrigin } from './util.js'
import * as linux from './serial-linux.js'
import * as windows from './serial-windows.js'

const HISTORY_LIMIT = 512 * 1024
const READ_LIMIT = 32 * 1024
const WRITE_LIMIT = 16 * 1024
const WRITE_QUEUE_LIMIT = 64 * 1024
const MAX_SESSIONS = 8
// Survives plugin HMR so an old, still-closing device cannot be reopened by a new manager.
const LEASES = Symbol.for('dsh-remote-ssh.serial.device-leases.v1')
const deviceLeases = globalThis[LEASES] || (globalThis[LEASES] = new Map())
const CLOCK = Symbol.for('dsh-remote-ssh.serial.state-clock.v1')
const stateClock = globalThis[CLOCK] || (globalThis[CLOCK] = { epoch: randomUUID(), revision: 0 })
if (typeof stateClock.epoch !== 'string') stateClock.epoch = randomUUID()

export function normalizeSerialOptions(input, fail) {
  const path = typeof input?.path === 'string' ? input.path.trim() : ''
  const baudRate = input?.baudRate === undefined ? 115200 : Number(input.baudRate)
  const dataBits = input?.dataBits === undefined ? 8 : Number(input.dataBits)
  const stopBits = input?.stopBits === undefined ? 1 : Number(input.stopBits)
  const parity = input?.parity === undefined ? 'none' : input.parity
  const rtscts = input?.rtscts === undefined ? false : input.rtscts
  if (!path || path.length > 512 || /[\u0000-\u001f]/.test(path)) throw fail('input/invalid', '串口设备路径无效')
  if (!Number.isSafeInteger(baudRate) || baudRate < 300 || baudRate > 4000000) throw fail('input/invalid', '波特率须为 300–4000000 的整数')
  if (![7, 8].includes(dataBits) || ![1, 2].includes(stopBits) || !['none', 'even', 'odd'].includes(parity) || typeof rtscts !== 'boolean') throw fail('input/invalid', '串口参数无效')
  return { path, baudRate, dataBits, stopBits, parity, rtscts }
}

export function createSerialManager(hub, overrides = {}) {
  const platform = overrides.platform || process.platform
  const backend = overrides.backend || (platform === 'linux' ? { list: linux.listLinuxPorts, open: linux.openLinuxPort } : platform === 'win32' ? { list: windows.listWindowsPorts, open: windows.openWindowsPort } : null)
  const canonicalize = overrides.canonicalize || (platform === 'win32' ? async path => path.toUpperCase() : async path => {
    if (!linux.isLinuxSerialPath(path)) throw new Error('不允许的串口设备路径')
    const resolved = await realpath(path)
    const info = await stat(resolved, { bigint: true })
    if (!info.isCharacterDevice()) throw new Error('不是字符设备')
    return { path: resolved, key: 'device:' + info.rdev.toString(), rdev: info.rdev.toString() }
  })
  const sessions = new Map()
  const devices = deviceLeases
  let disposed = false
  const fail = (code, message, details) => hub.fail(code, message, details)
  const ensureBackend = () => { if (!backend) throw fail('serial/unsupported', '仅支持 Linux 和 Windows 宿主串口') }
  const snapshot = entry => ({ id: entry.id, path: entry.options.path, ...entry.options, status: entry.status, error: entry.error || null, startCursor: entry.start, endCursor: entry.end })
  const emit = (entry, removed = false) => hub.emit({ type: 'serial-state', serial: snapshot(entry), removed, epoch: stateClock.epoch, revision: ++stateClock.revision })
  const get = id => {
    const entry = sessions.get(id)
    if (!entry) throw fail('serial/not-found', '串口会话不存在或已关闭')
    return entry
  }
  const drop = (entry, error = null) => {
    if (sessions.get(entry.id) !== entry) return
    if (entry.notifyTimer) { clearTimeout(entry.notifyTimer); entry.notifyTimer = null }
    sessions.delete(entry.id)
    if (devices.get(entry.key) === entry) devices.delete(entry.key)
    entry.status = error ? 'error' : 'closed'
    entry.error = error ? String(error.message || error).slice(0, 400) : null
    emit(entry, true)
  }
  const append = (entry, value) => {
    if (sessions.get(entry.id) !== entry || !Buffer.isBuffer(value) || !value.length) return
    entry.chunks.push(value)
    entry.dataVersion += 1
    entry.end += value.length
    entry.size += value.length
    while (entry.size > HISTORY_LIMIT) {
      const extra = entry.size - HISTORY_LIMIT
      const first = entry.chunks[0]
      const take = Math.min(extra, first.length)
      entry.start += take
      entry.size -= take
      if (take === first.length) entry.chunks.shift()
      else entry.chunks[0] = first.subarray(take)
    }
    if (!entry.notifyTimer) {
      entry.notifyTimer = setTimeout(() => {
        entry.notifyTimer = null
        if (sessions.get(entry.id) === entry) hub.emit({ type: 'serial-output', id: entry.id, version: entry.dataVersion })
      }, 50)
      entry.notifyTimer.unref?.()
    }
  }
  async function listPorts() {
    ensureBackend()
    return { ports: await backend.list() }
  }
  async function open(payload) {
    ensureBackend()
    if (disposed) throw fail('serial/closed', '串口管理器已停止')
    const options = normalizeSerialOptions(payload, fail)
    let canonical
    try { canonical = await canonicalize(options.path) } catch (error) { throw fail('serial/open-failed', '无法访问串口设备：' + String(error.code || error.message || error)) }
    const key = typeof canonical === 'string' ? canonical : canonical.key
    const devicePath = typeof canonical === 'string' ? canonical : canonical.path
    if (disposed) throw fail('serial/closed', '串口管理器已停止')
    if (devices.has(key)) throw fail('serial/busy', '该串口已由本插件打开')
    if (sessions.size >= MAX_SESSIONS) throw fail('serial/limit', '已达到串口会话数量上限')
    let finishOpen
    const entry = { id: hub.newId('serial'), key, options, status: 'opening', error: null, chunks: [], start: 0, end: 0, size: 0, dataVersion: 0, transport: null, queued: 0, writeChain: Promise.resolve(), openDone: new Promise(resolve => { finishOpen = resolve }) }
    sessions.set(entry.id, entry)
    devices.set(key, entry)
    emit(entry)
    try {
      const transport = await backend.open({ ...options, path: devicePath }, {
        onData: bytes => append(entry, bytes),
        onError: error => {
          if (sessions.get(entry.id) !== entry || entry.status === 'closing') return
          entry.status = 'error'
          entry.error = String(error?.message || '串口错误').slice(0, 400)
          emit(entry)
        },
        onClose: error => {
          if (sessions.get(entry.id) !== entry || entry.status === 'closing') return
          if (devices.get(entry.key) === entry) devices.delete(entry.key)
          entry.status = 'error'
          entry.error = String(error?.message || '串口已断开').slice(0, 400)
          emit(entry)
        }
      }, typeof canonical === 'object' ? { expectedRdev: canonical.rdev } : undefined)
      if (disposed || sessions.get(entry.id) !== entry || entry.status === 'error' || entry.status === 'closing') {
        await transport.close()
        throw fail('serial/closed', '串口在打开期间已关闭')
      }
      entry.transport = transport
      entry.status = 'connected'
      emit(entry)
      return snapshot(entry)
    } catch (error) {
      if (error?.releaseAfter && sessions.get(entry.id) === entry) {
        entry.status = 'error'
        entry.error = '无法确认串口进程退出，设备暂时保持占用'
        entry.releaseAfter = error.releaseAfter
        emit(entry)
        void Promise.resolve(error.releaseAfter).then(() => {
          if (sessions.get(entry.id) !== entry) return
          entry.releaseAfter = null
          if (devices.get(entry.key) === entry) devices.delete(entry.key)
          emit(entry)
        })
      } else drop(entry, entry.status === 'closing' ? null : error)
      throw typeof error?.code === 'string' && error.code.startsWith('serial/') ? error : fail('serial/open-failed', '打开串口失败：' + String(error.message || error))
    } finally {
      finishOpen()
    }
  }
  function list() { return { sessions: Array.from(sessions.values(), snapshot), epoch: stateClock.epoch, revision: stateClock.revision, outputNotifications: 1 } }
  function read(payload) {
    const entry = get(payload?.id)
    const cursor = payload?.cursor === undefined ? entry.start : payload.cursor
    const maxBytes = payload?.maxBytes === undefined ? READ_LIMIT : payload.maxBytes
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > entry.end || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > READ_LIMIT) throw fail('input/invalid', '读取游标或长度无效')
    const start = Math.max(cursor, entry.start)
    const length = Math.min(maxBytes, entry.end - start)
    const bytes = Buffer.concat(entry.chunks, entry.size).subarray(start - entry.start, start - entry.start + length)
    return { id: entry.id, data: bytes.toString('base64'), cursor: start + bytes.length, endCursor: entry.end, dropped: cursor < entry.start, more: start + bytes.length < entry.end, dataVersion: entry.dataVersion }
  }
  async function write(payload) {
    const entry = get(payload?.id)
    if (entry.status !== 'connected') throw fail('serial/not-connected', '串口尚未连接')
    const data = payload?.data
    if (typeof data !== 'string' || data.length > Math.ceil(WRITE_LIMIT / 3) * 4 + 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw fail('input/invalid', '串口数据必须为有效 base64')
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || bytes.length > WRITE_LIMIT) throw fail('input/invalid', '单次写入须为 1–16384 字节')
    if (entry.queued + bytes.length > WRITE_QUEUE_LIMIT) throw fail('serial/busy', '串口发送队列已满')
    entry.queued += bytes.length
    const work = entry.writeChain.then(async () => {
      if (sessions.get(entry.id) !== entry || entry.status !== 'connected') throw fail('serial/not-connected', '串口已关闭，未发送的内容不会重放')
      await entry.transport.write(bytes)
      return { id: entry.id, bytes: bytes.length }
    }).finally(() => { entry.queued -= bytes.length })
    entry.writeChain = work.catch(() => {})
    return work
  }
  async function close(payload) {
    const entry = sessions.get(payload?.id)
    if (!entry) return { closed: false }
    if (entry.releaseAfter) throw fail('serial/close-failed', '无法确认串口进程已退出，设备暂时保持占用')
    if (entry.status === 'closing') { await entry.openDone; if (entry.closeDone) await entry.closeDone; return { closed: false } }
    const wasOpening = entry.status === 'opening'
    entry.status = 'closing'
    emit(entry)
    const pending = (async () => {
      if (wasOpening) {
        await entry.openDone
        if (entry.releaseAfter) throw fail('serial/close-failed', '无法确认串口进程已退出，设备暂时保持占用')
      } else if (entry.transport) await entry.transport.close()
    })()
    entry.closeDone = pending
    try {
      await pending
      drop(entry)
      return { closed: true }
    } catch (error) {
      entry.status = 'error'
      entry.error = String(error.message || error).slice(0, 400)
      emit(entry)
      throw fail('serial/close-failed', entry.error)
    }
  }
  function dispose() {
    disposed = true
    for (const entry of Array.from(sessions.values())) {
      if (entry.status === 'opening') { entry.status = 'closing'; continue }
      if (entry.releaseAfter) { void Promise.resolve(entry.releaseAfter).then(() => drop(entry)); continue }
      if (!entry.transport) { drop(entry); continue }
      entry.status = 'closing'
      void Promise.resolve().then(() => entry.transport.close()).then(() => drop(entry), error => {
        entry.status = 'error'
        entry.error = String(error.message || error).slice(0, 400)
        if (error.releaseAfter) void Promise.resolve(error.releaseAfter).then(() => drop(entry))
      })
    }
  }
  return { listPorts, list, open, read, write, close, dispose }
}

export function install(hub, services) {
  const manager = createSerialManager(hub)
  services.serial = manager
  const fromPage = fn => (payload, req) => {
    if (!req?.headers?.origin || !isSameOrigin(req)) throw hub.fail('fs/forbidden', '串口操作仅允许同源页面访问')
    return fn(payload)
  }
  hub.rpc('serial.ports', fromPage(() => manager.listPorts()))
  hub.rpc('serial.sessions', fromPage(() => manager.list()))
  hub.rpc('serial.open', fromPage(payload => manager.open(payload)))
  hub.rpc('serial.read', fromPage(payload => manager.read(payload)))
  hub.rpc('serial.write', fromPage(payload => manager.write(payload)))
  hub.rpc('serial.close', fromPage(payload => manager.close(payload)))
  hub.onDispose(() => manager.dispose())
}
