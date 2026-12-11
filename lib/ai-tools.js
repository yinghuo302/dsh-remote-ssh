import { buildServerView, loadServers } from './servers.js'

const names = new Set(['ssh_connect', 'ssh_disconnect', 'ssh_exec'])
const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
}
const serverId = { type: 'string', description: 'ID from ssh_list_servers.' }
const params = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

export function registerAiTools(ctx, hub) {
  const definitions = [
    {
      name: 'ssh_list_servers',
      description: 'List saved remote SSH servers and AI connection status, without credentials. AI connections are separate from the SSH workspace.',
      parameters: params({}), output,
      async execute() {
        return { servers: loadServers(hub.services.store).map(record => ({ ...buildServerView(record), state: hub.services.aiSsh.getState(record.id) })) }
      }
    },
    {
      name: 'ssh_connect',
      description: 'Start or reuse a persistent SSH connection to a saved server. Returns immediately; first-time host key verification or interactive authentication must be completed by the user in the SSH workspace. Check status with ssh_list_servers.',
      parameters: params({ serverId }, ['serverId']), output,
      async execute(args) { return { serverId: args.serverId, state: hub.services.aiSsh.connect(args.serverId) } }
    },
    {
      name: 'ssh_disconnect',
      description: 'Disconnect the AI SSH connection and stop its automatic retries without affecting the SSH workspace connection.',
      parameters: params({ serverId }, ['serverId']), output,
      async execute(args) { return { serverId: args.serverId, state: hub.services.aiSsh.disconnect(args.serverId) } }
    },
    {
      name: 'ssh_exec',
      description: 'Execute a command on an already connected server and return stdout, stderr and exit code. Commands run outside the local sandbox; each runs in a new shell on the persistent connection, so shell state does not persist. Maximum 120 seconds and 4 MiB per output stream. Cancellation closes the channel but may not stop the remote process.',
      parameters: params({ serverId, command: { type: 'string', description: 'Remote shell command to execute.' } }, ['serverId', 'command']), output,
      timeoutMs: 125000,
      async execute(args, exec) {
        if (typeof args.command !== 'string' || !args.command.trim()) throw new Error('command must not be empty')
        if (hub.services.aiSsh.getState(args.serverId).status !== 'connected') throw new Error('Server is not connected; check ssh_list_servers and finish any host key or authentication prompt in the SSH workspace.')
        return hub.services.aiSsh.exec(args.serverId, args.command, exec.signal)
      }
    }
  ]
  const disposers = []
  try {
    for (const definition of definitions) disposers.push(ctx.tools.register(definition))
    disposers.push(ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      if (decision.kind !== 'allow' || !names.has(exec.name)) return decision
      return { kind: 'ask', reason: exec.name === 'ssh_exec' ? 'Remote SSH command execution is not confined by the local sandbox.' : exec.name === 'ssh_disconnect' ? 'Disconnect the AI SSH connection.' : 'Connect to a remote SSH server.' }
    }))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
