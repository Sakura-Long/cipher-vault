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
│   │   ├── page.tsx           # 锁屏解锁页 / 初始化主密码页 / 解密后密码群主界面
│   │   └── api/
│   │       ├── auth/route.ts  # POST: 校验 X-Access-Token 网关口令（防恶意刷接口）
│   │       └── vault/route.ts # GET(拉取密文包) & PUT(乐观锁写入密文包)
│   ├── lib/
│   │   ├── crypto.ts          # [核心] Web Crypto 派生、加密、解密、.cvault 离线备份
│   │   ├── csv-importer.ts    # [核心] 兼容 Bitwarden 11列 CSV 无损解析器
│   │   └── prisma.ts          # SQLite 单例客户端
│   └── types/
│       └── vault.ts           # VaultItem 与 EncryptedEnvelope 类型定义
├── tests/
│   └── crypto.test.ts         # 加解密、错误密码拦截、篡改检测、特殊字符测试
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
- [ ] **Phase 3（测试、审查与运维上线）**：
  - [ ] 3.1 编写 `tests/crypto.test.ts` 并运行验证（正确解密、错密码拒绝、密文单字节篡改拒绝、特殊符号字节级一致） `[Owner: @本地哨兵]` `[Branch: test-suite]`
  - [ ] 3.2 合并前安全与代码审查（核查是否存在明文泄露、内存残留或 API 越权） `[Owner: @精悍开发]` `[Branch: main]`
  - [ ] 3.3 依赖安装、构建检查与容器启动验证 `[Owner: @杂务主管]` `[Branch: main]`

## 5. Orca 团队接力铁律
1. **读图开工**：所有成员动手前必须先完整阅读根目录 `SPEC.md`，严格遵守接口字段与类型契约，禁止私自修改数据结构。
2. **分支物理隔离**：禁止两名成员同时在同一分支修改文件；每位成员在各自独立的 Orca Git worktree 中开发并自测提交后，再按顺序合并回 `main`。
3. **完工勾选项**：完成对应子任务后，必须在 `SPEC.md` 中将 `[ ]` 更新为 `[x]` 再提交 Commit。
