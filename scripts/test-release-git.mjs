import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const helper = readFileSync(resolve('scripts/release-version.mjs'), 'utf8')
const hasLock = existsSync(resolve('package-lock.json'))
const log = '# Changes\n\n## [Unreleased]\n\n- Test release\n\n## [1.0.0] - 2025-01-01\n\n- Earlier\n'
const pkg = version => JSON.stringify({ name: 'release-test', version }, null, 2) + '\n'
const lock = version => JSON.stringify({ version, packages: { '': { version } } }, null, 2) + '\n'
function run(cwd, command, ...args) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } })
  assert.equal(result.status, 0, `${command} ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

test('release and next dev commits preserve immutable versioned tag', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-git-test-'))
  const remote = join(dir, 'remote.git')
  const work = join(dir, 'work')
  try {
    run(dir, 'git', 'init', '--bare', '--initial-branch=main', remote)
    run(dir, 'git', 'clone', remote, work)
    run(work, 'git', 'config', 'user.name', 'Release Test')
    run(work, 'git', 'config', 'user.email', 'release-test@example.invalid')
    mkdirSync(join(work, 'scripts'))
    writeFileSync(join(work, 'scripts/release-version.mjs'), helper)
    writeFileSync(join(work, 'package.json'), pkg('1.2.0-dev.1'))
    writeFileSync(join(work, 'CHANGELOG.md'), log)
    if (hasLock) writeFileSync(join(work, 'package-lock.json'), lock('1.2.0-dev.1'))
    run(work, 'git', 'add', '.')
    run(work, 'git', 'commit', '-m', 'initial')
    run(work, 'git', 'push', 'origin', 'HEAD:refs/heads/main')
    run(work, process.execPath, 'scripts/release-version.mjs', 'prepare', '1.2.0', '2026-12-11')
    run(work, 'git', 'add', 'package.json', 'CHANGELOG.md', ...(hasLock ? ['package-lock.json'] : []))
    run(work, 'git', 'commit', '-m', 'release')
    const releaseCommit = run(work, 'git', 'rev-parse', 'HEAD')
    run(work, 'git', 'tag', '-a', 'v1.2.0', '-m', 'release')
    run(work, 'git', 'push', '--atomic', 'origin', 'HEAD:refs/heads/main', 'refs/tags/v1.2.0:refs/tags/v1.2.0')
    assert.equal(run(work, 'git', 'rev-parse', 'v1.2.0^{commit}'), releaseCommit)
    assert.equal(JSON.parse(run(work, 'git', 'show', 'v1.2.0:package.json')).version, '1.2.0')
    run(work, process.execPath, 'scripts/release-version.mjs', 'check', '1.2.0')
    run(work, process.execPath, 'scripts/release-version.mjs', 'advance', '1.2.0')
    run(work, 'git', 'add', 'package.json', ...(hasLock ? ['package-lock.json'] : []))
    run(work, 'git', 'commit', '-m', 'start dev')
    run(work, 'git', 'push', 'origin', 'HEAD:refs/heads/main')
    assert.equal(JSON.parse(readFileSync(join(work, 'package.json'), 'utf8')).version, '1.2.1-dev.0')
    assert.equal(run(work, 'git', 'rev-parse', 'v1.2.0^{commit}'), releaseCommit)
    assert.equal(JSON.parse(run(work, 'git', 'show', 'v1.2.0:package.json')).version, '1.2.0')
    if (hasLock) assert.equal(JSON.parse(readFileSync(join(work, 'package-lock.json'), 'utf8')).packages[''].version, '1.2.1-dev.0')
    const competitor = join(dir, 'competitor')
    run(dir, 'git', 'clone', remote, competitor)
    run(competitor, 'git', 'config', 'user.name', 'Release Test')
    run(competitor, 'git', 'config', 'user.email', 'release-test@example.invalid')
    writeFileSync(join(competitor, 'other.txt'), 'concurrent commit\n')
    run(competitor, 'git', 'add', 'other.txt')
    run(competitor, 'git', 'commit', '-m', 'concurrent change')
    run(competitor, 'git', 'push', 'origin', 'HEAD:refs/heads/main')
    run(work, 'git', 'commit', '--allow-empty', '-m', 'stale release')
    run(work, 'git', 'tag', '-a', 'v1.2.1', '-m', 'stale release')
    const rejected = spawnSync('git', ['push', '--atomic', 'origin', 'HEAD:refs/heads/main', 'refs/tags/v1.2.1:refs/tags/v1.2.1'], { cwd: work, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } })
    assert.notEqual(rejected.status, 0, 'concurrent branch update must reject the atomic push')
    const absent = spawnSync('git', ['ls-remote', '--exit-code', '--tags', 'origin', 'refs/tags/v1.2.1'], { cwd: work, encoding: 'utf8' })
    assert.equal(absent.status, 2, 'rejected atomic push must not publish the tag')
  } finally {
    assert.ok(dir.startsWith(join(tmpdir(), 'release-git-test-')))
    rmSync(dir, { recursive: true, force: true })
  }
})
