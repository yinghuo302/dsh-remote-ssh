import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeDependencyPaths, linkBuildDependencies } from './link-build-deps.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
try {
  assertSafeDependencyPaths(root)
  const npm = process.env.npm_execpath
  if (!npm || !/^npm(?:-cli)?(?:\.c?js)?$/i.test(basename(npm))) throw new Error('请使用 npm run setup:build（不要使用 pnpm 或 yarn 启动此步骤）。')
  const alreadyInstalled = existsSync(join(root, 'build-deps', 'node_modules'))
  const args = alreadyInstalled
    ? ['ls', '--prefix', 'build-deps', '--include=dev', '--all', '--json', '--ignore-scripts']
    : ['ci', '--prefix', 'build-deps', '--include=dev', '--ignore-scripts']
  const result = spawnSync(process.execPath, [npm, ...args], { cwd: root, stdio: alreadyInstalled ? 'ignore' : 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) {
    if (alreadyInstalled) throw new Error('现有 build-deps/node_modules 的依赖不完整或不兼容；未删除或修改，请检查并手动处理后重试。')
    process.exit(result.status || 1)
  }
  if (alreadyInstalled) console.log('复用现有构建依赖（未清空；如需严格复现请使用干净克隆）')
  const status = linkBuildDependencies(root)
  console.log(status === 'created' ? '已链接 node_modules → build-deps/node_modules' : '构建依赖链接已存在')
} catch (error) {
  console.error('[setup:build] ' + String(error.message || error))
  process.exitCode = 1
}
