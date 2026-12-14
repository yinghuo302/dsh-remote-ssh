import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./integration.mjs', import.meta.url))
const result = spawnSync(process.execPath, [script, '--only=1,2,3,4,5', '--inject-ai-failure'], { encoding: 'utf8', timeout: 90000, maxBuffer: 4 * 1024 * 1024 })
assert.equal(result.status, 1, result.stderr)
assert.match(result.stdout, /FAIL 4\.ai/)
for (const id of ['5.1', '5.2', '5.3']) assert.ok(result.stdout.includes('ok   ' + id + ' '), `UI connection was not restored for ${id}`)
assert.match(result.stdout, /1 失败/)
console.log('Integration test failure recovery passed')
