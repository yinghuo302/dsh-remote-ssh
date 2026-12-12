import { spawn, execFile } from 'node:child_process'
import { win32 } from 'node:path'

const READY = 'LSSH_SERIAL_READY'
const ERROR = 'LSSH_SERIAL_ERROR:'
const ACK = 'LSSH_SERIAL_ACK:'
const DEFAULT_TIMEOUT = 8000

// PowerShell is fixed program text; user settings are passed as environment values.
const BRIDGE = String.raw`
$ErrorActionPreference = 'Stop'
$port = $null
try {
  $port = [System.IO.Ports.SerialPort]::new()
  $port.PortName = $env:DSH_SERIAL_PORT
  $port.BaudRate = [int]$env:DSH_SERIAL_BAUD
  $port.DataBits = [int]$env:DSH_SERIAL_BITS
  $port.StopBits = if ($env:DSH_SERIAL_STOP -eq '2') { [System.IO.Ports.StopBits]::Two } else { [System.IO.Ports.StopBits]::One }
  $port.Parity = [System.Enum]::Parse([System.IO.Ports.Parity], $env:DSH_SERIAL_PARITY, $true)
  $port.Handshake = if ($env:DSH_SERIAL_RTSCTS -eq '1') { [System.IO.Ports.Handshake]::RequestToSend } else { [System.IO.Ports.Handshake]::None }
  $port.Open()
  $serial = $port.BaseStream
  $inputStream = [Console]::OpenStandardInput()
  $outputStream = [Console]::OpenStandardOutput()
  $serialBuffer = [byte[]]::new(16384)
  $inputBuffer = [byte[]]::new(16384)
  $pending = [System.IO.MemoryStream]::new()
  [Console]::Error.WriteLine('LSSH_SERIAL_READY')
  $serialRead = $serial.ReadAsync($serialBuffer, 0, $serialBuffer.Length)
  $inputRead = $inputStream.ReadAsync($inputBuffer, 0, $inputBuffer.Length)
  while ($true) {
    $tasks = [System.Threading.Tasks.Task[]]@($serialRead, $inputRead)
    $completed = [System.Threading.Tasks.Task]::WhenAny($tasks).GetAwaiter().GetResult()
    if ([object]::ReferenceEquals($completed, $serialRead)) {
      $count = $serialRead.GetAwaiter().GetResult()
      if ($count -le 0) { break }
      $outputStream.Write($serialBuffer, 0, $count)
      $outputStream.Flush()
      $serialRead = $serial.ReadAsync($serialBuffer, 0, $serialBuffer.Length)
    } else {
      $count = $inputRead.GetAwaiter().GetResult()
      if ($count -le 0) { break }
      $pending.Write($inputBuffer, 0, $count)
      $bytes = $pending.ToArray()
      $offset = 0
      while (($bytes.Length - $offset) -ge 8) {
        $id = [System.BitConverter]::ToUInt32($bytes, $offset)
        $length = [System.BitConverter]::ToUInt32($bytes, $offset + 4)
        if ($length -lt 1 -or $length -gt 16384) { throw 'Invalid serial input frame' }
        if (($bytes.Length - $offset - 8) -lt $length) { break }
        $serial.Write($bytes, $offset + 8, [int]$length)
        $serial.Flush()
        [Console]::Error.WriteLine('LSSH_SERIAL_ACK:' + $id)
        $offset += 8 + [int]$length
      }
      $pending.SetLength(0)
      if ($offset -lt $bytes.Length) { $pending.Write($bytes, $offset, $bytes.Length - $offset) }
      $inputRead = $inputStream.ReadAsync($inputBuffer, 0, $inputBuffer.Length)
    }
  }
} catch {
  [Console]::Error.WriteLine('LSSH_SERIAL_ERROR:' + $_.Exception.Message)
  exit 1
} finally {
  if ($null -ne $port) { $port.Dispose() }
}
`
export const WINDOWS_BRIDGE_SCRIPT = BRIDGE
const LIST = String.raw`[System.IO.Ports.SerialPort]::GetPortNames() | ForEach-Object { [Console]::Out.WriteLine($_) }`
const encoded = script => Buffer.from(script, 'utf16le').toString('base64')
const executable = () => win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const argumentsFor = script => ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)]

export function validateWindowsOptions(options) {
  if (!options || typeof options.path !== 'string' || !/^COM[1-9]\d{0,3}$/i.test(options.path) || Number(options.path.slice(3)) > 4096) throw new Error('串口名称须为 COM1–COM4096')
  if (!Number.isSafeInteger(options.baudRate) || options.baudRate < 300 || options.baudRate > 4000000 || ![7, 8].includes(options.dataBits) || ![1, 2].includes(options.stopBits) || !['none', 'even', 'odd'].includes(options.parity) || typeof options.rtscts !== 'boolean') throw new Error('串口参数无效')
  return { ...options, path: options.path.toUpperCase() }
}

export async function listWindowsPorts(testOptions = {}) {
  const run = testOptions.execFile || execFile
  return new Promise((resolve, reject) => {
    run(executable(), argumentsFor(LIST), { timeout: DEFAULT_TIMEOUT, maxBuffer: 65536, windowsHide: true, shell: false }, (error, stdout) => {
      if (error) return reject(new Error('无法枚举 Windows 串口：' + String(error.message || error)))
      const names = [...new Set(String(stdout).split(/\r?\n/).map(name => name.trim().toUpperCase()).filter(name => /^COM[1-9]\d{0,3}$/.test(name) && Number(name.slice(3)) <= 4096))]
      resolve(names.sort((a, b) => Number(a.slice(3)) - Number(b.slice(3))).map(path => ({ path, label: path })))
    })
  })
}

export async function openWindowsPort(input, handlers, testOptions = {}) {
  const options = validateWindowsOptions(input)
  if (!handlers || typeof handlers.onData !== 'function' || typeof handlers.onClose !== 'function') throw new TypeError('Invalid serial handlers')
  const child = (testOptions.spawn || spawn)(executable(), argumentsFor(BRIDGE), {
    windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, DSH_SERIAL_PORT: options.path, DSH_SERIAL_BAUD: String(options.baudRate), DSH_SERIAL_BITS: String(options.dataBits), DSH_SERIAL_STOP: String(options.stopBits), DSH_SERIAL_PARITY: options.parity, DSH_SERIAL_RTSCTS: options.rtscts ? '1' : '0' }
  })
  const exitWait = testOptions.exitTimeoutMs || 2000
  const timeout = testOptions.timeoutMs || DEFAULT_TIMEOUT
  let ended = false, closing = false, ready = false, fault = null, stderr = '', diagnostic = '', nextId = 0
  let closeResolve, startResolve, startReject, closePromise
  const closed = new Promise(resolve => { closeResolve = resolve })
  const started = new Promise((resolve, reject) => { startResolve = resolve; startReject = reject })
  const pending = new Map()
  const quarantine = error => Object.assign(error, { releaseAfter: closed })
  const rejectPending = error => {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error) }
    pending.clear()
  }
  const requestStop = error => {
    if (ended) return
    if (!fault) {
      fault = error
      rejectPending(error)
      if (ready && handlers.onError) handlers.onError(error)
    }
    try { child.kill() } catch { /* await close or report quarantine */ }
    if (!ready) setTimeout(() => { if (!ended) startReject(quarantine(fault)) }, exitWait).unref?.()
  }
  const timer = setTimeout(() => requestStop(new Error('打开 Windows 串口超时')), timeout)
  const finish = error => {
    if (ended) return
    ended = true
    clearTimeout(timer)
    const failure = fault || (closing ? null : error || new Error('Windows 串口进程已退出'))
    rejectPending(failure || new Error('串口已关闭'))
    if (!ready) startReject(failure || new Error('Windows 串口在打开期间关闭'))
    if (ready) handlers.onClose(failure)
    closeResolve()
  }
  child.on('error', error => { if (!child.pid) finish(error); else requestStop(error) })
  child.on('close', (code, signal) => finish(diagnostic ? new Error(diagnostic) : new Error('Windows 串口进程退出：' + (signal || code))))
  const streamError = error => { if (!closing) requestStop(error) }
  child.stdin.on('error', streamError)
  child.stdout.on('error', streamError)
  child.stderr.on('error', streamError)
  child.stdout.on('data', chunk => { if (!ended) handlers.onData(Buffer.from(chunk)) })
  child.stderr.on('data', chunk => {
    stderr += chunk.toString('utf8')
    if (stderr.length > 8192) { requestStop(new Error('串口控制消息过长')); return }
    let index
    while ((index = stderr.indexOf('\n')) >= 0) {
      const line = stderr.slice(0, index).replace(/\r$/, '')
      stderr = stderr.slice(index + 1)
      if (line === READY && !ready && !fault) { ready = true; clearTimeout(timer); startResolve() }
      else if (line.startsWith(ERROR)) diagnostic = line.slice(ERROR.length).slice(0, 400)
      else if (line.startsWith(ACK)) {
        const id = Number(line.slice(ACK.length))
        const item = pending.get(id)
        if (item) { pending.delete(id); clearTimeout(item.timer); item.resolve() }
      }
    }
  })
  await started
  const waitClosed = ms => new Promise(resolve => {
    if (ended) return resolve(true)
    const t = setTimeout(() => resolve(false), ms)
    closed.then(() => { clearTimeout(t); resolve(true) })
  })
  return {
    write(buffer) {
      if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 16384) return Promise.reject(new TypeError('Invalid serial data'))
      if (ended || closing || fault) return Promise.reject(new Error('串口已关闭'))
      const id = nextId = nextId >= 0x7fffffff ? 1 : nextId + 1
      const frame = Buffer.allocUnsafe(8 + buffer.length)
      frame.writeUInt32LE(id, 0)
      frame.writeUInt32LE(buffer.length, 4)
      buffer.copy(frame, 8)
      return new Promise((resolve, reject) => {
        const ackTimer = setTimeout(() => requestStop(new Error('Windows 串口写入确认超时，设备状态未知')), timeout)
        pending.set(id, { resolve, reject, timer: ackTimer })
        try { child.stdin.write(frame, error => { if (error) requestStop(error) }) } catch (error) { requestStop(error) }
      })
    },
    close() {
      if (ended) return Promise.resolve()
      if (closePromise) return closePromise
      closing = true
      closePromise = (async () => {
        child.stdin.end()
        if (await waitClosed(exitWait)) return
        try { child.kill() } catch { /* bounded wait below */ }
        if (await waitClosed(exitWait)) return
        throw quarantine(new Error('无法确认 Windows 串口进程已退出，设备暂时保持占用'))
      })()
      return closePromise
    }
  }
}
