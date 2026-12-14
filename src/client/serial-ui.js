import { createElement as e, useEffect, useRef, useState } from './react.js'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Btn, Checkbox, Field, Input, Modal, Select, Spinner, injectCss } from './ui.js'
import { errorText, rpc } from './api.js'
import { terminalTheme, useHostDark } from './appearance.js'
import { createSerialPoller, serialIdleLimit } from './serial-poller.js'

injectCss('serial-console', [
  '.lssh-serial-workspace{display:flex;flex:1;min-height:0;min-width:0;flex-direction:column}',
  '.lssh-serial-workspace[hidden]{display:none}',
  '.lssh-serial-terminal{flex:1;min-height:0;min-width:0;padding:6px;background:var(--lssh-term-bg)}',
  '.lssh-serial-info{display:flex;align-items:center;gap:8px;padding:5px 10px;border-bottom:1px solid var(--lssh-line);font-size:12px;color:var(--lssh-text-2)}',
  '.lssh-serial-info.is-error{color:var(--lssh-error)}',
  '.lssh-serial-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}',
  '.lssh-serial-note{font-size:12px;color:var(--lssh-text-2);line-height:1.5}',
  '.lssh-serial-refresh{display:flex;align-items:center;gap:8px}',
  '.lssh-serial-refresh .lssh-input,.lssh-serial-refresh .lssh-field{flex:1;min-width:0}'
].join('\n'))

function encode(bytes) {
  let value = ''
  for (let i = 0; i < bytes.length; i++) value += String.fromCharCode(bytes[i])
  return btoa(value)
}
function decode(value) {
  const binary = atob(value)
  return Uint8Array.from(binary, char => char.charCodeAt(0))
}

export function SerialDialog({ onClose, onOpen }) {
  const [ports, setPorts] = useState([])
  const [path, setPath] = useState('')
  const [baudRate, setBaudRate] = useState('115200')
  const [dataBits, setDataBits] = useState('8')
  const [stopBits, setStopBits] = useState('1')
  const [parity, setParity] = useState('none')
  const [rtscts, setRtscts] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState('')
  const mounted = useRef(true)
  const refresh = async () => {
    setLoading(true)
    try {
      const result = await rpc('serial.ports')
      if (!mounted.current) return
      const list = Array.isArray(result.ports) ? result.ports : []
      setPorts(list)
      setPath(current => current || list[0]?.path || '')
      setMessage('')
    } catch (error) { if (mounted.current) setMessage(errorText(error)) }
    finally { if (mounted.current) setLoading(false) }
  }
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false } }, [])
  const submit = async () => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      const session = await rpc('serial.open', { path, baudRate: Number(baudRate), dataBits: Number(dataBits), stopBits: Number(stopBits), parity, rtscts })
      if (mounted.current) await onOpen(session)
    } catch (error) { if (mounted.current) setMessage(errorText(error)) }
    finally { if (mounted.current) setBusy(false) }
  }
  return e(Modal, {
    title: '连接宿主串口',
    trapFocus: true,
    subtitle: '打开串口可能复位设备；请确认设备与参数。',
    onClose: busy ? undefined : onClose,
    footer: e('div', { className: 'lssh-serial-refresh' },
      e(Btn, { variant: 'ghost', onClick: onClose, disabled: busy }, '取消'),
      e(Btn, { variant: 'primary', icon: 'plug', onClick: submit, disabled: busy || !path }, busy ? '连接中…' : '连接'))
  },
  e('div', { className: 'lssh-serial-refresh' },
    e(Field, { label: '串口设备', hint: '设备位于运行 DSH 的机器，可手动输入路径。', error: message || undefined },
      e(Input, { value: path, onChange: setPath, list: 'lssh-serial-ports', placeholder: '/dev/ttyUSB0 或 COM3', disabled: busy }),
      e('datalist', { id: 'lssh-serial-ports' }, ports.map(port => e('option', { key: port.path, value: port.path }, port.label)))),
    e(Btn, { size: 'sm', variant: 'outline', onClick: refresh, disabled: loading || busy }, loading ? e(Spinner, { size: 12 }) : '刷新')),
  e('div', { className: 'lssh-serial-grid' },
    e(Field, { label: '波特率' }, e(Input, { type: 'number', min: 300, max: 4000000, value: baudRate, onChange: setBaudRate, disabled: busy })),
    e(Field, { label: '数据位' }, e(Select, { value: dataBits, onChange: setDataBits, options: ['8', '7'], disabled: busy })),
    e(Field, { label: '校验位' }, e(Select, { value: parity, onChange: setParity, options: [{ value: 'none', label: '无' }, { value: 'even', label: '偶校验' }, { value: 'odd', label: '奇校验' }], disabled: busy })),
    e(Field, { label: '停止位' }, e(Select, { value: stopBits, onChange: setStopBits, options: ['1', '2'], disabled: busy }))),
  e(Checkbox, { checked: rtscts, onChange: setRtscts, disabled: busy, label: 'RTS/CTS 硬件流控' }),
  e('p', { className: 'lssh-serial-note' }, '串口输出由工作台与获得批准的 AI 共享；不自动重连或保存输出。'))
}

export function SerialWorkspace({ session, visible, notificationsAvailable, onMissing }) {
  const dark = useHostDark()
  const [readProblem, setReadProblem] = useState('')
  const missing = useRef(onMissing)
  missing.current = onMissing
  const host = useRef(null)
  const termRef = useRef(null)
  const fitRef = useRef(null)
  const pollerRef = useRef(null)
  const previousVisible = useRef(visible)
  const notificationRef = useRef(notificationsAvailable)
  const previousNotifications = useRef(notificationsAvailable)
  notificationRef.current = notificationsAvailable
  const status = useRef(session.status)
  status.current = session.status
  useEffect(() => {
    const term = new Terminal({ cursorBlink: true, fontFamily: 'JetBrains Mono, Consolas, monospace', fontSize: 13, scrollback: 8000, theme: terminalTheme() })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host.current)
    termRef.current = term
    fitRef.current = fit
    let stopped = false
    const readController = new AbortController()
    let cursor = 0
    let dataVersion = -1
    let queued = 0
    let writeChain = Promise.resolve()
    const input = term.onData(text => {
      if (status.current !== 'connected') return
      const bytes = new TextEncoder().encode(text)
      if (!bytes.length) return
      if (queued + bytes.length > 65536) { term.write('\r\n\x1b[31m[串口发送队列已满，输入未发送]\x1b[0m\r\n'); return }
      queued += bytes.length
      writeChain = writeChain.then(async () => {
        for (let offset = 0; offset < bytes.length; offset += 16384) {
          if (stopped || status.current !== 'connected') throw new Error('串口已关闭，未发送的内容不会重放')
          await rpc('serial.write', { id: session.id, data: encode(bytes.subarray(offset, offset + 16384)) })
          if (!stopped) poller.wake()
        }
      }).catch(error => { if (!stopped) term.write('\r\n\x1b[31m[串口写入失败：' + errorText(error) + ']\x1b[0m\r\n') })
        .finally(() => { queued -= bytes.length })
    })
    const poller = createSerialPoller({
      maxIdleMs: () => serialIdleLimit(session, notificationRef.current ? 5000 : 1000),
      read: () => rpc('serial.read', { id: session.id, cursor, maxBytes: 32768 }, { signal: readController.signal, timeoutMs: 5000 }),
      onResult(result) {
        setReadProblem('')
        if (result.dropped) term.write('\r\n\x1b[33m[串口输出已超出缓冲区，部分数据丢失]\x1b[0m\r\n')
        if (result.data) term.write(decode(result.data))
        cursor = result.cursor
        if (Number.isSafeInteger(result.dataVersion)) dataVersion = result.dataVersion
      },
      onError(error) {
        setReadProblem('串口读取中断：' + errorText(error))
        if (error?.code === 'serial/not-found') { if (missing.current) void missing.current(); return false }
      }
    })
    pollerRef.current = poller
    poller.start()
    const onVisibility = () => { if (document.visibilityState === 'visible') poller.wake() }
    const onOutput = event => { if (event.detail?.id === session.id && event.detail.version > dataVersion) poller.notify(event.detail.version) }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('dsh-serial-output', onOutput)
    const resize = () => { try { if (host.current && host.current.clientWidth && host.current.clientHeight) fit.fit() } catch {} }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
    observer?.observe(host.current)
    window.addEventListener('resize', resize)
    window.requestAnimationFrame(resize)
    return () => {
      stopped = true
      poller.stop()
      readController.abort()
      if (pollerRef.current === poller) pollerRef.current = null
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('dsh-serial-output', onOutput)
      observer?.disconnect()
      window.removeEventListener('resize', resize)
      input.dispose()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [session.id])
  useEffect(() => {
    if (previousNotifications.current !== notificationsAvailable) pollerRef.current?.wake()
    previousNotifications.current = notificationsAvailable
  }, [notificationsAvailable])
  useEffect(() => { if (termRef.current) termRef.current.options.theme = terminalTheme(dark) }, [dark])
  useEffect(() => { if (termRef.current) termRef.current.options.disableStdin = session.status !== 'connected' }, [session.status])
  useEffect(() => {
    if (visible && !previousVisible.current) pollerRef.current?.wake()
    previousVisible.current = visible
    if (visible) window.requestAnimationFrame(() => { try { fitRef.current?.fit(); termRef.current?.focus() } catch {} })
  }, [visible])
  const description = session.status === 'connected' ? `${session.path} · ${session.baudRate} baud · ${session.dataBits}${session.parity === 'none' ? 'N' : session.parity === 'even' ? 'E' : 'O'}${session.stopBits}` : session.error || (session.status === 'opening' ? '正在连接…' : '串口已断开')
  return e('div', { className: 'lssh-serial-workspace', hidden: !visible },
    e('div', { className: 'lssh-serial-info' + (session.status === 'error' || readProblem ? ' is-error' : ''), role: 'status', 'aria-live': 'polite' }, readProblem || description),
    e('div', { ref: host, className: 'lssh-serial-terminal', style: { '--lssh-term-bg': terminalTheme(dark).background }, 'aria-label': '串口终端', 'aria-disabled': session.status !== 'connected' }))
}
