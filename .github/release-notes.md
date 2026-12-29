## CipherVault 自动发布版

本地优先、端到端零知识加密的个人密码管理器：Web / PWA、Windows 桌面端与 Android 客户端共用同一密文格式与加密内核。

### 下载安装

- **Windows 桌面端**：`CipherVault-Setup-*-x64.exe`
  - NSIS 交互式安装向导，可自选安装路径（例如 `D:\CipherVault\`）
  - 密文数据保存在 `<安装目录>\data\ciphervault.cvault`，主进程不接触主密码与明文
- **Android 端**：`CipherVault-Android-*.apk`
  - 使用固定签名密钥库签名，同一签名下递增 `versionCode` 可直接覆盖安装
  - 详细版本号以 `Assets` 中文件名与安装后系统显示为准

### 亮点

- **零知识安全**：PBKDF2-HMAC-SHA256 600,000 次迭代 + AES-256-GCM 整库加密，每次保存生成全新 16-byte salt 与 12-byte 随机 IV；主密码仅驻留运行时内存，不落盘、不上传。
- **双存储模式**：默认「本地离线库」（Web IndexedDB / 桌面安装目录密文 / Android 私有文件）或「私有服务端」（Next.js + Prisma SQLite，网关口令 + 乐观锁）。
- **便捷工作台**：条目 CRUD、速记密码、密码生成器（8~64 位滑块、字符开关、排除易混淆字符、强度评估）、换密并保留最近 5 条历史密码、星标置顶、克隆、搜索 `/` 快捷键、分类切换、排序、「仅看收藏」、复制账号并打开网址、剪贴板 30 秒自动清空、5 分钟无操作自动锁定。
- **备份与导入**：Bitwarden 11 列 CSV 无损导入；`.cvault` 离线加密备份导出/导入（强制私人密码校验，支持按 id 合并或全量替换）；备份提醒。
- **PWA 离线**：Service Worker 仅缓存静态资源，绝不拦截或缓存 `/api/*`。
- **跨端一致**：`.cvault` 格式与加密参数三端统一，支持手机导出、桌面校验导入。

### 安装与安全提示

- 首次使用请在「本地离线库」模式设定主密码；**主密码无法找回**，请务必牢记并定期导出 `.cvault` 备份到多处离线介质，且备份文件不要与主密码放在一起。
- Windows 请安装到当前用户有写入权限的目录；若安装到只读受保护目录会提示更换路径。
- 校验值见附件 `SHA256SUMS.txt`，更多说明见仓库 [README.md](https://github.com/Sakura-Long/cipher-vault/blob/main/README.md) 与 [SPEC.md](https://github.com/Sakura-Long/cipher-vault/blob/main/SPEC.md)。
