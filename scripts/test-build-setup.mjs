import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { assertSafeDependencyPaths, linkBuildDependencies } from './link-build-deps.mjs'
import { assertBuildResolution, assertMetafileDependencies } from './build-resolution.mjs'

const dir = mkdtempSync(join(tmpdir(), 'dsh-build-setup-'))
try {
  const good = join(dir, 'good')
  mkdirSync(join(good, 'build-deps', 'node_modules'), { recursive: true })
  assert.doesNotThrow(() => assertSafeDependencyPaths(good))
  assert.equal(linkBuildDependencies(good), 'created')
  assert.equal(linkBuildDependencies(good), 'existing')
  assert.doesNotThrow(() => assertSafeDependencyPaths(good))
  const goodPackage = join(good, 'build-deps', 'node_modules', 'test-dependency')
  mkdirSync(goodPackage)
  writeFileSync(join(goodPackage, 'index.js'), 'module.exports = 1')
  assert.doesNotThrow(() => assertBuildResolution(good, join(good, 'build-deps'), ['test-dependency']))

  const mixed = join(dir, 'mixed')
  for (const path of [join(mixed, 'node_modules', 'test-dependency'), join(mixed, 'build-deps', 'node_modules', 'test-dependency')]) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'index.js'), 'module.exports = 1')
  }
  assert.throws(() => assertBuildResolution(mixed, join(mixed, 'build-deps'), ['test-dependency']), /不一致/)
  assert.doesNotThrow(() => assertMetafileDependencies(good, join(good, 'build-deps'), { inputs: { 'build-deps/node_modules/test-dependency/index.js': {} } }))
  assert.throws(() => assertMetafileDependencies(mixed, join(mixed, 'build-deps'), { inputs: { 'node_modules/test-dependency/index.js': {} } }), /拒绝混用/)
  const nested = join(good, 'src', 'node_modules', 'test-dependency')
  mkdirSync(nested, { recursive: true })
  writeFileSync(join(nested, 'index.js'), 'module.exports = 2')
  assert.throws(() => assertMetafileDependencies(good, join(good, 'build-deps'), { inputs: { 'src/node_modules/test-dependency/index.js': {} } }), /拒绝混用/)
  const outsidePackage = join(dir, 'outside-package')
  mkdirSync(outsidePackage)
  writeFileSync(join(outsidePackage, 'index.js'), 'module.exports = 4')
  assert.throws(() => assertMetafileDependencies(good, join(good, 'build-deps'), { inputs: { '../outside-package/index.js': {} } }), /拒绝混用/)
  const fallback = join(dir, 'fallback')
  mkdirSync(join(fallback, 'build-deps', 'node_modules'), { recursive: true })
  const ancestor = join(dir, 'node_modules', 'test-dependency')
  mkdirSync(ancestor, { recursive: true })
  writeFileSync(join(ancestor, 'index.js'), 'module.exports = 3')
  assert.throws(() => assertBuildResolution(fallback, join(fallback, 'build-deps'), ['test-dependency']), /不在其 node_modules 内/)

  const aliasRoot = join(dir, 'alias-root')
  const aliasTarget = join(aliasRoot, 'build-deps', 'node_modules')
  const alias = join(dir, 'alias-to-modules')
  mkdirSync(aliasTarget, { recursive: true })
  symlinkSync(aliasTarget, alias, process.platform === 'win32' ? 'junction' : 'dir')
  symlinkSync(alias, join(aliasRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.doesNotThrow(() => assertSafeDependencyPaths(aliasRoot))
  assert.equal(linkBuildDependencies(aliasRoot), 'existing')

  const occupied = join(dir, 'occupied')
  mkdirSync(join(occupied, 'build-deps', 'node_modules'), { recursive: true })
  mkdirSync(join(occupied, 'node_modules'))
  const marker = join(occupied, 'node_modules', 'keep.txt')
  writeFileSync(marker, 'do-not-touch')
  assert.throws(() => linkBuildDependencies(occupied), /已存在且不是/)
  assert.throws(() => assertSafeDependencyPaths(occupied), /已存在且不是/)
  assert.equal(readFileSync(marker, 'utf8'), 'do-not-touch')

  const redirected = join(dir, 'redirected')
  const external = join(dir, 'external')
  mkdirSync(join(redirected, 'build-deps'), { recursive: true })
  mkdirSync(external)
  writeFileSync(join(external, 'keep.txt'), 'external-data')
  symlinkSync(external, join(redirected, 'build-deps', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => assertSafeDependencyPaths(redirected), /不是普通目录/)
  assert.equal(readFileSync(join(external, 'keep.txt'), 'utf8'), 'external-data')

  const missing = join(dir, 'missing')
  mkdirSync(missing)
  assert.throws(() => linkBuildDependencies(missing), error => error.code === 'ENOENT')

  const stale = join(dir, 'stale')
  mkdirSync(join(stale, 'build-deps', 'node_modules'), { recursive: true })
  const elsewhere = join(dir, 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, join(stale, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => linkBuildDependencies(stale), /已存在且不是/)
  assert.throws(() => assertSafeDependencyPaths(stale), /指向其他位置/)

  const cliRoot = join(dir, 'cli')
  const cliScripts = join(cliRoot, 'scripts')
  const cliModules = join(cliRoot, 'build-deps', 'node_modules')
  mkdirSync(cliScripts, { recursive: true })
  mkdirSync(cliModules, { recursive: true })
  copyFileSync(fileURLToPath(new URL('./setup-build.mjs', import.meta.url)), join(cliScripts, 'setup-build.mjs'))
  copyFileSync(fileURLToPath(new URL('./link-build-deps.mjs', import.meta.url)), join(cliScripts, 'link-build-deps.mjs'))
  writeFileSync(join(cliRoot, 'package.json'), '{"type":"module"}')
  const preserved = join(cliModules, 'user-file.txt')
  const npmLog = join(cliRoot, 'npm-log.txt')
  const fakeNpm = join(cliRoot, 'npm-cli.cjs')
  writeFileSync(preserved, 'must-survive')
  writeFileSync(fakeNpm, 'require("node:fs").appendFileSync(' + JSON.stringify(npmLog) + ', process.argv.slice(2).join(" ") + "\\n"); if (process.argv[2] === "ci") process.exit(42)')
  for (let i = 0; i < 2; i++) {
    const result = spawnSync(process.execPath, [join(cliScripts, 'setup-build.mjs')], { cwd: cliRoot, env: { ...process.env, npm_execpath: fakeNpm }, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(preserved, 'utf8'), 'must-survive')
  }
  const rejected = spawnSync(process.execPath, [join(cliScripts, 'setup-build.mjs')], { cwd: cliRoot, env: { ...process.env, npm_execpath: join(cliRoot, 'pnpm.cjs') }, encoding: 'utf8' })
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /不要使用 pnpm 或 yarn/)
  assert.equal(readFileSync(preserved, 'utf8'), 'must-survive')
  const calls = readFileSync(npmLog, 'utf8').trim().split('\n')
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => call.startsWith('ls ')), 'an existing build directory must never be sent to npm ci')
  console.log('Build dependency link and setup safety tests passed')
} finally {
  assert.ok(dir.startsWith(join(tmpdir(), 'dsh-build-setup-')))
  rmSync(dir, { recursive: true, force: true })
}
