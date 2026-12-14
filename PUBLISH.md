# GitHub Release 发布

本仓库只发布 GitHub Release 安装包，不会自动发布 npm。发布前请确认代码已推送到默认分支，并在 `CHANGELOG.md` 的 `[Unreleased]` 下写好非空更新说明。

## 只构建（不发版）

在 GitHub Actions → **Build** → **Run workflow** 手动选择要构建的分支；push 和 pull request 不会自动触发。Linux 和 Windows 均执行干净安装与构建，Linux 还运行完整测试，并将当前 `package.json` 版本的 `.tgz` 上传为该次 Actions 的 artifact（保留 14 天）。打开该次成功的 Build 运行页面，在底部 **Artifacts** 下载 `dsh-remote-ssh-build-<提交 SHA>`，解压下载的 ZIP 即可获得 `.tgz` 插件包。它不会修改仓库的版本或更新日志、向仓库创建提交/tag、推送分支、创建 GitHub Release 或发布 npm 包；发布辅助测试会在临时目录内创建本地 Git 仓库和本地提交/tag，不会推送到 GitHub。Actions artifact 与正式 Release 附件不同。

## 发版

在 GitHub Actions → **Release** → **Run workflow** 中选择默认分支：

- `release_version`：正式版本，例如 `1.3.0`，不带 `v` 和预发布后缀；
- `mode`：通常选 `new`；只有按下述条件恢复已有发布时才选 `resume`。

工作流把 `[Unreleased]` 内容转换为带 UTC 日期的正式版本日志，同步 `package.json`，提交正式版本并原子推送分支及 `v1.3.0` tag。在 tag 指向的提交上构建测试并创建 Release，附件名称为 **`dsh-remote-ssh-1.3.0.tgz`**。Release 验证成功且默认分支未前进时，再提交下一开发版本 `1.3.1-dev.0`。下个开发版本按 patch 加一自动推导，不需要输入。

现在推送普通 tag **不会**启动该工作流；工作流使用同一次运行完成全部阶段，避免 `GITHUB_TOKEN` 创建的 tag 不触发后续工作流。需要 Actions 具备仓库写权限；若默认分支或 tag 受保护，管理员须明确配置允许该工作流身份写入，否则会安全失败，不会绕过保护。

## 失败与恢复

- 如果版本提交/tag 的原子推送之前失败，可修复后使用 `new` 重试。
- 如果 tag 已创建但构建或 Release 阶段失败，只能在默认分支仍指向该 tag 的原始提交时，使用**相同版本**和 `resume`。不得重打、移动或强推已公开 tag；需要修改代码时发布新版本。
- Release 已存在时，只有已有同名附件与验证产物字节一致才会继续，绝不自动覆盖不同附件。`resume` 可补传缺少的目标附件，并在核对附件一致后发布已有草稿；不会覆盖已有附件。构建结果不同或远端状态不明时请人工检查。
- Release 已成功但默认分支在推进开发版前被其他人修改时，自动步骤停止；请人工审查并提交下一个开发版本。若仅因临时权限或网络故障且默认分支仍为发布提交，可以使用 `resume`。
- `new` 和 `resume` 必须从默认分支运行；同仓库的发布任务串行执行。管理员应保护发版 tag 不被修改，禁止并发的人工分支操作。

版本化文件名不再兼容旧的 `releases/latest/download/dsh-remote-ssh.tgz` 固定地址；请从相应 Release 下载带版本号的附件。
