# dsh-remote-ssh

**DeepSeek Harness 里的远程 SSH 工作台** —— 左侧栏一个入口，进去就是完整的 SSH 客户端：
多服务器管理、多标签终端（可分屏）、左侧远程文件浏览器、上传下载、在线编辑与图片/视频/音频预览。

> 会话、文件、传输全部走本机 `ssh2`，密码与私钥加密后只存在本机，不经过任何第三方服务器。
> 界面用 DSH 自己的主题 token 绘制，亮暗跟随宿主。

[![dsh-plugin](https://img.shields.io/badge/dsh--plugin-✅-green)](#安装)
[![node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)](#环境要求)

---

## 安装

在 DeepSeek Harness 里，任选一种：

```bash
# ① 设置 → 插件市场 / 添加插件，输入包名
dsh-remote-ssh

# ② 或命令行加到某个 profile
dsh plugin --profile desktop add dsh-remote-ssh
```

装好后**重启 DSH**（新增 bundle 不能热加载；升级同版本之前的改动刷新页面即可）。
左侧栏会出现「远程服务器」图标，点开就是工作台。

### 1.2.0 版本说明

当前版本为 `1.2.0`，重点更新如下：

- **可编辑远程路径**：点击面包屑右侧编辑按钮、点击完整路径，或按 `Ctrl/Cmd+L` 输入路径；支持绝对路径、相对路径、`~` / `~/子目录` 与 POSIX 归一化。
- **目录智能提示**：只提示目录，支持大小写不敏感匹配；按 `↑/↓` 选择、`Tab` 补全并继续深入、`Enter` 跳转、`Esc` 取消。跨目录提示带防抖、缓存和过期请求取消。
- **上传同名文件确认**：上传前选择「覆盖」替换远端文件，或选择「不覆盖（自动命名）」保留原文件并生成 `name (1).ext`；取消不会创建上传任务。
- **无扩展名文本文件支持**：`Caddyfile` 等配置文件现在会以纯文本编辑器打开。
- **编辑器稳定性修复**：识别不出语法高亮时使用空扩展，避免 CodeMirror 抛出 `Cannot read properties of null (reading 'extension')` 导致面板渲染失败。

完整变更记录见 [CHANGELOG.md](./CHANGELOG.md)，在线版本说明见 [GitHub Release v1.2.0](https://github.com/bobostudioPro/dsh-remote-ssh/releases/tag/v1.2.0)。

---

## AI SSH 工具（本地修改版）

在「远程服务器」工作台添加服务器后，AI 可使用 `ssh_list_servers` 查看无凭据的服务器列表及状态，使用 `ssh_connect` 发起或复用连接，再用 `ssh_exec` 执行命令并查看退出码、stdout、stderr 和截断标记；使用 `ssh_disconnect` 断开 AI 连接。首次连接的主机指纹确认、交互认证仍需用户在工作台完成。连接和执行会进入 DSH 审批流程，具体结果受当前审批策略影响。

对于拒绝 SSH `exec` 请求、但允许交互式 shell 的设备，在服务器的编辑界面将「AI 命令执行方式」手动改为「独立 shell + PTY（交互设备）」。也可根据服务器要求选择无 PTY 的独立 shell；两者不会自动互相切换。`ssh_exec` 使用独立 shell 通道执行原命令一次，不复用工作台终端，也不会自动探测或重试命令。默认服务器仍使用 SSH exec。如果设备连接后必须按回车才能出现 shell，可仅针对该服务器勾选「打开 PTY 后先发送一次回车」；默认关闭；勾选后会先发送回车，等待约 1 秒再发送命令，不能确认 shell 已就绪，也可能触发交互提示或将命令误发给它。修改服务器地址、端口或用户名后需要重新启用。结果的 `executionMode` 表明实际路径；如果需要 PTY，`outputMerged: true` 表示 stdout 和 stderr 合并，换行也可能由终端转换。兼容模式将命令的标准输入设为 `/dev/null`，需要交互输入的命令不能使用；PTY 模式有命令长度限制。非 PTY 的 stderr 可能含 shell 启动或后台进程的输出；若命令结束后通道仍不关闭，最多等待一秒并返回 `outputIncomplete: true`，后续输出可能丢失。命令出现未知结果、超时或中断时不会自动重试。远端 shell 启动脚本仍可能执行；仅对允许此行为的服务器使用。

**远程命令不受本地文件沙箱限制**，可以修改远程系统；输出可能包含敏感信息并进入会话记录。AI 与工作台使用相互独立的 SSH 连接和状态，但共享服务器配置、凭据与已保存的主机指纹；AI 连接由插件内不同 AI 会话共享，不按 AI 会话隔离。工作台选择服务器不会自动连接，需手动点击「连接」。每条命令使用独立 shell，`cd` 和环境变量不会跨命令保留。每个输出流最多 4 MiB，命令最长 120 秒；取消或超时关闭 SSH 通道，但不能保证远端进程终止。连接断开后上游插件可能自动重连，插件卸载或 DSH 退出时关闭连接。

本地源码安装：在插件管理器中选择本目录，或使用 `dsh plugin --profile <profile> add /path/to/dsh-remote-ssh`。请勿安装 npm 上同名原版来替代本地修改版。

## 宿主机串口

在工作台会话栏点击「串口」，选择或输入运行 DSH 的机器上的设备，设置波特率、数据位、校验位、停止位和 RTS/CTS 后连接。默认 **115200、8N1、无流控**；连接以独立终端标签显示，不提供 SSH 文件或磁盘功能。串口在远端主机、容器或 WSL 时，设备必须能被运行 DSH 的进程访问；浏览器电脑上的串口不会自动映射到远程宿主。

Linux 支持 `/dev/ttyUSB*`、`/dev/ttyACM*`、`/dev/ttyS*`、`/dev/ttyAMA*`、`/dev/ttyTHS*`、`/dev/rfcomm*` 及指向这些设备的 `/dev/serial/by-id/*`，需要可用的 `stty`、`/proc` 和设备访问权限；不自动提权或更改用户组。Windows 使用 `COM1`–`COM4096` 和系统 Windows PowerShell 5.1/.NET `SerialPort`；具体驱动、虚拟 COM 与物理设备仍需在目标机器验收。无需额外安装 npm 原生模块。

AI 可在审批后使用 `serial_list_ports`、`serial_list_sessions`、`serial_open`、`serial_read`、`serial_write` 和 `serial_close`；与工作台共享同一串口及输出，关闭连接会影响双方。打开或写入可能复位或控制设备，输出可能包含密码等敏感信息。插件不自动重连、重发或将串口数据写盘；数据仅在有界内存中保留，读者落后时会提示丢失。空闲时读取请求会退避，数据到达或用户输入会唤醒；事件流不可用时使用较快的轮询兜底。事件流中的串口输出通知只包含会话 ID 和版本、不包含正文或精确字节数，但事件订阅者仍可观察活动时间和大致批次数。此功能面向交互式文本，不保证二进制或长时间日志无损传输。Linux 仅防止本插件重复打开，**不保证其他进程不能同时打开设备**。

## 功能

| 模块 | 内容 |
| --- | --- |
| 服务器 | 增删改查、**测试连接**（不保存，直接给认证方式 / 主机指纹 / 耗时）、密码 / 私钥文件+口令 / 粘贴私钥 / SSH Agent 认证、本机加密存储、TOFU 指纹锁定、最近连接排序 |
| 连接 | 连接 / 断开 / 重连、`keyboard-interactive` 回退、15s keepalive、20s 超时、断线自动重连 ≤6 次（指数退避 ≤30s，可中断），重连成功后终端自动恢复、滚动历史保留 |
| 会话 | 顶层标签对应独立 SSH 连接，支持同时连接不同服务器或多次连接同一服务器；关闭最后一个会话不会自动新建 |
| 终端 | 会话内终端支持字号调整、输出搜索、复制粘贴、右键菜单、8000 行回滚、WebGL 渲染（失败回退 canvas）、跟随 DSH 应用深浅主题 |
| 文件 | 左侧常驻面板（宽度可拖拽并记忆）、可编辑路径栏与目录智能提示、面包屑、虚拟滚动列表、多选、排序、即时过滤 + 回车递归搜索、拖放到目录/面包屑移动、新建文件夹 / 重命名 / 删除 / 权限网格（rwx + setuid/setgid/sticky + 八进制 + 644/755/600/700 预设，支持批量） |
| 传输 | 上传文件 / 文件夹（拖拽外部文件也行）、单批 ≤10000 文件、8 路并发、上传同名文件前可选择覆盖或自动命名不覆盖；下载单文件走「另存为」，文件夹/多选 3 路并发；进度卡片、取消、历史、失败重试 |
| 编辑 | CodeMirror6 在线编辑（约 30 类语言的语法高亮）、`Ctrl+S` 保存、revision 冲突检测（别人改过会拦下并要求重新载入或确认覆盖）；图片/视频/音频内联预览（HTTP Range + 磁盘缓存） |
| 窗口 | 顶栏可把当前会话弹到独立浏览器窗口；切换主窗口面板不会自动关闭 SSH 会话 |
| 磁盘 | 底部「磁盘」面板实时显示每个挂载点的已用/可用/总量与占用条（≥85% 黄、≥95% 红）、内存与交换、负载、运行时长、系统与主机名；状态条胶囊显示根分区占用率，默认 5s 自动刷新 |

### SSH Agent 登录

在服务器设置的「认证方式」中选择 **SSH Agent**。先在运行 DSH 宿主的环境中启动 agent 并加载密钥（例如 `ssh-add ~/.ssh/id_ed25519`），再启动 DSH；也可以在服务器设置中明确填写 agent socket。Linux/macOS 默认使用宿主进程的 `SSH_AUTH_SOCK`；Windows 未设置时使用 OpenSSH agent 默认命名管道。容器、WSL 或远程宿主需要自行提供可访问的 socket；浏览器所在机器的 agent 不会自动传给宿主。

UI 会话与 AI 连接均使用所选服务器的 agent。只请求 agent 签名，不读取私钥，也不启用 agent forwarding；使用硬件密钥或需确认的 agent 时可能需要本机授权。连接仍执行主机指纹确认。测试连接不支持交互式二次验证，因此只用来测试单因素认证；使用 Agent 测试前须先保存服务器并正常连接，核对并记住指纹，避免在确认主机前请求 Agent 签名。

### 界面

```
┌ [服务器▾] [文件▸]  名称  user@host:port  ●已连接              [关闭会话] ┐
├ [服务器 A ×] [服务器 B ×] [+] ─────────── [快捷命令] [磁盘] [传输] ────┤
├──────────────────┬───────────────────────────────────────────────────────┤
│ 远程文件 280px   │ [终端] [notes.md]                                      │
│ 面包屑 / 工具条  ├───────────────────────────────────────────────────────┤
│ 名称        大小 │ 终端（xterm）或编辑器                                  │
├──────────────────┴───────────────────────────────────────────────────────┤
│ 共 9 项              Ctrl+Shift+F 搜索 · 字号 13px · 磁盘 36%             │
└──────────────────────────────────────────────────────────────────────────┘
```

- 服务器列表是可开关的固定侧栏，可以与文件面板同时显示；选择服务器或会话不会自动收起。
- 文件面板默认关闭；手动打开后才为当前 SSH 会话建立 SFTP 通道。切换会话会关闭面板，避免自动访问另一台服务器。单击文件会在该会话的工作区中打开文件视图。
- 顶栏「在独立窗口打开」把工作台弹到独立窗口（内嵌浏览器拦截弹窗时会自动改用系统默认浏览器打开）；独立窗口可拖到另一块屏幕，关掉后主窗口的工作区仍在。

### 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+Shift+ +` / `-` | 终端字号 |
| `Ctrl+Shift+F` | 终端输出搜索（区分大小写、上一个/下一个） |
| `Ctrl+Shift+C` / `V` | 终端复制 / 粘贴（跟随终端选择） |
| `F2` / `Delete` | 文件重命名 / 删除 |
| `F5` | 刷新文件列表 |
| `Ctrl+S` | 编辑器保存 |

---

## 安全与隐私

- 密码、私钥口令、粘贴的私钥：优先用 Electron `safeStorage`（Windows DPAPI）加密；不可用时回退 **AES-256-GCM + scrypt**，密钥由本机信息派生并存放于数据目录下的 `.key`（`0600`）。**任何凭据都不会返回给浏览器渲染层**，界面只能看到「是否已保存」。
- 主机指纹按 TOFU 处理：首次连接弹窗确认并锁定；指纹变化会阻断连接（可在确认风险后重新锁定）。
- RPC 使用宿主路由（`/dsh-remote-ssh/*`）并检查 Origin；串口 RPC 还要求提供同源 Origin。Origin 校验不是用户身份认证：请确保只有可信用户能访问 DSH Web 服务，不要将其暴露给不可信网络。媒体预览使用 HTTP + Range，不使用 `file://`。
- 除你主动连接的 SSH 服务器外，插件不与任何外部服务通信。

## 数据位置

`%USERPROFILE%\.dsh\dsh-remote-ssh\`（macOS / Linux 为 `~/.dsh/dsh-remote-ssh/`）：

| 路径 | 内容 |
| --- | --- |
| `ssh-servers.json` | 服务器清单与加密后的凭据 |
| `quick-commands.json` | 快捷命令 |
| `transfers.json` | 传输历史 |
| `media-cache/` | 媒体预览缓存（上限 512MB，LRU） |
| `logs/dsh-remote-ssh.log`、`logs/client.log` | 宿主 / 客户端日志 |

数据只在本机，不进工作区、不随知识库同步。旧预览版（`lumina-ssh` 目录）首次启动会自动迁移配置。

---

## 环境要求

- DeepSeek Harness（宿主插件 + Web 界面）
- Node.js ≥ 22
- 目标服务器开放 SSH（默认 22 端口）；支持密码与公钥认证，交互式（OTP）认证为回退支持

## 从源码构建

GitHub Release 的标签、校验、打包与发布流程见 [PUBLISH.md](./PUBLISH.md)。

发布包里只有构建产物（`host/index.js` + `client/client.js`），**运行期不装任何 npm 依赖**：`ssh2` 已被打进 `host/index.js`，其 `cpu-features` / `sshcrypto.node` 两个原生加速项在运行时解析失败会被 ssh2 自身吞掉并回退纯 JS，所以用户不需要（也不会被要求）批准任何 install 脚本。

构建依赖装在插件目录之外，避免污染运行时依赖：

```bash
mkdir dsh-remote-ssh-build && cd dsh-remote-ssh-build
pnpm init && pnpm add -D esbuild ssh2 @xterm/xterm @xterm/addon-fit @xterm/addon-search @xterm/addon-webgl \
  @codemirror/state @codemirror/view @codemirror/commands @codemirror/language @codemirror/theme-one-dark \
  @codemirror/legacy-modes @codemirror/lang-{javascript,python,html,css,json,markdown,xml,sql,cpp,java,rust,go,php}

cd ..            # 回到插件目录
npm run build    # 宿主 → host/index.js（含 ssh2），客户端 → client/client.js
npm run smoke    # 宿主离线冒烟：装配 10 个模块、检查 43 个端点
npm run check    # 发布包自检：真 http + 假 SSH 服务器，11 项全链路
```

`host/index.js` 与 `client/client.js` 都是**提交进仓库的构建产物**（用户装包时不需要构建）。


## 已知限制

- 未实现 SSH agent 转发、X11 转发、端口转发。
- TOFU 指纹按「服务器条目」记录，不按 `host:port` 共享。
- 终端分屏最多 4 面板，方向只支持整体切换（不混排）。
- 编辑器超过 1MB 关闭语法高亮，超过 5MB 不再自动载入（可下载后本地编辑）。
- 媒体预览需要宿主在线（走插件自己的同源 HTTP 路由），不是系统级 `dsh-remote-ssh://` 自定义协议。
- 独立窗口由 `window.open` 打开，需要浏览器允许弹窗；两个窗口对同一服务器各有独立标签页与 PTY（这是有意的隔离）。
- 布局恢复只针对标签/分屏结构，编辑器未保存的草稿不跨窗口恢复。

## 许可

专有软件许可，详见 [LICENSE](./LICENSE)。商业使用 / 二次分发请先联系作者。

设计文档：[docs/DESIGN.md](./docs/DESIGN.md)
