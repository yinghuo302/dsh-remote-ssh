import { randomBytes } from 'node:crypto'

// The payload is one ASCII line so terminal echo cannot contain the binary markers.
export function buildShellPayload(command, nonce) {
  if (typeof command !== 'string' || command.includes('\0')) throw new Error('命令包含无效字符')
  const bytes = Buffer.from(command, 'utf8')
  if (bytes.length > 65536) throw new Error('命令超过 shell 兼容模式的 64 KiB 上限')
  const encoded = Array.from(bytes, byte => '\\0' + byte.toString(8).padStart(3, '0')).join('')
  return `printf '\\036DSH_${nonce}_BEGIN\\037'; __dsh_cmd=$(printf '%bX' '${encoded}'); __dsh_cmd=\${__dsh_cmd%X}; (eval "$__dsh_cmd") </dev/null; __dsh_status=$?; printf '\\036DSH_${nonce}_END:%d\\037' "$__dsh_status"; exit\n`
}

export function execInteractiveShell({ client, command, signal, timeoutMs, maxOutput, serverId, fail, usePty = false }) {
  return new Promise((resolve, reject) => {
    const nonce = randomBytes(16).toString('hex')
    let payload
    try { payload = buildShellPayload(command, nonce) } catch (error) { reject(fail('input/invalid', error.message, { serverId })); return }
    if (usePty && Buffer.byteLength(payload) > 3500) { reject(fail('ssh/shell-command-too-long', 'PTY shell 兼容模式下命令过长，命令未发送', { serverId })); return }
    const begin = Buffer.from(`\x1eDSH_${nonce}_BEGIN\x1f`)
    const end = Buffer.from(`\x1eDSH_${nonce}_END:`)
    const chunks = [], errors = []
    let stdoutLength = 0, stderrLength = 0, truncated = false
    let pending = Buffer.alloc(0), phase = 'begin', exitCode = null, trailingOutput = false
    let settled = false, stream = null, drainTimer = null
    const result = incomplete => ({ code: exitCode, stdout: Buffer.concat(chunks).toString('utf8'), stderr: Buffer.concat(errors).toString('utf8'), truncated, executionMode: 'shell', outputMerged: usePty, outputIncomplete: incomplete || trailingOutput })
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (drainTimer) clearTimeout(drainTimer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value)
    }
    const close = () => { try { stream?.close() } catch {} }
    const abort = () => { finish(fail('ssh/aborted', '命令已取消；远端进程可能仍在运行，不能自动重试', { serverId })); close() }
    const timer = setTimeout(() => {
      if (phase === 'done') { finish(null, result(true)); close(); return }
      finish(fail('ssh/timeout', 'shell 兼容执行超时；远端进程可能仍在运行，不能自动重试', { serverId })); close()
    }, timeoutMs)
    timer.unref?.()
    if (signal?.aborted) { abort(); return }
    signal?.addEventListener('abort', abort, { once: true })
    const append = (list, chunk, isError) => {
      const used = isError ? stderrLength : stdoutLength
      const take = Math.max(0, Math.min(chunk.length, maxOutput - used))
      if (take) list.push(chunk.subarray(0, take))
      if (isError) stderrLength += take
      else stdoutLength += take
      if (take < chunk.length) truncated = true
    }
    const parse = chunk => {
      if (phase === 'done') { if (chunk.length) trailingOutput = true; return }
      pending = Buffer.concat([pending, chunk])
      if (phase === 'begin') {
        const at = pending.indexOf(begin)
        if (at < 0) { pending = pending.subarray(Math.max(0, pending.length - begin.length + 1)); return }
        pending = pending.subarray(at + begin.length)
        phase = 'body'
      }
      if (phase === 'body') {
        const at = pending.indexOf(end)
        if (at < 0) {
          const flush = Math.max(0, pending.length - end.length + 1)
          append(chunks, pending.subarray(0, flush), false)
          pending = pending.subarray(flush)
          return
        }
        append(chunks, pending.subarray(0, at), false)
        pending = pending.subarray(at + end.length)
        phase = 'status'
      }
      if (phase === 'status') {
        const at = pending.indexOf(0x1f)
        if (at < 0) {
          if (pending.length > 3) { finish(fail('ssh/shell-protocol', 'shell 返回的退出状态无效；命令可能已执行', { serverId })); close() }
          return
        }
        const value = pending.subarray(0, at).toString('ascii')
        if (!/^(?:0|[1-9]\d{0,2})$/.test(value) || Number(value) > 255) { finish(fail('ssh/shell-protocol', 'shell 返回的退出状态无效；命令可能已执行', { serverId })); close(); return }
        exitCode = Number(value)
        phase = 'done'
        trailingOutput = pending.length > at + 1
        pending = Buffer.alloc(0)
        drainTimer = setTimeout(() => { finish(null, result(true)); close() }, 1000)
        drainTimer.unref?.()
      }
    }
    const onOpen = (error, channel) => {
      if (settled) { try { channel?.close() } catch {} return }
      if (error) {
        finish(fail('ssh/shell-open-failed', 'SSH 服务器拒绝 shell 请求：' + String(error.message || error), { serverId }))
        return
      }
      stream = channel
      channel.on('data', chunk => parse(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      channel.stderr?.on('data', chunk => append(errors, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), true))
      channel.on('error', error2 => { finish(fail('ssh/shell-failed', 'shell 通道错误，命令可能已执行：' + String(error2.message || error2), { serverId })); close() })
      channel.on('close', () => {
        if (phase !== 'done') { finish(fail('ssh/shell-incomplete', 'shell 未返回完成标记；命令可能已执行，请勿自动重试', { serverId })); return }
        finish(null, result(false))
      })
      try { channel.write(payload) } catch (error2) { finish(fail('ssh/shell-failed', 'shell 写入失败，命令可能已执行：' + String(error2.message || error2), { serverId })); close() }
    }
    try { client.shell(usePty ? { term: 'vt100', cols: 80, rows: 24 } : false, onOpen) } catch (error) { finish(fail('ssh/shell-open-failed', String(error.message || error), { serverId })) }
  })
}
