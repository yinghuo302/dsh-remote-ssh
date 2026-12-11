# SSH Agent 认证设计

服务器记录增加 `auth: 'agent'`，可选 `agentSocket`（本机 Unix socket 或 Windows OpenSSH 命名管道）。未配置时使用 DSH 宿主进程的 `SSH_AUTH_SOCK`；Windows 未设置该变量时使用 OpenSSH 默认管道。配置只保存地址，不读取或保存 agent 私钥，不启用 agent forwarding，不把 socket 当成远端路径。现有密码和私钥记录不变。

持久 SSH 连接、独立 UI 会话、AI 连接及测试连接均使用同一 socket 解析规则。agent 不可用、未加载密钥或服务端拒绝时应返回可读错误；主机指纹校验继续在认证前执行。Agent 测试连接要求已有可信指纹，首次需先保存并正常连接确认，避免在确认前向 agent 请求签名。agent 认证允许 SSH keyboard-interactive 作为二次验证，但不自动使用此前存储的密码或私钥。进程继承的环境变量不会随外部 shell 修改而更新，需在启动 DSH 前提供；可在服务器配置中显式填写 socket。Pageant 未随发布包提供辅助程序，不宣称支持。
