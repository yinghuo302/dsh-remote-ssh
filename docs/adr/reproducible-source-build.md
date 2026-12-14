# 干净克隆构建与只构建工作流

## 问题

根 `package.json` 描述可安装插件，其 host bundle 内联 ssh2 等依赖，不能要求插件使用者安装原生构建依赖或批准安装脚本。`build-deps/package.json` 是独立的、私有的锁定构建与测试依赖清单，不在发布包中；两者职责不同。现有脚本默认寻找仓库同级私有目录，README 又手工安装不完整且未锁定的依赖，导致干净克隆难以复现。根 pnpm 锁文件也残留已删除的运行时依赖，frozen 安装会失败。

GitHub Release #6 的用户日志表明真实失败点不是编译：构建和单元测试均成功，最后集成测试直接调用 AI 命令，未走新增的审批 token 流程；异常在断开 UI 后发生，未恢复连接，引发后续 22 个级联错误。必须修正测试的假宿主以模拟审批、测试未审批拒绝，并通过 finally 恢复连接；不得削弱产品审批逻辑。

## 方案

保留双清单分离运行时与构建依赖，默认从仓库内 `build-deps` 解析构建依赖，保留 `DSH_SSH_BUILD_ROOT` 显式覆盖；构建前检查 esbuild 和直接依赖解析路径，打包在内存中完成后通过 esbuild metafile 校验真实依赖输入，确认均位于目标依赖目录才写出产物，避免条件 exports、嵌套 node_modules 和常规路径优先级造成跨目录混用。提供跨平台的源码准备步骤：仅当 `build-deps/node_modules` 不存在时才用 `npm ci --prefix build-deps --include=dev --ignore-scripts` 按锁文件安装；已有构建依赖只检查并复用，不清空或删除。再以非破坏方式让源码测试能按 Node 常规模块解析找到这些依赖；已有根 `node_modules` 绝不覆盖。同步修正根 pnpm 锁与文档。构建无需手工维护兄弟目录或机器本地路径。

新增 GitHub Actions `Build`，仅允许手动触发，push 和 PR 不自动运行；只读代码权限、不保存 checkout 写凭据、不修改版本、不提交、不创建 tag、不推送、不创建 Release、不执行 npm publish；上传含当前版本的 Actions artifact 供下载。将 Release 的构建和各测试拆成独立步骤，失败时可定位，不改变现有已公开 tag 的含义或自动覆盖资产。

## 验证

在独立干净克隆里使用 Node 22+、仓库锁定依赖执行准备、构建、完整测试（包含真实本地网络、PTY 和集成测试）与打包；验证产物无需运行时依赖。对根 frozen lock、Windows junction/已有目录保护、只读构建工作流和现有 Release 进行自动化测试。必要的网络依赖和目标平台限制须明确说明，不推送、不更改用户现有 main 或远端发布 tag。
