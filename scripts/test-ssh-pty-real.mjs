import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { execInteractiveShell } from '../lib/ssh-shell-exec.js'

const shell = spawnSync('busybox', ['sh', '-c', ':']).status === 0 ? ['busybox', 'sh', '-i'] : ['/bin/sh', '-i']
const python = String.raw`
import os, pty, select, sys
pid, master = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
while True:
    ready, _, _ = select.select([0, master], [], [], 1)
    if 0 in ready:
        data = os.read(0, 8192)
        if not data:
            break
        os.write(master, data)
    if master in ready:
        try:
            data = os.read(master, 8192)
        except OSError:
            break
        if not data:
            break
        os.write(1, data)
os.close(master)
os.waitpid(pid, 0)
`
let child
const client = { shell(options, callback) {
  assert.ok(options && options.term, 'PTY must be explicitly requested')
  child = spawn('python3', ['-u', '-c', python, ...shell], { stdio: ['pipe', 'pipe', 'pipe'] })
  const channel = new EventEmitter()
  channel.stderr = new EventEmitter()
  channel.write = data => child.stdin.write(data)
  channel.close = () => { child.stdin.end(); child.kill() }
  child.stdout.on('data', data => channel.emit('data', data))
  child.stderr.on('data', data => channel.stderr.emit('data', data))
  child.on('error', error => channel.emit('error', error))
  child.on('close', () => channel.emit('close'))
  callback(null, channel)
} }
const fail = (code, message) => Object.assign(new Error(message), { code })
try {
  for (const wakePty of [false, true]) {
    const result = await execInteractiveShell({ client, command: "printf 'hello\\n'; printf 'error\\n' >&2; exit 7", timeoutMs: 10000, maxOutput: 1024, serverId: 'test', fail, usePty: true, wakePty })
    assert.equal(result.code, 7)
    assert.equal(result.outputMerged, true)
    assert.match(result.stdout, /hello\r?\nerror\r?\n/)
    assert.equal(result.stderr, '')
    assert.ok(!result.stdout.includes('DSH_'), 'echoed command and markers must not be returned')
  }
  console.log('Real PTY shell compatibility passed (' + shell.join(' ') + ')')
} finally { if (child && child.exitCode === null && child.signalCode === null) child.kill() }
