import { constants, readSync, writeSync } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const devicePattern = /^\/dev\/(?:ttyUSB|ttyACM|ttyS|ttyAMA|ttyTHS|rfcomm)[0-9]+$/
const byIdPattern = /^\/dev\/serial\/by-id\/[^/]+$/
const ptyPattern = /^\/dev\/pts\/[0-9]+$/

export function isLinuxSerialPath(path) {
  return typeof path === 'string' && (devicePattern.test(path) || byIdPattern.test(path))
}

async function resolveDevice(path, allowPty = false) {
  if (!(isLinuxSerialPath(path) || (allowPty && typeof path === 'string' && ptyPattern.test(path)))) {
    throw new Error('Invalid serial device path')
  }
  const resolved = await realpath(path)
  if (!(devicePattern.test(resolved) || (allowPty && ptyPattern.test(path) && ptyPattern.test(resolved)))) {
    throw new Error('Serial device resolves outside permitted paths')
  }
  const info = await stat(resolved)
  if (!info.isCharacterDevice()) throw new Error('Serial device is not a character device')
  return { resolved, info }
}

export async function listLinuxPorts() {
  const paths = []
  for (const dir of ['/dev', '/dev/serial/by-id']) {
    let names
    try { names = await readdir(dir) } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue
      throw error
    }
    for (const name of names) {
      const path = `${dir}/${name}`
      if (!(devicePattern.test(path) || byIdPattern.test(path))) continue
      try {
        await resolveDevice(path)
        paths.push({ path, label: name })
      } catch (error) {
        if (error.code === 'EACCES' || error.code === 'EPERM') throw error
        // Devices may disappear while enumerating.
      }
    }
  }
  return paths.sort((a, b) => a.path.localeCompare(b.path))
}

function validate(options, handlers) {
  if (!options || typeof options !== 'object') throw new TypeError('Invalid serial options')
  if (!Number.isSafeInteger(options.baudRate) || options.baudRate <= 0 || options.baudRate > 4000000) throw new TypeError('Invalid baud rate')
  if (![7, 8].includes(options.dataBits)) throw new TypeError('Invalid data bits')
  if (![1, 2].includes(options.stopBits)) throw new TypeError('Invalid stop bits')
  if (!['none', 'even', 'odd'].includes(options.parity)) throw new TypeError('Invalid parity')
  if (typeof options.rtscts !== 'boolean') throw new TypeError('Invalid hardware flow control')
  if (!handlers || typeof handlers.onData !== 'function' || typeof handlers.onClose !== 'function') throw new TypeError('Invalid serial handlers')
}

function configure(fd, options) {
  const args = ['-F', `/proc/${process.pid}/fd/${fd}`, 'raw', '-echo', 'clocal', 'cread', `cs${options.dataBits}`,
    options.stopBits === 2 ? 'cstopb' : '-cstopb',
    options.parity === 'none' ? '-parenb' : 'parenb',
    options.parity === 'odd' ? 'parodd' : '-parodd',
    options.rtscts ? 'crtscts' : '-crtscts', 'min', '1', 'time', '0', String(options.baudRate)]
  return new Promise((resolve, reject) => {
    // Reopen the verified descriptor for stty: passing it as child stdio clears
    // O_NONBLOCK on the shared open-file description and can hang the event loop.
    const child = spawn('stty', args, { stdio: ['ignore', 'ignore', 'pipe'], shell: false })
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 5000)
    child.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk.toString().slice(0, 4096 - stderr.length) })
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (timedOut) reject(new Error('stty timed out'))
      else if (code !== 0) reject(new Error(`stty failed (${signal || code}): ${stderr.trim()}`))
      else resolve()
    })
  })
}

export async function openLinuxPort(options, handlers, testOptions = {}) {
  validate(options, handlers)
  const { resolved, info } = await resolveDevice(options.path, testOptions.allowPty === true)
  if (testOptions.expectedRdev !== undefined && String(info.rdev) !== String(testOptions.expectedRdev)) throw new Error('Serial device changed before opening')
  const file = await open(resolved, constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const actual = await file.stat()
    if (!actual.isCharacterDevice() || actual.dev !== info.dev || actual.ino !== info.ino || actual.rdev !== info.rdev) throw new Error('Serial device changed during opening')
    await configure(file.fd, options)
  } catch (error) {
    await file.close()
    throw error
  }

  let closed = false
  let closePromise
  let reading
  let writes = Promise.resolve()
  const finish = error => {
    if (closePromise) return closePromise
    closed = true
    closePromise = (async () => {
      await Promise.allSettled([reading, writes].filter(Boolean))
      let finalError = error
      try { await file.close() } catch (closeError) { finalError ||= closeError }
      handlers.onClose(finalError || null)
    })()
    return closePromise
  }
  reading = (async () => {
    const buffer = Buffer.allocUnsafe(16384)
    while (!closed) {
      try {
        // FileHandle.read can keep a libuv worker waiting on a TTY despite O_NONBLOCK.
        // The synchronous syscall returns EAGAIN immediately and remains bounded.
        const bytesRead = readSync(file.fd, buffer, 0, buffer.length, null)
        if (closed) break
        if (bytesRead === 0) throw new Error('Serial device disconnected')
        handlers.onData(Buffer.from(buffer.subarray(0, bytesRead)))
        await delay(0)
      } catch (error) {
        if (closed) break
        if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK' || error.code === 'EINTR') {
          await delay(10)
          continue
        }
        // Do not wait for finish from the read task itself.
        void finish(error)
        break
      }
    }
  })()
  return {
    write(buffer) {
      if (!Buffer.isBuffer(buffer)) return Promise.reject(new TypeError('Expected a Buffer'))
      if (closed) return Promise.reject(new Error('Serial port is closed'))
      const data = Buffer.from(buffer)
      const task = writes.then(async () => {
        let offset = 0
        let deadline = Date.now() + 5000
        while (offset < data.length) {
          if (closed) throw new Error('Serial port is closed')
          try {
            const bytesWritten = writeSync(file.fd, data, offset, data.length - offset, null)
            if (bytesWritten > 0) { offset += bytesWritten; deadline = Date.now() + 5000; continue }
          } catch (error) {
            if (!['EAGAIN', 'EWOULDBLOCK', 'EINTR'].includes(error.code)) { void finish(error); throw error }
          }
          if (Date.now() >= deadline) { const error = new Error('Serial write timed out'); void finish(error); throw error }
          await delay(10)
        }
      })
      writes = task.catch(() => {})
      return task
    },
    close() { return finish(null) },
  }
}
