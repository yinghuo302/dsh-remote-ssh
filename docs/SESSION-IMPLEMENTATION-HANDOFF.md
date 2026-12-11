# 会话改造进度

用户确认：SFTP 面板默认关闭、首次主动打开面板时建立通道；每个 SSH 标签是独立的 SSH 网络连接，关闭标签关闭对应连接，同一服务器支持多个标签。AI 连接保持隔离。

当前已做：文件面板默认关闭；连接时主目录探测不再回退 SFTP；恢复文件编辑标签在用户首次打开面板之前显示占位；设计草稿 `SSH-SESSION-DESIGN.md`；新增 `lib/ui-sessions.js` 独立连接池并接入宿主、按 connectionId 区分认证事件与答复；终端组件已有可选 connectionId 路由；`ui.session.files.*`、传输与媒体有绑定指定连接的宿主接口，已测同服务器双连接及独立认证、SFTP、下载。尚未完成：将 UI 标签生命周期接入连接池、把文件面板/编辑器/传输/媒体请求传入 connectionId、构建及浏览器验收。不要声称会话改造完成。

已发现待处理时序问题：文件下载客户端收到完整 body 后，在服务器传输状态变为 done 前立即关闭该 SSH 会话，紧随的 HTTP 请求可能出现 ECONNRESET（同一 keep-alive socket 被销毁）。集成测试目前先等待传输状态 done 才关闭，未证明该竞态修复；需在完成前解决并补立即关闭测试。

关键约束：现有 `app.js` 只在 `states[serverId]` 已连接时挂载 `Workspace`；`workspace.js` 的 terminal tab 目前只是主连接上的 shell，关闭最后一个 tab 会自动创建替补终端；`terminal.js` 用 paneKey 注册临时终端。事件及指纹/auth 队列现以 scope+serverId 为键，独立连接需加 connectionId 并保持 requestId 校验。文件面板及服务器操作现在使用 services.ssh 的 serverId 路由，不能凭全局活动 tab 隐式切换长任务。注意页面切换/组件卸载不要意外关闭会话；显式关闭 tab 或删除服务器时回收；宿主重启后失效句柄不能自动重连。此前的 `ssh_disconnect` 只影响 AI。

本地构建依赖可用 `DSH_SSH_BUILD_ROOT=/tmp/dsh-release-check-wFQa5B/build-deps npm run build`（如果临时目录消失，执行 `npm ci --prefix build-deps --ignore-scripts` 并设置绝对路径）。测试以 mock SSH 服务统计实际 TCP/SFTP 和 `scripts/integration.mjs` 为基础。宿主/客户端包替换需重启 DSH 才能加载；不要启动替代服务器。
