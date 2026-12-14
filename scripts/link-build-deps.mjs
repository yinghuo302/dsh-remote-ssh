import { lstatSync, readlinkSync, realpathSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function assertSafeDependencyPaths(root, platform = process.platform) {
  const buildDir = join(root, 'build-deps')
  const target = join(buildDir, 'node_modules')
  const link = join(root, 'node_modules')
  const normalize = path => platform === 'win32' ? path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').toLowerCase() : path
  const expectedBuild = join(realpathSync(root), 'build-deps')
  if (normalize(realpathSync(buildDir)) !== normalize(expectedBuild)) throw new Error('build-deps 目录不在预期位置；未安装或删除任何依赖。')
  try {
    const info = lstatSync(target)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('build-deps/node_modules 不是普通目录；为避免影响已有数据，未执行 npm ci。')
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  try {
    if (!lstatSync(link).isSymbolicLink()) throw new Error('项目根目录的 node_modules 已存在且不是 build-deps/node_modules；未作修改。请先检查并手动处理现有目录或链接。')
    const destination = resolve(dirname(link), readlinkSync(link))
    let matches = normalize(destination) === normalize(resolve(target))
    if (!matches) {
      try { matches = normalize(realpathSync(link)) === normalize(realpathSync(target)) } catch { /* broken links cannot be safely matched */ }
    }
    if (!matches) throw new Error('项目根目录的 node_modules 指向其他位置；未作修改。请先检查并手动处理现有链接。')
  } catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function linkBuildDependencies(root, platform = process.platform) {
  const target = join(root, 'build-deps', 'node_modules')
  const link = join(root, 'node_modules')
  const expected = realpathSync(target)
  let exists = true
  try { lstatSync(link) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    exists = false
  }
  if (exists) {
    let current = ''
    try { current = realpathSync(link) } catch { /* report a broken link without replacing it */ }
    const normalize = path => platform === 'win32' ? path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').toLowerCase() : path
    if (current && normalize(current) === normalize(expected)) return 'existing'
    throw new Error('项目根目录的 node_modules 已存在且不是 build-deps/node_modules；未作修改。请先检查并手动处理现有目录或链接，再重新运行 npm run setup:build。')
  }
  symlinkSync(target, link, platform === 'win32' ? 'junction' : 'dir')
  return 'created'
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const status = linkBuildDependencies(root)
    console.log(status === 'created' ? '已链接 node_modules → build-deps/node_modules' : '构建依赖链接已存在')
  } catch (error) {
    console.error('[setup:build] ' + String(error.message || error))
    process.exitCode = 1
  }
}
