import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { deriveNextVersion, planRelease, prepareChangelog } from './release-version.mjs'

const script = fileURLToPath(new URL('./release-version.mjs', import.meta.url))
const log = '# Changes\n\n## [Unreleased]\n\n- Real fix\n\n## [1.2.0] - 2026-01-01\n\n- Previous release\n'
const fixture = (version = '1.2.1-dev.1', changelog = log) => ({ package: JSON.stringify({ name: 'dsh-remote-ssh', version }, null, 2) + '\n', changelog })

test('prepare and advance derive the next patch development version', () => {
  assert.equal(deriveNextVersion('1.3.0'), '1.3.1-dev.0')
  const prepared = planRelease('prepare', '1.3.0', '1.3.1-dev.0', '2026-12-11', fixture())
  assert.equal(JSON.parse(prepared.package).version, '1.3.0')
  assert.match(prepared.changelog, /## \[Unreleased\]\n\n## \[1.3.0\] - 2026-12-11\n\n- Real fix/)
  assert.deepEqual(planRelease('check', '1.3.0', '1.3.1-dev.0', undefined, prepared), {})
  assert.equal(JSON.parse(planRelease('advance', '1.3.0', '1.3.1-dev.0', undefined, prepared).package).version, '1.3.1-dev.0')
})

test('reject invalid versions, notes, dates and existing release headings', () => {
  for (const value of ['01.2.3', '1.2.3-rc.1', '1.2', '1.2.3+build', '9007199254740992.0.0']) assert.throws(() => deriveNextVersion(value))
  for (const value of ['', '## [Unreleased]\n\n', '## [Unreleased]\n\n---\n', '## [Unreleased]\n- a\n## [Unreleased]\n- b\n', '## [Unreleased]\n- a\n## [1.3.0] - 2020-01-01\n- x\n']) assert.throws(() => prepareChangelog(value, '1.3.0', '2026-12-11'))
  assert.throws(() => planRelease('prepare', '1.3.0', '1.3.1-dev.0', '2026-02-30', fixture()))
  assert.throws(() => planRelease('prepare', '1.2.0', '1.2.1-dev.0', '2026-12-11', fixture('1.2.0')))
  assert.throws(() => prepareChangelog('## [Unreleased]\n- New\n\n## 1.3.0 — 2026-01-01\n- Old\n', '1.3.0', '2026-12-11'), /already exists/)
  assert.throws(() => prepareChangelog('## [Unreleased]\n- New\n\n## 2.0.0 — 2026-01-01\n- Old\n', '1.3.0', '2026-12-11'), /newer than/ )
})

test('CLI validates before writes and preserves prior notes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-release-test-'))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' })
  try {
    const initial = fixture()
    writeFileSync(join(dir, 'package.json'), initial.package)
    writeFileSync(join(dir, 'CHANGELOG.md'), initial.changelog)
    assert.notEqual(run('prepare', '1.3.0', '2026-02-30').status, 0)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), initial.package)
    assert.equal(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), initial.changelog)
    assert.equal(run('prepare', '1.3.0', '2026-12-11').status, 0)
    assert.equal(run('check', '1.3.0').status, 0)
    assert.equal(run('advance', '1.3.0').status, 0)
    assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version, '1.3.1-dev.0')
    assert.match(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), /Previous release/)
  } finally {
    assert.ok(dir.startsWith(join(tmpdir(), 'ssh-release-test-')))
    rmSync(dir, { recursive: true, force: true })
  }
})
