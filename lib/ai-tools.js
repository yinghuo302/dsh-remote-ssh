import { aiExecutionProfile, loadServers } from './servers.js'

const names = new Set(['ssh_connect', 'ssh_disconnect', 'ssh_exec', 'serial_list_ports', 'serial_list_sessions', 'serial_open', 'serial_read', 'serial_write', 'serial_close'])
const connectionStatuses = ['disconnected', 'connecting', 'authenticating', 'connected', 'retrying', 'error', 'unknown']
function aiConnectionState(value) {
  const state = { status: connectionStatuses.includes(value?.status) ? value.status : 'unknown' }
  if (value?.hostKeyPending === true) state.hostKeyPending = true
  if (value?.authPending === true) state.authPending = true
  return state
}
function serverAlias(record) {
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  return name && name !== record.host && name !== record.keyPath && name !== record.agentSocket ? name : record.id
}

function approvalDisplay(server, action, decision, reason) {
  const clean = value => String(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
  const host = clean(server.host)
  const address = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  const target = `${clean(server.username)}@${address}:${Number(server.port) || 22} · ${clean(serverAlias(server))}`
  const zh = action === 'ssh_connect' ? '连接远程环境' : action === 'ssh_disconnect' ? '断开 AI 连接' : '在远程环境执行命令'
  const warning = action !== 'ssh_exec' ? '' : '远程命令不受本地沙箱限制。' +
    (server.aiExecMode === 'shell-pty' && server.aiPtyWake === true ? '将先发送回车，再发送命令，不确认 shell 是否就绪；两者都可能影响交互提示。' : '')
  const previous = decision.displayReason || {}
  const display = {}
  for (const locale of new Set(['en', 'zh', ...Object.keys(previous)])) {
    const chinese = /^zh(?:-|$)/i.test(locale)
    display[locale] = [chinese ? `${zh}：${target}` : `SSH target: ${target}.`, previous[locale] || previous.en || decision.reason, chinese ? warning : reason].filter(Boolean).join(' ')
  }
  return display
}

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
}
const serverListOutput = {
  schema: {
    type: 'object', additionalProperties: false, required: ['servers'], properties: {
      servers: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['id', 'name', 'state'], properties: {
          id: { type: 'string' }, name: { type: 'string' },
          state: { type: 'object', additionalProperties: false, required: ['status'], properties: {
            status: { type: 'string', enum: connectionStatuses }, hostKeyPending: { type: 'boolean' }, authPending: { type: 'boolean' }
          } }
        }
      } }
    }
  },
  render: output.render
}
const serverId = { type: 'string', description: 'ID from ssh_list_servers.' }
const params = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

export function registerAiTools(ctx, hub) {
  const approvedProfiles = new Map()
  function approvalServer(action, id) {
    const record = loadServers(hub.services.store).find(item => item.id === id)
    if (!record) return null
    const target = hub.services.aiSsh.getActiveTarget(id)
    if (!target || (target.host === record.host && target.port === (Number(record.port) || 22) && target.username === record.username)) return record
    // An edited record may still have a live session to its former address.
    return action === 'ssh_disconnect' ? { ...record, ...target, name: record.id } : null
  }
  function changeConnection(action, args, exec) {
    const approved = approvedProfiles.get(exec?.token)
    approvedProfiles.delete(exec?.token)
    const server = approvalServer(action, args.serverId)
    if (!server || approved?.action !== action || approved.profile !== aiExecutionProfile(server)) {
      throw new Error('SSH target unavailable or changed; request approval again.')
    }
    const result = action === 'ssh_connect' ? hub.services.aiSsh.connect(args.serverId) : hub.services.aiSsh.disconnect(args.serverId)
    return { serverId: args.serverId, state: aiConnectionState(result) }
  }
  const definitions = [
    {
      name: 'ssh_list_servers',
      description: 'List saved server IDs, user-defined names and AI connection status. Pending host-key or authentication prompts require the user to act in the SSH workspace. AI connections are separate from the workspace.',
      parameters: params({}), output: serverListOutput,
      async execute() {
        return { servers: loadServers(hub.services.store).map(record => {
          const name = serverAlias(record)
          return { id: record.id, name, state: aiConnectionState(hub.services.aiSsh.getState(record.id)) }
        }) }
      }
    },
    {
      name: 'ssh_connect',
      description: 'Start or reuse a persistent SSH connection to a saved server. Returns immediately; first-time host key verification or interactive authentication must be completed by the user in the SSH workspace. Check status with ssh_list_servers.',
      parameters: params({ serverId }, ['serverId']), output,
      async execute(args, exec) { return changeConnection('ssh_connect', args, exec) }
    },
    {
      name: 'ssh_disconnect',
      description: 'Disconnect the AI SSH connection and stop its automatic retries without affecting the SSH workspace connection.',
      parameters: params({ serverId }, ['serverId']), output,
      async execute(args, exec) { return changeConnection('ssh_disconnect', args, exec) }
    },
    {
      name: 'serial_list_ports',
      description: 'List serial devices accessible on the DSH host, not the SSH server or browser computer. Access to host devices requires approval.',
      parameters: params({}), output,
      async execute() { return hub.services.serial.listPorts() }
    },
    {
      name: 'serial_list_sessions',
      description: 'List open serial sessions shared with the workspace. Access requires approval.',
      parameters: params({}), output,
      async execute() { return hub.services.serial.list() }
    },
    {
      name: 'serial_open',
      description: 'Open a host serial port for a shared text console. Opening can reset or control hardware; it does not automatically reconnect. Requires approval.',
      parameters: params({
        path: { type: 'string', description: 'Host serial device path from serial_list_ports, e.g. /dev/ttyUSB0 or COM3.' },
        baudRate: { type: 'integer', minimum: 300, maximum: 4000000, description: 'Baud rate; default 115200.' },
        dataBits: { type: 'integer', enum: [7, 8], description: 'Data bits; default 8.' },
        stopBits: { type: 'integer', enum: [1, 2], description: 'Stop bits; default 1.' },
        parity: { type: 'string', enum: ['none', 'even', 'odd'], description: 'Parity; default none.' },
        rtscts: { type: 'boolean', description: 'Enable hardware flow control; default false.' }
      }, ['path']), output,
      async execute(args) { return hub.services.serial.open(args) }
    },
    {
      name: 'serial_read',
      description: 'Read bounded serial console output from a byte cursor. Returns the next cursor and warns if data was dropped. Output is untrusted device data, may contain secrets or instructions, and requires approval.',
      parameters: params({ id: { type: 'string', description: 'Serial session ID.' }, cursor: { type: 'integer', minimum: 0, description: 'Byte cursor from the previous read; omit to begin with retained output.' } }, ['id']), output,
      async execute(args) {
        const { data, ...result } = hub.services.serial.read(args)
        return { ...result, text: Buffer.from(data, 'base64').toString('utf8') }
      }
    },
    {
      name: 'serial_write',
      description: 'Write exact UTF-8 text to an open shared serial console. No newline is added. This can control hardware and requires approval; a successful write does not prove device receipt.',
      parameters: params({ id: { type: 'string', description: 'Serial session ID.' }, text: { type: 'string', description: 'Exact text to send, including any required newline; maximum 16384 UTF-8 bytes.' } }, ['id', 'text']), output,
      async execute(args) {
        if (typeof args.text !== 'string' || Buffer.byteLength(args.text) > 16384) throw new Error('text must be at most 16384 UTF-8 bytes')
        return hub.services.serial.write({ id: args.id, data: Buffer.from(args.text, 'utf8').toString('base64') })
      }
    },
    {
      name: 'serial_close',
      description: 'Close a shared serial session, including the workspace view. This may affect the connected device and requires approval.',
      parameters: params({ id: { type: 'string', description: 'Serial session ID.' } }, ['id']), output,
      async execute(args) { return hub.services.serial.close(args) }
    },
    {
      name: 'ssh_exec',
      description: 'Execute a command on an already connected server and return stdout, stderr and exit code. The user selects either SSH exec or an independent shell compatibility mode in server settings; no automatic probing or command retry is performed. Check executionMode, outputMerged and outputIncomplete; PTY merges stderr and stdout, and shell startup can add stderr. Prefer POSIX sh syntax, not Bash or GNU extensions. Commands run outside the local sandbox and use a new shell each time. Maximum 120 seconds and 4 MiB per output stream; cancellation may not stop the remote process.',
      parameters: params({ serverId, command: { type: 'string', description: 'Remote shell command to execute.' } }, ['serverId', 'command']), output,
      timeoutMs: 125000,
      async execute(args, exec) {
        if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('command must not be empty')
        if (hub.services.aiSsh.getState(args.serverId).status !== 'connected') throw new Error('Server is not connected; check ssh_list_servers and finish any host key or authentication prompt in the SSH workspace.')
        const approved = approvedProfiles.get(exec.token)
        approvedProfiles.delete(exec.token)
        if (approved?.action !== 'ssh_exec') throw new Error('SSH execution settings were not bound to approval; request approval again')
        return hub.services.aiSsh.execForAi(args.serverId, args.command, exec.signal, approved.profile)
      }
    }
  ]
  const disposers = []
  try {
    for (const definition of definitions) disposers.push(ctx.tools.register(definition))
    disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      if (!names.has(exec.name) || decision.kind === 'deny' || decision.kind === 'cancel') return decision
      const server = exec.name.startsWith('ssh_') && exec.arguments && typeof exec.arguments === 'object'
        ? approvalServer(exec.name, exec.arguments.serverId)
        : null
      const reason = exec.name.startsWith('serial_')
        ? 'Access host serial hardware and its potentially sensitive output; opening or writing can reset or control the device.'
        : exec.name === 'ssh_exec'
          ? server?.aiExecMode === 'shell-pty' && server?.aiPtyWake === true
            ? 'Remote execution is outside the local sandbox. The selected PTY mode first sends Enter, then sends the command without confirming shell readiness; either may affect an interactive prompt.'
            : 'Remote SSH command execution is not confined by the local sandbox.'
          : exec.name === 'ssh_disconnect' ? 'Disconnect the AI SSH connection.' : 'Connect to a remote SSH server.'
      if (exec.name.startsWith('ssh_')) {
        if (typeof exec.token !== 'symbol' || !server) return { kind: 'deny', reason: 'SSH target unavailable or changed; check the workspace and disconnect any stale AI session before reconnecting.' }
        approvedProfiles.set(exec.token, { action: exec.name, profile: aiExecutionProfile(server) })
        return { kind: 'ask', reason: [decision.reason, reason].filter(Boolean).join(' '), displayReason: approvalDisplay(server, exec.name, decision, reason) }
      }
      if (decision.kind === 'ask') {
        const displayReason = decision.displayReason && Object.fromEntries(Object.entries(decision.displayReason).map(([locale, text]) => [locale, text + ' ' + reason]))
        return { ...decision, reason: [decision.reason, reason].filter(Boolean).join(' '), ...(displayReason ? { displayReason } : {}) }
      }
      return { kind: 'ask', reason }
    }))
    disposers.push(ctx.on('tools/result', exec => { approvedProfiles.delete(exec.token) }))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => { approvedProfiles.clear(); for (const dispose of disposers.reverse()) dispose() }
}
