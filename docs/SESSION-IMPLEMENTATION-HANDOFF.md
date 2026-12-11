# 会话改造进度

用户确认：SFTP 面板默认关闭、首次主动打开面板时建立通道；每个 SSH 标签是独立的 SSH 网络连接，关闭标签关闭对应连接，同一服务器支持多个标签。AI 连接保持隔离。

当前已做：文件面板默认关闭；连接时主目录探测不再回退 SFTP；恢复文件编辑标签在用户首次打开面板之前显示占位；顶层 SSH 会话标签可跨服务器并存，每个标签通过 `lib/ui-sessions.js` 对应独立连接。终端、认证、文件、传输、媒体和系统统计均显式绑定 connectionId。关闭最后一个会话不会新建连接。多窗口复用同一会话的 PTY，窗口自身不会关闭共享 PTY。已测试同服务器和不同服务器独立连接、文件与传输绑定；实际 DSH 浏览器界面仍需验收。

已处理下载完成后立即关闭会话的 ECONNRESET：会话下载使用分块响应，避免客户端在 SFTP 源仍收尾时提前复用该 HTTP 连接；集成测试覆盖下载完成后立即关闭。

关键约束：顶层标签由宿主连接池驱动，连接 ID 与服务器 ID 分离，内部终端注册表以连接 ID 隔离；会话模式禁止关闭内部终端视图和增加内部终端，关闭外层会话才回收连接。事件及指纹/auth 队列以 scope+connectionId 为键并保持 requestId 校验；文件请求将绑定编码解为明确的 serverId 和 connectionId，长任务记录创建时的连接。页面切换/组件卸载不应关闭会话；显式关闭标签或删除服务器时回收；宿主重启后失效句柄不能自动重连。`ssh_disconnect` 只影响 AI。

本地构建依赖可用 `DSH_SSH_BUILD_ROOT=/tmp/dsh-release-check-wFQa5B/build-deps npm run build`（如果临时目录消失，执行 `npm ci --prefix build-deps --ignore-scripts` 并设置绝对路径）。测试以 mock SSH 服务统计实际 TCP/SFTP 和 `scripts/integration.mjs` 为基础。宿主/客户端包替换需重启 DSH 才能加载；不要启动替代服务器。
