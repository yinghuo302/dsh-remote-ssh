import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

function buildModules(buildRoot) {
  try { return realpathSync(join(buildRoot, 'node_modules')) } catch (error) {
    throw new Error(`无法找到 ${buildRoot} 的构建依赖；请先运行 npm run setup:build。`, { cause: error })
  }
}

function inside(parent, file) {
  const rel = relative(parent, file)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

// esbuild checks the source tree before nodePaths, so reject mixed dependency roots.
export function assertBuildResolution(root, buildRoot, specifiers) {
  const modules = buildModules(buildRoot)
  const fromProject = createRequire(join(root, 'package.json'))
  const fromBuild = createRequire(join(buildRoot, 'package.json'))
  for (const specifier of specifiers) {
    let expected
    try { expected = realpathSync(fromBuild.resolve(specifier)) } catch (error) {
      throw new Error(`构建目录 ${buildRoot} 缺少 ${specifier}；请检查锁定依赖。`, { cause: error })
    }
    if (!inside(modules, expected)) throw new Error(`构建目录解析到的 ${specifier} 不在其 node_modules 内；请检查 DSH_SSH_BUILD_ROOT。`)
    let actual
    try { actual = realpathSync(fromProject.resolve(specifier)) } catch (error) {
      if (error.code === 'MODULE_NOT_FOUND') continue
      throw error
    }
    const normalize = path => process.platform === 'win32' ? path.toLowerCase() : path
    if (normalize(actual) !== normalize(expected)) {
      throw new Error(`项目解析到的 ${specifier} 与构建目录不一致；请检查 node_modules 和 DSH_SSH_BUILD_ROOT，未覆盖任何目录。`)
    }
  }
}

// The metafile records esbuild's actual browser/import-condition resolution.
export function assertMetafileDependencies(root, buildRoot, metafile) {
  const modules = buildModules(buildRoot)
  const project = realpathSync(root)
  for (const input of Object.keys(metafile.inputs || {})) {
    const actual = realpathSync(resolve(root, input))
    const isDependencyPath = /(?:^|[\\/])node_modules[\\/]/.test(input)
    if (inside(modules, actual)) continue
    if (!isDependencyPath && inside(project, actual)) continue
    throw new Error(`实际构建输入 ${input} 不属于项目源码或指定构建目录，已拒绝混用依赖。`)
  }
}
