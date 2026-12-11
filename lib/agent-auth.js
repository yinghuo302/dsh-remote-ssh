import { isAbsolute } from 'node:path'

export function normalizeAgentSocket(value, hub, platform = process.platform) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000-\u001f]/.test(value)) {
    throw hub.fail('input/invalid', 'SSH agent 地址无效')
  }
  const socket = value.trim()
  const isPipe = /^[/\\]{2}\.[/\\]pipe[/\\][^/\\]+$/i.test(socket)
  if (!(platform === 'win32' ? isPipe : isAbsolute(socket))) {
    throw hub.fail('input/invalid', platform === 'win32' ? 'SSH agent 地址须为 Windows OpenSSH 命名管道' : 'SSH agent socket 须使用绝对路径')
  }
  return socket
}

export function resolveAgentSocket(hub, configured, env = process.env, platform = process.platform) {
  const raw = configured || env.SSH_AUTH_SOCK || (platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : null)
  if (!raw) throw hub.fail('input/invalid', '未找到 SSH agent：请先启动 agent 并设置 DSH 宿主的 SSH_AUTH_SOCK，或在服务器设置中填写 socket 地址')
  return normalizeAgentSocket(raw, hub, platform)
}
