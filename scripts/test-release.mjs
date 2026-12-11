import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { releaseNotes } from './release-notes.mjs'

const fixture = '# Log\n\n## 1.2.0 — 2026-12-02\n\n- One\n\n---\n\n## 1.1.0 — 2026-11-17\n\n- Old\n'
test('extract only the requested dated version', () => {
  assert.equal(releaseNotes(fixture, 'v1.2.0'), '- One\n')
  assert.equal(releaseNotes('## [2.0.0-rc.1] - 2026-01-01\n\nNew\n', 'v2.0.0-rc.1'), 'New\n')
  assert.match(releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), 'v1.2.0'), /路径栏/)
  const fenced = '## 1.2.0 — 2026-12-02\n\n```md\n## Example\ntext\n```\n\n## 1.1.0 — 2026-11-17\nold\n'
  assert.match(releaseNotes(fenced, 'v1.2.0'), /## Example\ntext\n```/)
  assert.doesNotMatch(releaseNotes(fenced, 'v1.2.0'), /old/)
})
test('reject missing, invalid, undated or empty release notes', () => {
  assert.throws(() => releaseNotes(fixture, 'v3.0.0'), /Missing/)
  assert.throws(() => releaseNotes(fixture, 'v1.2.0;echo bad'), /Invalid/)
  assert.throws(() => releaseNotes('## 1.2.0 — 2026-02-30\n\n- No\n', 'v1.2.0'), /Missing/)
  assert.throws(() => releaseNotes('## 1.2.0 — 2026-01-01\n\n', 'v1.2.0'), /Empty/)
})
