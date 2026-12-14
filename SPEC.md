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
│   │   ├── vault-ops.ts       # [核心] 条目增删改、按 id+updatedAt 合并、强密码生成纯函数
│   │   └── prisma.ts          # SQLite 单例客户端
│   └── types/
│       └── vault.ts           # VaultItem、EncryptedEnvelope、VaultMode 类型定义
├── public/
│   └── sw.js                  # 极简离线 Service Worker（仅缓存静态资源，严禁缓存 /api/*）
├── tests/
│   ├── crypto.test.ts         # 加解密、错误密码拦截、篡改检测、特殊字符测试
│   └── vault-ops.test.ts      # 条目 CRUD、强密码生成、.cvault 合并与私人密码校验测试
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
- [ ] **Phase 4（离线跨端：本地零知识持久化、日常 CRUD、`.cvault` 密码接力与移动端 PWA）**：
  - [x] 4.1 架构基建与业务内核：新增 `VaultMode`（`"local" | "server"`）、`src/lib/local-vault.ts`（IndexedDB 仅存 `EncryptedEnvelope`，禁止存主密码或明文）与 `src/lib/vault-ops.ts`（条目增删改纯函数、基于 `crypto.getRandomValues` 的强密码生成器、按 `id` + `updatedAt` 合并去重函数 `mergeVaultItems`） `[Owner: @精悍开发]` `[Branch: main]`
  - [x] 4.2 全栈 UI 升级与 PWA 离线化：改造 `unlock-screen.tsx` / `vault-app.tsx` 支持默认「本地离线库（免网关口令）」与「私有服务端」切换及锁屏页直接导入 `.cvault`；改造 `vault-workbench.tsx` + 新增 `vault-item-modal.tsx` 实现**新建/编辑/删除条目、密码与隐藏字段明文眼睛切换、修改主密码、导入 `.cvault` 强制输入私人密码校验解密（支持合并或覆盖）**；新增 `src/app/manifest.ts`、`src/app/icon.svg`、`public/sw.js`（仅缓存静态资源，严禁拦截或缓存 `/api/*`）并优化移动端触控排版 `[Owner: @杂务编程]` `[Branch: main]`
  - [x] 4.3 离线业务单元测试：编写 `tests/vault-ops.test.ts`（覆盖强密码生成、增删改、`.cvault` 错误/正确私人密码校验、合并与覆盖策略、`IndexedDB` 存储边界不落明文校验），配置 `package.json` 的 `test` 脚本一并运行并全部通过 `[Owner: @本地哨兵]` `[Branch: main]`
  - [x] 4.4 Phase 4 安全与代码审查：核查 IndexedDB 与 Service Worker 安全边界（零明文、零主密码持久化、不缓存 API）、`.cvault` 导入私人密码强校验逻辑及主密码变更后内存同步 `[Owner: @精悍开发]` `[Branch: main]`
  - [ ] 4.5 最终构建与离线端到端验收：`npx prisma generate && npm run build && npx tsc --noEmit && npm run lint && npm test` 全绿，验证 PWA manifest/sw 静态资源就绪 `[Owner: @杂务主管]` `[Branch: main]`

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

## 5. Orca 团队接力铁律
1. **读图开工**：所有成员动手前必须先完整阅读根目录 `SPEC.md`，严格遵守接口字段与类型契约，禁止私自修改数据结构。
2. **分支物理隔离**：禁止两名成员同时在同一分支修改文件；每位成员在各自独立的 Orca Git worktree 中开发并自测提交后，再按顺序合并回 `main`。
3. **完工勾选项**：完成对应子任务后，必须在 `SPEC.md` 中将 `[ ]` 更新为 `[x]` 再提交 Commit。
