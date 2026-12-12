import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { buildShellPayload } from '../lib/ssh-shell-exec.js'

const legacy = ['145', '143', '150', '157', '040'].map(value => String.fromCharCode(parseInt('0' + value.slice(0, 2), 8)) + value.slice(2)).join('')
assert.equal(legacy, '\f5\f3\r0\r7\u00040', 'the observed error matches shortened octal decoding of echo')
const available = spawnSync('busybox', ['sh', '-c', ':']).status === 0
const shell = available ? ['busybox', 'sh'] : ['/bin/sh']
// Simulate a printf whose %b interprets \\0ddd as only three octal digits.
const shim = `printf() { if [ "$1" = '%bX' ]; then command printf "${'${2}'}X"; else command printf "$@"; fi; }\n`
for (const [command, expected, status] of [
  ['echo READY', 'READY\n', 0],
  ["printf '中文 %%s %s\\n' \"a'b\"; exit 7", "中文 %s a'b\n", 7],
  ["printf 'first\\nsecond\\n'", 'first\nsecond\n', 0]
]) {
  const payload = buildShellPayload(command, 'test')
  assert.ok(!payload.includes("printf '%bX'"), 'avoid the incompatible %b octal form')
  const result = spawnSync(shell[0], shell.slice(1), { input: shim + payload, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, `\x1eDSH_test_BEGIN\x1f${expected}\x1eDSH_test_END:${status}\x1f`)
}
console.log('BusyBox legacy printf encoding regression passed (' + shell.join(' ') + ')')
