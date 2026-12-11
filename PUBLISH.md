# GitHub Release 发布

此仓库只自动发布 GitHub Release 安装包，**不会发布 npm**。本插件包名仍为上游的 `dsh-remote-ssh`；不要在没有包所有权和明确授权的情况下发布同名 npm 包。

## 发版准备

1. 更新 `package.json` 的 `version`，并在 `CHANGELOG.md` 顶部新增对应版本说明，例如：

   ```markdown
   ## 1.2.1 — 2026-12-11

   - 描述本版本变更
   ```

   支持 `## [1.2.1] - 2026-12-11`；日期必须有效且内容非空。标签必须为 `v` 加上包版本（预发布也可用，例如 `v1.2.1-rc.1`）。
2. 本地执行 `npm run test:release`。完整构建依赖由 `build-deps/package-lock.json` 锁定；执行 `npm ci --prefix build-deps --ignore-scripts`，设置 `DSH_SSH_BUILD_ROOT` 为 `build-deps` 的绝对路径，确保插件根目录能解析该目录中的 `ssh2`，再执行 `npm run build`、`npm run test:ai`、`npm run test:system`、`npm run smoke`、`npm run check` 和 `node scripts/integration.mjs`。详见工作流。
3. 提交后，在用户确认发版的情况下创建并推送标签，例如：

   ```bash
   git tag v1.2.1
   git push origin main
   git push origin v1.2.1
   ```

   不要随意重打或强制覆盖已公开的标签。修改完代码但未推送标签不会触发发布。

## 工作流

推送 `v*` 标签自动触发；也可在 Actions → Release → Run workflow 输入已存在的标签。无论何种触发，验证均检出标签指向的提交，而非分支头。目标提交必须已经包含发布脚本和锁定依赖；早于这些文件的旧标签无法用新工作流构建。

`verify` 比对标签和包版本，提取对应 CHANGELOG，按锁文件安装独立构建依赖，构建并运行测试，然后用 `npm pack` 生成 `dsh-remote-ssh.tgz` 并检查包内关键文件。`release` 下载该**同一份**构建产物，检查远程标签仍指向已验证的提交，再创建 GitHub Release（预发布标签自动标为 prerelease）；前置验证失败时不会创建 Release。检查与发布之间不是原子操作，请在仓库中保护发布标签、禁止修改或删除。需要仓库允许 GitHub Actions 的 `contents: write` 权限。

发布后可从对应 Release 下载 `dsh-remote-ssh.tgz`，或使用最新正式版地址：

```text
https://github.com/yinghuo302/dsh-remote-ssh/releases/latest/download/dsh-remote-ssh.tgz
```

本工作流不触发 npm 发布，也不会自动创建或推送标签。手动重试只重新构建指定标签，依赖版本固定在该标签的锁文件中。
