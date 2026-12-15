# SPEC.md — CipherVault 私有零知识密码库规范

## 1. 核心安全架构（零知识整库密文模型）
1. **端到端零知识原则**：主密码（Master Password）永不发送至后端，也永不写入 `localStorage`、`sessionStorage` 或 `Cookie`，仅驻留于浏览器运行时 React 内存状态（页面刷新或超时即销毁）。
2. **整库单包加密（防元数据泄露）**：
   - 前端将所有密码条目（`VaultItem[]`）序列化为 JSON 字符串，整体加密为单个密文包上传。服务端 SQLite 仅存一条整体密文记录，无法获知条目总数、平台名称或任何字段结构。
3. **密码学参数标准（原生 Web Crypto API，零第三方加密库依赖）**：
   - **KDF（密钥派生）**：`PBKDF2-HMAC-SHA256`，随机 `salt`（16 bytes，Base64 编码），迭代次数 `600,000`，派生 256-bit `AES-GCM` 密钥。
   - **对称加密**：`AES-256-GCM`，每次保存强制生成全新随机 `iv`（12 bytes，Base64 编码），自带 128-bit AuthTag 防篡改校验。
   - **密文传输载荷（`EncryptedEnvelope`）**：
     ```json
     {
       "version": 1,
       "kdf": "PBKDF2-SHA256",
       "iterations": 600000,
       "salt": "<base64>",
       "iv": "<base64>",
       "ciphertext": "<base64>",
       "revision": 1,
       "updatedAt": "2026-12-14T00:00:00.000Z"
     }
     ```
4. **并发防覆盖乐观锁**：服务端维护递增整数 `revision`。前端保存时必须提交 `baseRevision`，若与服务端当前 `revision` 不一致则返回 `409 Conflict`，提示先拉取最新密文后再保存，防止多端同时修改互相覆盖。

## 2. 技术栈与硬性环境约束
- **技术栈**：Next.js (App Router) + TypeScript + Tailwind CSS + Prisma + SQLite。
- **硬件与部署适配**：适配阿里云 ECS（共享资源，低内存占用，Docker 容器内存上限限制在 `256MB` 以内），宿主端口固定为 `3002`（容器内 `3000`），通过 Nginx 反向代理并强制 HTTPS。
- **数据隔离与 Git 安全**：
  - SQLite 数据库文件固定存放于 `./storage/ciphervault.db`。
  - `.gitignore` 必须包含：`storage/`、`.env`、`*.db`、`*.db-journal`、`*.cvault`、`*.csv`、`node_modules/`、`.next/`。
- **Windows / 国内网络下载铁律**：
  - 严禁直接从海外默认源无镜像下载依赖或镜像。`npm` 必须强制附加 `--registry=https://registry.npmmirror.com`；Docker 基础镜像优先使用国内镜像加速器。

## 3. 目录结构与接口契约
```text
cipher-vault/
├── SPEC.md
├── prisma/
│   └── schema.prisma          # 单表 VaultStorage (id=1, envelopeJson, revision, updatedAt)
├── src/
│   ├── app/
│   │   ├── icon.svg           # PWA 应用图标
│   │   ├── manifest.ts        # PWA Web App Manifest（standalone 离线安装）
│   │   ├── page.tsx           # 锁屏解锁页 / 初始化主密码页 / 解密后密码群主界面
│   │   └── api/
│   │       ├── auth/route.ts  # POST: 校验 X-Access-Token 网关口令（防恶意刷接口）
│   │       └── vault/route.ts # GET(拉取密文包) & PUT(乐观锁写入密文包)
│   ├── components/
│   │   ├── unlock-screen.tsx  # 双模解锁页（本地离线库 / 私有服务端 + .cvault 导入入口）
│   │   ├── vault-app.tsx      # 会话状态机（Local/Server 双模协调、内存清零）
│   │   ├── vault-workbench.tsx# 密码群工作台（CRUD、明文切换、.cvault 导出与密码校验导入）
│   │   └── vault-item-modal.tsx# 新建/编辑密码条目弹窗（含随机强密码生成器）
│   ├── lib/
│   │   ├── crypto.ts          # [核心] Web Crypto 派生、加密、解密、.cvault 离线备份
│   │   ├── csv-importer.ts    # [核心] 兼容 Bitwarden 11列 CSV 无损解析器
│   │   ├── local-vault.ts     # [核心] 浏览器 IndexedDB 密文包持久化（仅存 EncryptedEnvelope）
│   │   ├── vault-storage.ts   # [核心] 统一跨端密文存储适配器（Electron 文件 / Capacitor 文件 / Web IndexedDB）
│   │   ├── vault-ops.ts       # [核心] 条目增删改、收藏/克隆/历史密码/强密码生成、CSV导出与合并纯函数
│   │   └── prisma.ts          # SQLite 单例客户端
│   └── types/
│       └── vault.ts           # VaultItem、EncryptedEnvelope、VaultMode、VaultStorageRuntime 类型定义
├── electron/
│   ├── main.cjs               # Electron 主进程（安装目录下 data/ciphervault.cvault 读写、原生导入导出框）
│   └── preload.cjs            # contextIsolation 隔离桥（仅暴露密文读写 IPC，不触碰明文与主密码）
├── scripts/
│   └── build-static.mjs       # 生成纯静态 out/（临时屏蔽 api 路由，供 Electron 与 Capacitor 共用）
├── android/                   # Capacitor 7 Android Studio 工程（targetSdk 35 + JDK 21 + 华为云 Gradle 镜像）
├── capacitor.config.ts        # Capacitor 配置（appId: com.ciphervault.app, webDir: out, androidScheme: https）
├── electron-builder.yml       # Windows NSIS 安装包配置（允许用户自选安装路径，禁止 oneClick）
├── public/
│   └── sw.js                  # 极简离线 Service Worker（仅缓存静态资源，严禁缓存 /api/*）
├── tests/
│   ├── crypto.test.ts         # 加解密、错误密码拦截、篡改检测、特殊字符测试
│   └── vault-ops.test.ts      # 条目 CRUD、强密码生成、历史密码、.cvault 合并与私人密码校验测试
├── Dockerfile
├── docker-compose.yml
└── .env.example
```

### API 契约
- `POST /api/auth`：校验 Header `X-Access-Token` 是否匹配环境变量 `ACCESS_GATE_TOKEN`（附带基于 IP 的内存限流，错误超限返回 `429`），校验通过返回 `{ ok: true }`，错误返回 `401`。
- `GET /api/vault`：校验 Header `X-Access-Token`。返回当前数据库中的 `EncryptedEnvelope`（首次初始化前返回 `{ exists: false }`）。
- `PUT /api/vault`：校验 Header `X-Access-Token`；检查请求体 `baseRevision === db.revision`（首次初始化时 `baseRevision === 0`）；校验通过则更新 `envelopeJson` 并将 `revision + 1`，返回 `{ revision, updatedAt }`；版本冲突返回 `409`。

## 4. 分阶段原子任务清单
- [x] **Phase 0（立项蓝图）**：完成 `SPEC.md` 架构设计与分工规划 `[Owner: @架构首席]` `[Branch: main]`
- [x] **Phase 1（加解密与数据解析内核）**：
  - [x] 1.1 定义 `src/types/vault.ts` 数据结构（支持 `01-核心基建`、`02-金融支付`、`03-开发与业务`、`04-日常低频` 四级分类及隐藏自定义字段） `[Owner: @精悍开发]` `[Branch: feat-crypto-core]`
  - [x] 1.2 实现 `src/lib/crypto.ts`（PBKDF2 60万次派生 + AES-256-GCM 整库加解密 + `.cvault` 离线密文文件导出/导入） `[Owner: @精悍开发]` `[Branch: feat-crypto-core]`
  - [x] 1.3 实现 `src/lib/csv-importer.ts`（无损解析本地 Qwen4 清洗生成的 Bitwarden CSV，保留前导零与特殊字符） `[Owner: @精悍开发]` `[Branch: feat-crypto-core]`
- [x] **Phase 2（前后端全栈与部署打包）**：
  - [x] 2.1 初始化 Next.js + Prisma SQLite 模型与 `/api/auth`、`/api/vault` 接口（含内存限流防爆破） `[Owner: @杂务编程]` `[Branch: feat-ui-api]`
  - [x] 2.2 实现锁屏解锁页（首次设定网关口令与主密码确认、日常输入主密码拉取密文并本地解密渲染） `[Owner: @杂务编程]` `[Branch: feat-ui-api]`
  - [x] 2.3 实现解密后的“密码群”工作台（分类筛选、实时模糊检索、密码/隐藏字段一键复制 + 30秒自动清空剪贴板、5分钟无操作自动锁定清内存、CSV 一键导入并加密上传、导出 `.cvault` 离线备份） `[Owner: @杂务编程]` `[Branch: feat-ui-api]`
  - [x] 2.4 编写 `Dockerfile`、`docker-compose.yml`（映射 `3002:3000`，挂载 `./storage:/app/storage`，限制内存 `256m`）与 `.env.example`、Nginx HTTPS 配置示例 `[Owner: @杂务编程]` `[Branch: feat-ui-api]`
- [x] **Phase 3（测试、审查与运维上线）**：
  - [x] 3.1 编写 `tests/crypto.test.ts` 并运行验证（正确解密、错密码拒绝、密文单字节篡改拒绝、特殊符号字节级一致） `[Owner: @本地哨兵]` `[Branch: test-suite]`
  - [x] 3.2 合并前安全与代码审查（核查是否存在明文泄露、内存残留或 API 越权） `[Owner: @精悍开发]` `[Branch: main]`
  - [x] 3.3 依赖安装、构建检查与容器启动验证 `[Owner: @杂务主管]` `[Branch: main]`
- [x] **Phase 4（离线跨端：本地零知识持久化、日常 CRUD、`.cvault` 密码接力与移动端 PWA）**：
  - [x] 4.1 架构基建与业务内核：新增 `VaultMode`（`"local" | "server"`）、`src/lib/local-vault.ts`（IndexedDB 仅存 `EncryptedEnvelope`，禁止存主密码或明文）与 `src/lib/vault-ops.ts`（条目增删改纯函数、基于 `crypto.getRandomValues` 的强密码生成器、按 `id` + `updatedAt` 合并去重函数 `mergeVaultItems`） `[Owner: @精悍开发]` `[Branch: main]`
  - [x] 4.2 全栈 UI 升级与 PWA 离线化：改造 `unlock-screen.tsx` / `vault-app.tsx` 支持默认「本地离线库（免网关口令）」与「私有服务端」切换及锁屏页直接导入 `.cvault`；改造 `vault-workbench.tsx` + 新增 `vault-item-modal.tsx` 实现**新建/编辑/删除条目、密码与隐藏字段明文眼睛切换、修改主密码、导入 `.cvault` 强制输入私人密码校验解密（支持合并或覆盖）**；新增 `src/app/manifest.ts`、`src/app/icon.svg`、`public/sw.js`（仅缓存静态资源，严禁拦截或缓存 `/api/*`）并优化移动端触控排版 `[Owner: @杂务编程]` `[Branch: main]`
  - [x] 4.3 离线业务单元测试：编写 `tests/vault-ops.test.ts`（覆盖强密码生成、增删改、`.cvault` 错误/正确私人密码校验、合并与覆盖策略、`IndexedDB` 存储边界不落明文校验），配置 `package.json` 的 `test` 脚本一并运行并全部通过 `[Owner: @本地哨兵]` `[Branch: main]`
  - [x] 4.4 Phase 4 安全与代码审查：核查 IndexedDB 与 Service Worker 安全边界（零明文、零主密码持久化、不缓存 API）、`.cvault` 导入私人密码强校验逻辑及主密码变更后内存同步 `[Owner: @精悍开发]` `[Branch: main]`
  - [x] 4.5 最终构建与离线端到端验收：`npx prisma generate && npm run build && npx tsc --noEmit && npm run lint && npm test` 全绿，验证 PWA manifest/sw 静态资源就绪 `[Owner: @杂务主管]` `[Branch: main]`
- [ ] **Phase 5（Android 原生 APK + Windows 安装包 + 便利操作升级）**：
  - [ ] 5.1 跨端存储统一与便利内核升级：扩展 `src/types/vault.ts`（`favorite`、`passwordHistory`、`VaultStorageRuntime`）；升级 `src/lib/vault-ops.ts`（定制强密码生成器+强度评估、密码变更自动保留最近 5 条历史密码、星标收藏、克隆条目、多维排序、Bitwarden CSV 导出纯函数）；新增 `src/lib/vault-storage.ts` 统一适配 Electron 安装目录密文 / Capacitor 私有文件密文 / Web IndexedDB；支持 `STATIC_EXPORT=1` 与 `scripts/build-static.mjs` 导出纯静态 `out/` `[Owner: @精悍开发]` `[Branch: main]`
  - [ ] 5.2 工作台便利操作大升级与双端 UI 适配：接入 `vault-storage.ts`；新增快捷“速记密码”模式、密码生成器滑块与字符开关、卡片星标置顶+快捷复制+复制账号并打开网址+一键克隆+一键换密（含查看/复制历史密码）、快速切换分类、搜索 `/` 快捷键与一键清空、排序与「仅看收藏」筛选、备份提醒横幅（记录上次 `.cvault` 导出状态）；集成 Capacitor StatusBar / Filesystem / Share 导出 `.cvault` 与安全区适配 `[Owner: @杂务编程]` `[Branch: main]`
  - [ ] 5.3 Windows 桌面端安装包架构：`electron/main.cjs` + `electron/preload.cjs` + `electron-builder.yml`（NSIS 安装向导，允许自选安装路径；密文强制保存在 `<安装目录>\data\ciphervault.cvault`，若遇目录无写权限给予明确错误提示；严格 `contextIsolation: true, nodeIntegration: false, sandbox: true`，主进程只读写 `EncryptedEnvelope` 密文；`package.json` 新增 `desktop:build` 脚本） `[Owner: @精悍开发]` `[Branch: main]`
  - [ ] 5.4 双端真机安装包构建与落盘验证：按本机工具链（`npmmirror` + `ELECTRON_MIRROR` + `JDK 21` + `Android SDK 35` + 华为云 Gradle 8.11.1 镜像 + Android 15 `windowOptOutEdgeToEdgeEnforcement` 修复）完成 Windows NSIS `.exe` 安装包与 Android `.apk` 编译（用 `apksigner verify` 校验签名与内嵌资源），补充 `.gitignore` 构建忽略项 `[Owner: @杂务主管]` `[Branch: main]`
  - [ ] 5.5 扩充单元测试与跨端一致性验收：扩展 `tests/vault-ops.test.ts`（覆盖历史密码保留、收藏/克隆/排序、定制强密码与强度评估、CSV 导出无损回环、模拟 Android 导出 `.cvault` 到桌面端密码校验导入），运行 `npm test`、`npm run lint`、`npx tsc --noEmit`、`npm run build` 与静态构建确认全绿 `[Owner: @本地哨兵]` `[Branch: main]`
  - [ ] 5.6 Phase 5 终审与安全收口：核查桌面端安装目录数据落盘路径、Electron IPC 最小权限、Android 与 PC 端 `.cvault` 格式与加解密参数 100% 统一、`main` 分支干净 `[Owner: @精悍开发]` `[Branch: main]`

## 6. Phase 4 离线跨端与密文接力规范
1. **Local-First 本地零知识持久化**：
   - 浏览器 `IndexedDB`（库名 `cipher-vault-db`，Store `vault`，Key `primary`）仅允许写入 `EncryptedEnvelope` JSON（含 `salt`、`iv`、`ciphertext`、`revision`、`updatedAt`），严禁写入明文 `VaultItem[]` 或主密码。
   - 每次在本地创建、编辑、删除条目、导入 CSV/cvault 或修改主密码时，必须重新生成全新随机 `16-byte salt` 与 `12-byte iv` 进行 AES-256-GCM 整库加密后再写回 `IndexedDB`。
2. **`.cvault` 跨端密文接力安全契约**：
   - 手机端点击「导出 `.cvault`」直接序列化当前 `EncryptedEnvelope`（纯密文载荷，不含任何条目明文或业务元数据，如条目数、名称、账号、字段等；仅保留加密格式与校验所需的明文传输元数据 `version` / `kdf` / `iterations` / `salt` / `iv` / `ciphertext` 及非敏感的 `revision` 与 `updatedAt` 时间戳），可通过微信、AirDrop、数据线等任意渠道传输到电脑端。
   - 电脑端（或任何目标端）在**锁屏页**或**已解锁工作台**导入 `.cvault` 时，必须先通过 `parseCvault()` 校验格式，随后**强制弹窗要求用户输入该 `.cvault` 对应的私人密码**并调用 `decryptVault(envelope, importPassword)` 验证；密码错误或密文篡改必须拒绝导入且不得修改现有本地库。
   - 已解锁状态导入验证通过后，提供「按条目 `id` 合并（同 `id` 取 `updatedAt` 较新者）」与「全量替换当前库」两种策略，并用**当前端主密码**重加密保存；锁屏空库/直接从 `.cvault` 载入时，则直接解密进入工作台并持久化为本地库。
3. **PWA 与安全上下文约束**：
   - Service Worker（`public/sw.js`）仅缓存同源静态页面与资源，遇到 `/api/` 路径或非 `GET` 请求直接透传网络（`NetworkOnly`），绝不缓存接口密文包。
   - 提示部署/使用约束：手机浏览器启用 `Web Crypto API` 与 `IndexedDB` 需在 **HTTPS** 或 `localhost` 安全上下文下访问；手机端首次通过局域网 HTTPS（或纯静态页面托管）打开并「添加到主屏幕」后，即可断网永久离线使用。

## 7. Phase 5 双端原生客户端与便利操作规范
1. **双端数据格式与密码安全性统一契约**：
   - 桌面端本地库（`<安装目录>\data\ciphervault.cvault`）、Android 端本地库（应用私有 `Directory.Data/ciphervault-local.cvault`）与跨端传输备份（`*.cvault`）**100% 共用同一 `EncryptedEnvelope` JSON 格式**与同一 Web Crypto 内核（`PBKDF2-HMAC-SHA256` 600,000 次 + `AES-256-GCM` 12-byte 随机 IV）。
   - 无论在桌面端还是手机端导入 `.cvault`，**必须输入对应私人密码并通过 `decryptVault` 校验**；密码错误或密文被篡改一律拒绝且不改动当前库。
2. **Windows 桌面安装包约束（Electron + NSIS）**：
   - 安装包必须为 **NSIS 交互式安装程序**（`oneClick: false`，`allowToChangeInstallationDirectory: true`，`perMachine: false`），用户选择任意安装路径（如 `D:\CipherVault\`）后，运行时数据固定落盘在 **`<安装目录>\data\ciphervault.cvault`**（`path.join(path.dirname(app.getPath("exe")), "data")`）。
   - 若用户将程序装入系统受保护只读目录导致无写权限，必须明确报错引导更换安装路径，禁止静默丢数据或回退写明文。
   - Electron 安全红线：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，Preload 仅透传密文字符串与文件对话框操作，主进程永不接触主密码与明文条目。
3. **Android 原生打包硬性环境矩阵（适配本机已装 Android Studio & SDK）**：
   - **JDK**：`D:/Tools/JDK/jdk-21.0.13.1`（禁止使用 Android Studio 自带 JBR 25 或 JDK 17，否则 `@capacitor/filesystem` Java 21 toolchain 失败）。
   - **Android SDK**：`D:/Tools/Android/SDK`，锁定 `compileSdkVersion = 35`、`targetSdkVersion = 35`、`minSdkVersion = 23`、`build-tools 35.0.0`（勿用 android-37 预览版）。
   - **Gradle 镜像**：`android/gradle/wrapper/gradle-wrapper.properties` 强制指向华为云镜像 `https\://mirrors.huaweicloud.com/gradle/gradle-8.11.1-all.zip`。
   - **Android 15 状态栏避坑**：`android/app/src/main/res/values/styles.xml` 必须加入 `<item name="android:windowOptOutEdgeToEdgeEnforcement">true</item>`，配合 `@capacitor/status-bar`（`setOverlaysWebView({ overlay: false })`）与 `viewport-fit=cover` + `env(safe-area-inset-*)`。
   - **国内镜像安装铁律**：`npm` 必须附加 `--registry=https://registry.npmmirror.com`，安装 Electron 时必须设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 与 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。

## 8. Orca 团队接力铁律
1. **读图开工**：所有成员动手前必须先完整阅读根目录 `SPEC.md`，严格遵守接口字段与类型契约，禁止私自修改数据结构。
2. **串行单线模式**：所有人直接在 `main` 分支顺序接力，严禁私自新建 Git Worktree 或切换分支，禁止两人同时改代码。
3. **完工勾选项**：完成对应子任务后，必须在 `SPEC.md` 中将 `[ ]` 更新为 `[x]` 再提交 Commit，并在回复末尾 `@` 下一位接力成员。
