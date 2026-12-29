# CipherVault · 私有零知识密码库

CipherVault 是一个**本地优先、端到端零知识加密**的个人密码管理器，提供 Web / PWA、Windows 桌面端（Electron）与 Android（Capacitor）三种客户端。所有密码条目都在你的设备本地加密为一个整体密文包（`EncryptedEnvelope`），主密码永不上传、永不落盘，服务端即使被访问也无法获知条目数量、平台名称或任何字段内容。

## 功能特性

- **零知识整库加密**：`PBKDF2-HMAC-SHA256`（600,000 次迭代）+ `AES-256-GCM`，每次保存强制生成全新 16-byte salt 与 12-byte 随机 IV，AES-GCM AuthTag 防篡改。
- **双存储模式**：
  - **本地离线库（默认）**：免网关口令，密文仅保存在本机——Web 端为 IndexedDB，Windows 桌面端为 `<安装目录>\data\ciphervault.cvault`，Android 端为应用私有目录文件。
  - **私有服务端**：Next.js API + Prisma + SQLite，只保存一条整库密文，网关口令校验 + 基于 IP 的内存限流 + `revision` 乐观锁防覆盖。
- **密码群工作台**：
  - 四大分类（`01-核心基建`、`02-金融支付`、`03-开发与业务`、`04-日常低频`），分类快捷切换、实时模糊检索（`/` 快捷键聚焦、一键清空）、最近更新/名称排序、仅看收藏。
  - 新建/编辑/删除条目、**速记密码**快捷模式、星标收藏置顶、一键克隆、一键换密（自动保留最近 5 条历史密码，支持查看/复制）。
  - 密码与隐藏自定义字段明文眼睛切换、一键复制、复制账号并打开网址；剪贴板 30 秒自动清空；5 分钟无操作自动锁定并清空内存。
  - 密码生成器：8~64 位长度滑块、大小写/数字/符号开关、排除易混淆字符 `0O1lI`，实时强度评估。
- **导入与备份**：
  - 无损导入 Bitwarden 11 列标准 CSV（保留前导零、逗号、双引号、多行备注与特殊字符）。
  - 导出/导入 `.cvault` 离线加密备份：导入时强制输入该备份的私人密码并在本地校验解密，密码错误或密文篡改一律拒绝；解锁状态下支持「按条目 id 合并」或「全量替换」。
  - 备份提醒横幅：记录最近一次 `.cvault` 导出时间，超过 7 天或从未导出时提醒。
- **跨端统一**：Windows、Android 与 Web 共用同一 `EncryptedEnvelope` JSON 格式、同一套 Web Crypto 参数与加解密内核。
- **PWA 离线可用**：Service Worker 仅缓存同源静态资源与页面壳，`/api/*`、非 GET 与跨域请求全部直接透传网络，绝不缓存接口密文包。

## 安全模型

- **主密码**：只存在于运行时内存（React 状态），不写入 `localStorage`、`sessionStorage`、Cookie、IndexedDB、SQLite 或任何网络请求。页面刷新、手动锁定或 5 分钟无操作后即销毁。
- **本地持久化**：仅保存经过校验的 `EncryptedEnvelope`（`version`、`kdf`、`iterations`、`salt`、`iv`、`ciphertext`、`revision`、`updatedAt`）；任何明文 `VaultItem[]` 或含主密码的对象都会被存储层拒绝。
- **`.cvault` 备份**：仅包含密文载荷与必要传输字段（加密参数、`revision`、`updatedAt`），不含条目数、名称、账号、密码或字段等明文业务元数据。跨设备传输时仍建议让备份文件与主密码走不同渠道。
- **服务端**：SQLite 单表 `VaultStorage` 只保存一条密文记录；所有 API 响应禁用缓存；`PUT /api/vault` 必须携带 `baseRevision`，版本冲突返回 `409` 并拒绝覆盖。
- **请务必牢记主密码**：零知识设计下没有找回后门；主密码遗失后只能依靠自己保存的 `.cvault` 备份恢复（且备份同样需要对应私人密码）。请把 `.cvault` 多介质离线备份，不要与主密码存放在一起。

## 技术栈

- **前端**：Next.js 16（App Router）+ React 19 + TypeScript + Tailwind CSS 4
- **密码学**：浏览器原生 Web Crypto API（零第三方加密库）
- **服务端**：Prisma 7 + SQLite（`@prisma/adapter-libsql`）
- **桌面端**：Electron + electron-builder（Windows NSIS 交互式安装包）
- **Android 端**：Capacitor 7 + Android SDK 35
- **PWA**：Web App Manifest + 极简 Service Worker

## 快速开始

### 环境要求

- Node.js 20+（推荐 22 LTS）与 npm
- 可选：Windows 环境用于构建桌面安装包；JDK 21 + Android SDK 35 用于构建 Android APK；Docker + Nginx 用于私有服务端部署

### 本地运行（本地离线库模式，免网关口令）

```bash
npm install --registry=https://registry.npmmirror.com
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
npx prisma generate
npm run dev
```

打开 <http://localhost:3000>，默认进入「本地离线库」模式，首次使用时设定主密码即可开始使用。

生产模式本地运行：

```bash
npm run build
npx next start -H 127.0.0.1 -p 3000
```

> 提示：`next start` 不带 `-H 127.0.0.1` 时默认监听全部网卡；只在本机使用时建议显式绑定回环地址，仅通过 <http://localhost:3000> 访问。浏览器要求安全上下文（`localhost` 或 HTTPS）才能启用 Web Crypto 与 IndexedDB。

### 私有服务端模式

在 `.env` 中配置：

```dotenv
ACCESS_GATE_TOKEN=请替换为足够长的高强度随机字符串
DATABASE_URL="file:./storage/ciphervault.db"
```

初始化数据库并启动：

```bash
npx prisma generate
npx prisma db push        # 也可省略，首次请求会自动建表
npm run build && npx next start -H 127.0.0.1 -p 3000
```

在解锁页切换到「私有服务端」，输入网关口令与主密码，即可将整库密文包保存到本机 SQLite。接口契约详见 [SPEC.md](./SPEC.md)。

## 测试与检查

```bash
npx prisma generate
npx tsc --noEmit
npm run lint
npm test
npm run build
node scripts/build-static.mjs   # 纯静态导出到 out/（临时移开 API 路由并在结束后恢复）
```

`npm test` 使用 Node 内置 `node:test` 与 `node:assert`，零外部测试框架依赖，覆盖加解密往返与篡改拒绝、CSV 无损解析、条目 CRUD、收藏/克隆/排序、强密码与强度评估、`.cvault` 私人密码校验与合并/替换策略、IndexedDB / Electron 存储边界不落明文等。

## 部署（Docker + Nginx）

1. 复制 `.env.example` 为 `.env` 并设置强随机 `ACCESS_GATE_TOKEN`。
2. 启动容器：

   ```bash
   docker compose up -d --build
   ```

   `docker-compose.yml` 将容器 `3000` 端口仅绑定到宿主机 `127.0.0.1:3002`，挂载 `./storage:/app/storage` 持久化 SQLite，并限制内存 `256m`。
3. 参照 `nginx/cipher-vault.conf` 配置 Nginx HTTPS 反向代理（替换域名与证书路径），反向代理指向 `http://127.0.0.1:3002`，强制 HTTPS 并传递 `X-Real-IP` / `X-Forwarded-For`。

> 不要将 Node 端口直接暴露到公网；公网访问请统一经 Nginx HTTPS。移动端浏览器同样需要 HTTPS 或 `localhost` 才能使用 Web Crypto 与 IndexedDB；首次访问后可「添加到主屏幕」离线使用（Service Worker 只缓存静态资源）。

## 桌面端与 Android 构建

### Windows 桌面安装包

```bash
npm run desktop:build
```

脚本会先执行静态导出，再通过 electron-builder 生成 NSIS 交互式安装包，输出在 `release/CipherVault-Setup-<version>-x64.exe`。安装时可选任意目录，运行时密文保存在 `<安装目录>\data\ciphervault.cvault`。Electron 启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，Preload 仅暴露密文读写桥接，主进程不接触主密码与明文。

### Android APK

需要 JDK 21 与 Android SDK 35（版本配置见 `android/variables.gradle`）。本地构建前创建不入库的 `android/signing.properties`：

```properties
storeFile=/path/to/your-release.jks
storePassword=你的密钥库密码
keyPassword=你的密钥密码
keyAlias=你的密钥别名
```

然后执行：

```bash
npm run android:build
```

该命令会自动静态导出、同步 Capacitor Android 工程并执行 Gradle 签名的 release 构建，生成：

- `android/app/build/outputs/apk/release/app-release.apk`
- `android/app/build/outputs/apk/release/app-release-signed.apk`（同内容兼容路径）

应用版本号在 `android/app/build.gradle` 的 `versionCode` / `versionName` 中维护；使用同一签名密钥库并递增 `versionCode` 即可覆盖安装。**请妥善备份密钥库与 `android/signing.properties`，它们不会也不应提交到 Git；丢失密钥后将无法为同一应用发布可覆盖升级的版本。** 未配置 `signing.properties` 时 Gradle 仍可编译，但只会产出未签名 APK。

### 自动发布（GitHub Actions）

仓库内置 `.github/workflows/release.yml`：推送形如 `vX.Y.Z` 的 tag（或手动触发 `workflow_dispatch`）时，自动构建 Windows NSIS 安装包与已签名 Android APK，生成 `SHA256SUMS.txt` 并发布到 GitHub Releases。

首次启用前，请在仓库 `Settings → Secrets and variables → Actions` 中配置以下 Secrets（用于 Android 签名，值不会出现在日志中）：

- `ANDROID_KEYSTORE_BASE64`：固定 Android 签名密钥库（`*.jks`）的 Base64 编码
- `ANDROID_KEYSTORE_PASSWORD`：密钥库密码
- `ANDROID_KEY_ALIAS`：密钥别名
- `ANDROID_KEY_PASSWORD`：密钥密码

发布新版本流程：更新 `package.json` 的 `version` 与 `android/app/build.gradle` 的 `versionCode` / `versionName` → 提交并推送到 `main` → 推送 tag（如 `git tag vX.Y.Z && git push origin vX.Y.Z`）。也可以在 Actions 页面手动运行 `Release Installers` 并填写 tag；勾选 `dry_run` 时只构建并校验产物、不创建 Release。

## 项目结构

```text
cipher-vault/
├── src/
│   ├── app/                 # Next.js App Router 页面、图标与 API 路由
│   ├── components/          # 解锁页、工作台、条目弹窗、导入对话框、原生桥接
│   ├── lib/                 # 加解密、CSV、本地库、跨端存储适配器、条目操作、API 客户端
│   └── types/vault.ts       # VaultItem / EncryptedEnvelope / VaultMode 等类型契约
├── prisma/schema.prisma     # 单表 VaultStorage 模型
├── electron/                # Electron 主进程与 Preload（仅密文 IPC 桥）
├── android/                 # Capacitor Android 原生工程
├── scripts/                 # 静态导出、Android 打包脚本
├── public/                  # manifest.webmanifest、sw.js、PWA 图标等静态资源
├── tests/                   # crypto / vault-ops 单元测试
├── nginx/                   # Nginx HTTPS 反向代理配置示例
├── build-resources/         # 桌面端图标资源
├── SPEC.md                  # 架构规范、API 契约与验收清单
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

## 使用与安全提示

- `.env`、`storage/`、`*.db`、`*.cvault`、`*.csv`、`signing.properties`、`*.jks` / `*.keystore` 等本地敏感文件已在 `.gitignore` 中排除，请勿强制提交。
- 如果忘记主密码，唯一恢复途径是此前导出的 `.cvault` 备份 + 对应私人密码。
- 建议定期导出 `.cvault` 并保存到至少两处离线介质；恢复演练可在新设备导入备份验证。
- 详细架构、密码学参数、阶段验收清单与各平台规范见 [SPEC.md](./SPEC.md)。
