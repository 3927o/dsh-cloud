# dsh-cloud

`dsh-cloud` 是面向 **DSH（DeepSeek Harness）Profile** 的多 Agent、多版本运行平台。

业务方编写包含提示词和业务插件的 **Profile** 并打包上传。平台宿主统一托管模型连接、会话持久化、密钥加密管理、业务数据库连接池、任务队列、进程隔离与灰度回滚。

> **当前版本基线**：精确锁定 DSH `0.2.3-alpha.3` 与基础底座 `@dsh-cloud/profile-base@0.2.3-alpha.3-1`（Cordis 使用各包实际独立版本号）。v2 实施细节与方案差异见 [docs/versions/v2-实施进度.md](docs/versions/v2-实施进度.md)。

---

## 目录

- [一、项目介绍](#一项目介绍)
  - [核心能力](#核心能力)
  - [系统架构](#系统架构)
  - [核心概念](#核心概念)
  - [仓库结构](#仓库结构)
- [二、用户使用手册](#二用户使用手册)
  - [A. 平台部署与运维](#a-平台部署与运维)
  - [B. 开发一个 Agent Profile（无需平台源码）](#b-开发一个-agent-profile无需平台源码)
  - [C. 平台管理手册（Admin API）](#c-平台管理手册admin-api)
  - [D. 业务调用手册（Runtime API 与 SSE）](#d-业务调用手册runtime-api-与-sse)

---

## 一、项目介绍

### 核心能力

- **宿主统一管理服务**　宿主为 Profile 注入 `sessionPersistence`、`credentials` 和 `databases`，并在启动时检查服务是否被覆盖。当前阶段只应运行可信 Profile，插件可以读取所属 Agent 的数据库和模型凭据。
- **按 Agent 配置模型**　在「运行配置 → 模型」管理连接和可选模型。业务 API 与 Playground 可以在同一会话中切换模型，换网关或轮换密钥无需重新发布 Profile。
- **上传即预检**　上传 `.tgz` 后，平台先做静态校验，再以 `--frozen-lockfile --ignore-scripts` 安装依赖。独立子进程执行启动审计，不连接数据库。预检时凭据和会话列表为空，写入或删除凭据会报错。只有 `ready` 版本才允许激活。
- **按版本隔离与平滑切换**：每个 `(agentId, versionId)` 运行独立 Worker 进程，版本升级或回滚时，旧版本自动排空已受理的排队/运行中任务后优雅退出，新请求立即路由至新版本。
- **高可靠执行与流式观测**：事务 Outbox 保证提交与入队不丢任务；同会话串行互斥 + `requestId` 幂等；支持排队/运行中实时取消；SSE 支持 `Last-Event-ID` / `?after=` 断线续传。

### 系统架构

```mermaid
flowchart LR
    Caller["业务调用方 / 管理后台"] -->|HTTP / SSE| API["apps/api<br/>鉴权 · 会话 · Run · 构建预检"]
    API -->|事务写入 runs & run_outbox| BizDB[("平台业务库<br/>PostgreSQL / MySQL")]
    API -->|OutboxDispatcher 派发| Redis[("Redis<br/>BullMQ 版本队列 + 取消频道")]
    API -.->|独立子进程预检| Preflight["preflight.ts<br/>无数据库连接的启动审计"]

    Sup["apps/supervisor<br/>1s 对账 · 退避重启 · 排空退出"] -->|轮询活跃/排空版本| BizDB
    Sup -->|fork + IPC drain/shutdown| Worker["apps/agent-worker<br/>按 (agentId, versionId) 隔离"]

    Redis -->|消费 agent-&lt;aid&gt;-&lt;vid&gt;| Worker
    Worker -->|准入锁 · 100ms 批量事件落库| BizDB
    Worker -->|DSH 原生会话历史| SessionDB[("DSH 会话库<br/>Agent 凭据 database/sessions")]
    API -->|读取历史事件| SessionDB
    Worker -->|只读/读写连接池句柄| ExtDB[("外部业务数据库<br/>按槽位声明绑定")]
```

三个核心运行时进程职责：

| 进程 | 入口命令 | 职责 |
|---|---|---|
| **API** | `npm run start:api` | 管理接口（`/admin/*`）、调用接口（`/v1/*`）、Profile 解包安装与子进程预检、Outbox 任务派发、SSE 事件流推送。 |
| **Supervisor** | `npm run start:supervisor` | 每秒对账平台库中需要存活的版本（已激活版本 + 仍有未终态任务的旧版本），按版本 `fork` 独立 Worker，负责指数退避重启与优雅排空（30 秒超时 `SIGKILL`）。 |
| **Agent Worker** | 由 Supervisor 自动托管 | 清除平台敏感环境变量，通过 `bootProfile` 加载 Profile 副本并注入宿主服务，消费本版本专属 BullMQ 队列，执行 Run 并批量提交事件。`start:worker` 仅用于单版本调试。 |

### 核心概念

| 概念 | 说明 |
|---|---|
| **Agent** | 平台上的逻辑智能体实体，拥有独立 API Key、凭据空间、业务库绑定空间和当前激活版本指针。 |
| **Profile** | 业务方开发的标准 Node/pnpm 目录，声明 `@dsh-cloud/profile-base`、`cordis.patch.yml` 和业务插件，打包为 `.tgz` 上传。 |
| **Version** | 一次 Profile 上传对应的不可变构建产物，状态为 `building` / `ready` / `failed`；只有 `ready` 版本可激活或回滚。 |
| **Session** | 归属于某个 Agent 的会话上下文；DSH 原生会话事件保存在会话库中，支持跨版本延续和中断恢复。 |
| **Run** | 会话内的一次单轮执行请求，状态机为 `queued` → `running` → `completed` / `failed` / `cancelled`。 |
| **Credential** | 按 Agent 隔离并加密存储的密钥（如 `ORDER_API_KEY`），每次解析实时读库，轮换即时生效。 |
| **Database Slot** | Profile 声明的逻辑数据库名（如 `kb`）及只读要求，由管理员在平台侧绑定真实连接；更新绑定后需重启对应 Worker 生效。 |

### 仓库结构

- `apps/api` 提供 HTTP 和 SSE 接口。`services` 负责 Agent、版本、凭据、数据库绑定、运行及控制台业务。
- `apps/web` 提供 React + TypeScript 控制台，用于管理 Agent、版本和配置，以及通过 Agent Key 运行 Playground。
- `apps/agent-worker`：宿主服务插件、DSH 运行时封装、Run 准入与事件批量提交、预检子进程。
- `apps/supervisor`：按版本拉起、退避重启与优雅排空管理器。
- `packages/profile-base`：可发布基础 bundle、共同启动函数 `bootProfile`、Run Context 与业务库接口类型。
- `packages/platform` 提供加解密、数据库与模型凭据格式和键名规则、Profile 静态检查等共享能力。
- `packages/database` 按 `platform` 和 `session` 组织实体与仓储，`migrations` 管理数据库升级。
- `packages/database-client` 提供驱动注册表、统一 SQL 接口和连接池，按引擎、目标配置与只读标志复用连接。
- `packages/database-driver-postgres` 和 `packages/database-driver-mysql` 分别管理引擎依赖、事务、只读访问与建表锁。
- `packages/queue`：BullMQ 队列发布/消费封装与 Redis 取消频道。
- `packages/config` & `packages/contracts`：环境变量加载与跨进程契约类型。
- `examples/echo-agent` 是最小 Profile。联调时在 Worker 所在机器运行 `node examples/echo-server.ts`，在模型页添加 `echo` 连接，选 OpenAI Chat Completions，地址填 `http://127.0.0.1:8099/v1`，使用任意临时非空密钥，将 `echo-1` 添加为默认模型。示例服务只监听本机，不校验密钥。

---

## 二、用户使用手册

---

### A. 平台部署与运维

#### 1. 环境要求

- **Node.js 24+**
- **pnpm**（已验证版本 `12.23.0`，用于安装上传的 Profile）
- **Redis**（BullMQ 任务队列与取消通知频道）
- **关系型数据库** 平台库、会话库和 Agent 业务库只支持 PostgreSQL 和 MySQL。新建 Agent 默认使用平台库保存会话。

#### 2. 安装、构建与自检

```sh
npm ci
npm run build
npm run profiles:prepare
npm run check
node --test scripts/*.test.ts
npm run smoke
```

- `npm run profiles:prepare`：打包本地 `packages/profile-base` 生成 tarball 并放入 `examples/echo-agent/vendor/`，同时更新示例的 `pnpm-lock.yaml`（待基础包发布至 npm 后可移除示例中的 override）。
- 运行测试和冒烟检查需要本机 Docker。两条命令自动启动临时 `postgres:17-alpine` 容器，每个用例独立建库，结束后移除容器。它们不使用部署配置，平台运行和上传预检也不依赖 Docker。
- `node --test scripts/*.test.ts` 验证凭据迁移、Agent 隔离、事务更新、业务库绑定和连接回收。
- `npm run smoke` 在临时 PostgreSQL 实例中分开创建平台库和会话库，进程内直接派发 Outbox 任务，无需 Redis。覆盖预检隔离、Worker 重启后续聊、API 历史读取、幂等冲突、并发互斥与 SSE 续传。

#### 3. 环境变量配置

复制 [.env.example](.env.example) 为 `.env` 并填写：

| 变量名 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `PLATFORM_MASTER_KEY` | 是 | 无 | 随机 32 字节 Base64，用于加密/解密数据库中的凭据和业务库连接串。**重启与多实例必须保持一致**。 |
| `PLATFORM_ADMIN_KEY` | 是 | 无 | 管理接口 `/admin/*` 的 Bearer Token。 |
| `DATABASE_TYPE` | 否 | `postgres` | 平台库引擎，可选 `postgres` 或 `mysql`。 |
| `DATABASE_URL` | 是 | 无 | 与所选引擎匹配的 PostgreSQL 或 MySQL 连接串，包含数据库名。 |
| `DATABASE_POOL_SIZE` | 否 | `10` | PG/MySQL 连接池大小。 |
| `REDIS_URL` | 否 | `redis://127.0.0.1:6379` | Redis 连接地址。 |
| `PROFILE_ARTIFACTS_DIR` | 否 | `data/profiles` | 已安装 Profile 产物存放目录。**API 与 Supervisor 必须共用同一目录**。 |
| `WORKER_CONCURRENCY` | 否 | `3` | 单个 Worker 进程的并发 Run 数。 |
| `WORKER_LOCK_MS` | 否 | `30000` | BullMQ 任务锁时长（毫秒）。 |
| `HOST` / `PORT` | 否 | `0.0.0.0` / `3000` | API 监听地址与端口（`.env.example` 示例为 `127.0.0.1:3000`）。 |
| `CORS_ORIGINS` | 否 | 空 | 允许跨域的 Origin，逗号分隔。 |
| `DSH_CLOUD_ENV_FILE` | 否 | 项目根目录 `.env` | 可选，指定自定义环境变量文件路径。 |

**默认会话库**　使用 PostgreSQL 时只需提供 `DATABASE_URL`。使用 MySQL 时另设 `DATABASE_TYPE=mysql`。无需单独配置会话库。创建 Agent 时，平台在同一事务中将平台库的连接配置加密写入该 Agent 的 `database/sessions`。每个 Agent 有独立的凭据，默认共用同一个物理数据库。平台通过 `agent_sessions` 判断会话归属。API 和持久化插件都只允许访问当前 Agent 的会话。

**更换会话库**　在「运行配置 → 数据库 → 会话存储」中选择 PostgreSQL、MySQL 或恢复平台默认库。请先创建目标数据库，确保 API 和 Worker 均可访问。测试连接只执行 `SELECT 1`。确认切换时会初始化会话表并检查读写权限，失败时保留原配置。该 Agent 仍有任务排队或执行时返回 `409`。切换不需要重启 Worker 或重新上传 Profile。

**会话库配置生效时机**　每次 API 查询历史，或 Worker 创建、打开、查询会话时，都会读取当前 Agent 的凭据。已打开的会话句柄在关闭前继续使用原库。换库不会迁移历史数据，重开会话也不会按会话 ID 回查旧库。API 和 Worker 各自复用连接池，空闲一分钟后回收。

**凭据存储**　`credentials` 表以 `(owner_id, key)` 为主键。平台分类 `kind` 与 DSH 记录类型 `record_kind` 分开存储。数据库连接配置和只读标志都保存在加密的 `GrantRecord.payload` 中。

| 归属 | 键示例 | kind | record_kind |
|---|---|---|---|
| Agent ID | `ORDER_API_KEY` | secret | 空 |
| Agent ID | `example/auth` | 空 | api-key 或 grant |
| Agent ID | `databases/orders` | database | grant |
| Agent ID | `database/sessions` | session-database | grant |
| Agent ID | `dsh-cloud-models/shop` | model | grant |
| Agent ID | `dsh-cloud/default-model` | model | grant |

Worker 为当前 Agent 注册一个 `credentials` 服务。`resolve()` 读取字符串密钥，`readRecord()` 读取结构化记录。数据库插件用 `readRecord()` 获取连接配置。业务库键中的 `-` 和 `_` 分别编码为 `--` 和 `-u`，Profile 和管理 API 仍使用原始槽位名。

`packages/database/drivers.ts` 集中列出平台支持的驱动。API、Supervisor 与 Worker 启动时直接使用这份清单访问平台库。Worker 还通过 Cordis 为每个运行时注册同一组驱动，供 `databases` 按槽位配置选择。注册驱动不会授予槽位访问权，Profile 无需安装驱动。

宿主在两个 Cordis 上下文中注册同一个 `databases` 插件。持久化插件通过 `ctx.databases.get('sessions')` 获取会话库。Profile 可以声明同名业务库，其凭据键为 `databases/sessions`。两个槽位相互独立，业务库不会初始化会话表。**插件仍可通过 `readRecord()` 读取本 Agent 的会话库凭据，默认配置中包含平台库连接信息。**

生成随机主密钥与管理密钥：

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

#### 4. 启动服务

在同一主机（或共享 `PROFILE_ARTIFACTS_DIR` 的环境）分别启动 API 与 Supervisor，两者共用平台库、Redis 与部署密钥：

```sh
npm run start:api
npm run start:supervisor
```

- **健康检查**：`GET /health` 返回进程健康状态。
- **单 Worker 调试**：`npm run start:worker -- <agentId> <versionId>`（生产环境由 Supervisor 自动拉起，不要手工运行）。
- **配置生效时机**：
  - 服务密钥在下次解析时生效。Worker 启动和每个 Run 开始时同步目录，每次模型调用准备时刷新目标连接。已准备的请求使用原配置，若取密钥时地址已变或授权已撤销，请求会失败。
  - 业务库绑定变更：在 Worker 启动时建立连接池，**需重启对应 Worker 生效**。
- **旧文件库**　平台不再读取 `DATABASE_PATH`。原有文件不会自动迁移或删除。需要保留历史数据时，请先备份并迁入 PostgreSQL 或 MySQL，再更新连接配置。
- **数据库升级**　升级前停止旧进程。备份平台库并沿用原 `PLATFORM_MASTER_KEY`。v5 将旧密钥、插件记录和数据库绑定迁入 `credentials`，写入成功后移除旧表。v6 将原平台会话库凭据复制给已有 Agent，随后删除全局记录。中断后可重试，已写入的会话凭据会保留。若没有旧凭据则使用平台库配置。历史会话留在原库。键冲突时需要先处理冲突再重试。早期仅通过环境变量配置的独立会话库不会自动接入。v1 历史数据仍归入 `legacy` Agent。
- **模型升级**　v7 在 `runs` 增加可空的 `model`，旧 Run 留空。若旧凭据占用 `dsh-cloud-models/`、`dsh-cloud/default-model` 或 `DSH_CLOUD_MODEL_` 前缀的字符串引用，先迁走冲突项。升级前排空任务并备好移除模型插件的 Profile。先启动 API，为每个 Agent 配置连接、模型与默认值，尽量沿用原 ID，再上传并激活迁移后的版本，最后启动 Supervisor。旧会话无需改写，找不到原模型时显式指定新模型。

---

### B. 开发一个 Agent Profile（无需平台源码）

外部开发者不需要克隆 `dsh-cloud` 源码，只需创建一个标准 Profile 目录，打包上传即可。完整最小示例见 [examples/echo-agent/](examples/echo-agent/)。

#### 1. 目录结构

```text
my-agent/
├── package.json            # 声明依赖、底座 bundle、业务数据库槽位
├── pnpm-lock.yaml          # 必须提交，平台强制 frozen-lockfile 安装
├── pnpm-workspace.yaml     # （基础包未上 npm 时需要）指向 vendor/*.tgz
├── vendor/
│   └── dsh-cloud-profile-base.tgz  # （基础包未上 npm 时由平台方提供）
├── cordis.patch.yml        # 系统提示词与业务插件
└── plugins/
    └── my-tools.ts         # 自定义业务插件
```

> 平台运行在 Node.js 24+ 上，支持直接运行 `.ts`（遵循原生 type-stripping 规范：相对导入带 `.ts` 后缀，避免 `enum`、`namespace` 与构造函数参数属性），也可自行编译为 `.js` 后打包。

#### 2. 编写 `package.json`

```json
{
  "name": "my-agent",
  "private": true,
  "type": "module",
  "dependencies": {
    "@dsh-cloud/profile-base": "0.2.3-alpha.3-1",
    "@deepseek-ai/cordis": "4.2.0-alpha.2",
    "@deepseek-ai/dsh-tools": "0.2.3-alpha.3"
  },
  "dsh": {
    "profile": {
      "bundles": ["@dsh-cloud/profile-base"]
    }
  },
  "dshCloud": {
    "databases": {
      "kb": { "readonly": true }
    }
  }
}
```

若基础包尚未发布到 npm，同目录放置 `pnpm-workspace.yaml` 后运行 `pnpm install` 生成 `pnpm-lock.yaml`：

```yaml
overrides:
  '@dsh-cloud/profile-base': file:vendor/dsh-cloud-profile-base.tgz
```

#### 3. 编写 `cordis.patch.yml`

`@dsh-cloud/profile-base` 已默认加载 DSH 核心组件（`timer`、`llm`、`llm-retry`、`session`、`session-projection`、`system-prompt`、`tools`、`tool-registry-native`、`agent`、`agent-loop`、`session-checkpoint-policy`、`run-context`），Profile 只需叠加业务配置：

```yaml
- id: system-prompt
  config:
    includeHarnessIdentity: false
    includeRuntimeContext: false
    personaPrefix: 你是业务知识问答助手，请先调用工具核实后再作答。

- insert:
    - id: my-tools
      name: ./plugins/my-tools.ts
```

#### 4. 编写业务插件（工具、业务库、凭据、Run Context）

```ts
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { getRunContext, type Database } from '@dsh-cloud/profile-base'

export const name = 'my-tools'
export const inject = ['tools', 'databases', 'credentials'] // 按实际需要声明

export function apply(ctx: Context): void {
  const kb: Database = ctx.databases.get('kb')

  ctx.tools.register(defineTool({
    name: 'search_docs',
    description: '检索业务知识库',
    parameters: {
      keyword: { type: 'string', description: '检索关键词', required: true },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          user: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
          titles: { type: 'array', items: { type: 'string' }, required: true },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    async execute(args, exec) {
      // 1. 获取本次调用传入的隐藏 context（不进入模型提示词和 DSH 会话历史）
      const runCtx = getRunContext<{ userId?: string }>(exec)

      // 2. 查询业务库（PG 用 $1，MySQL 用 ?）
      const sql = kb.type === 'postgres'
        ? 'SELECT title FROM docs WHERE title LIKE $1 LIMIT 5'
        : 'SELECT title FROM docs WHERE title LIKE ? LIMIT 5'
      const rows = await kb.query<{ title: string }>(sql, [`%${args.keyword}%`])

      // 3. 如需访问其他第三方密钥，统一通过 credentials 服务解析（不要读 process.env）
      // const token = await ctx.credentials.resolve('MY_EXTERNAL_TOKEN')

      return { user: runCtx?.userId ?? null, titles: rows.map(r => r.title) }
    },
  }))
}
```

- **业务库绑定** 仅支持 PostgreSQL 和 MySQL。
- **上传预检** 插件初始化时可以获取已声明的槽位。预检提供只读的 PostgreSQL 类型占位句柄，不建立业务库连接，调用 `query()`、`read()` 或 `transaction()` 会报错。把业务查询放在工具执行阶段。
- **数据库只读约束** Profile 声明或管理员绑定任一侧为 `readonly: true` 即为只读。只读句柄调用 `transaction()` 会直接报错，查询在只读事务中执行。
- **Run Context 隔离**：`context` 仅通过进程内 `WeakMap` 绑定在当前 Agent 对象内存中，下一轮不继承，也不进入模型消息或 SSE 事件流（平台 `runs.context` 仅用于在队列调度时传递给 Worker）。

#### 5. 上传校验红线（静态检查 + 预检审计）

上传时必须同时通过以下约束，否则版本将标记为 `failed`：

1. **版本精确锁定**：`@dsh-cloud/profile-base` 必须精确为 `0.2.3-alpha.3-1`；lockfile 中所有 `@deepseek-ai/dsh-*` 必须精确为 `0.2.3-alpha.3`；底座共享 Cordis 包精确匹配（`cordis@4.2.0-alpha.2`、`timer@1.3.0-alpha.2`、`loader/include/group@1.2.0-alpha.2`）。
2. **禁止宿主接管的依赖**：禁止安装 `pg`、`postgres`、`mysql`、`mysql2`、`better-sqlite3`、`sqlite3`、`mariadb`、`oracledb`、`tedious`、`@libsql/client`，以及 `@deepseek-ai/dsh-session-persistence-*`、`@deepseek-ai/dsh-credentials-local`、`@deepseek-ai/dsh-database*`。
3. **禁止本地目录链接**：`pnpm-lock.yaml` 不允许包含本地目录链接依赖（`link:`）。
4. **禁止 YAML 引用环境变量**：任何 `.yml` / `.yaml`（除 `pnpm-lock.yaml`）中不能出现 `process.env`。
5. **禁止覆盖宿主服务**：插件不能覆盖 `sessionPersistence`、`credentials`、`databases`，也不能挂载旧版根 `database` 服务。
6. **模型由平台装配**。删除 Profile 中的模型适配器、对应鉴权插件和 `dsh-agent-default-model`，同步清理不用的依赖并重新生成锁文件。预检会标出重复声明的 YAML 文件和行号，并检查实际注册的连接。允许模型目录为空。
7. **无安装期脚本**：平台安装使用 `pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile`，请勿依赖需要执行 `postinstall` 的原生模块。

#### 6. 本地启动与调试

本地调试与线上 Worker 共用 `@dsh-cloud/profile-base` 导出的 `bootProfile(dir, { prepare, patches, installAnchor })`。请将本地模型适配器、持久化、凭据和数据库 provider 放在**独立于 Profile 目录之外的调试宿主**中，不要写入 Profile 的依赖或配置：

```ts
import { bootProfile, wrapRunInput } from '@dsh-cloud/profile-base'

const ctx = await bootProfile(profileDir, {
  patches: localHostPatches, // 为示例注入 echo 适配器及本地持久化/凭据/数据库插件（仓库内可参考 apps/agent-worker/plugins/local-databases.ts）
})
const { agent, dispose } = await ctx.agents.create({
  sessionId: 'dev-1',
  agentOptions: { provider: 'echo', model: 'echo-1' },
})
try {
  agent.followup(wrapRunInput('你好', { userId: 'u1' }))
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
} finally {
  await dispose()
  await ctx.fiber.dispose()
}
```

#### 7. 打包 Profile

压缩包**根目录必须直接是 `package.json`**（不能多套一层目录），不包含 `node_modules`、`.git` 或符号链接（上限 64 MiB）：

```sh
cd my-agent
tar -czf ../my-agent.tgz package.json pnpm-lock.yaml pnpm-workspace.yaml vendor cordis.patch.yml plugins
```
（若基础包已发布至 npm，打包列表省略 `pnpm-workspace.yaml` 和 `vendor`。）

---

### C. 平台管理手册（Admin API）

所有 `/admin/*` 接口必须在请求头携带 `Authorization: Bearer <PLATFORM_ADMIN_KEY>`。

#### Web 控制台

`npm run build` 包含控制台构建，单独更新前端可用 `npm run build:web`。API 启动后访问[控制台](http://127.0.0.1:3000/console/)，填写 `PLATFORM_ADMIN_KEY`。默认连接当前站点，管理密钥仅保留在页面内存中。实际执行对话还需要 Redis 和 Supervisor。开发时可运行 `npm run dev:web`，详见[控制台使用说明](apps/web/README.md)。

平台库自动升级至 v7。v3 之前签发的调用密钥仍然有效，但旧库只存了哈希，无法还原原文。新密钥使用 `PLATFORM_MASTER_KEY` 加密存储，有效期内管理员可反复查看、复制。吊销时清除密文。请妥善保管主密钥和管理密钥。

#### 标准上线步骤

```sh
# 1. 创建 Agent，记录返回的 id (<AGENT_ID>)
curl -X POST http://127.0.0.1:3000/admin/agents \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"name":"my-agent"}'

# 2. 上传 Profile .tgz（支持 application/gzip 或 multipart/form-data 单文件）
# 接口同步执行安装、静态检查与独立子进程预检，返回版本对象与 preflightReport
curl -X POST http://127.0.0.1:3000/admin/agents/<AGENT_ID>/versions \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>" \
  -H "Content-Type: application/gzip" \
  --data-binary @my-agent.tgz

# 3. 添加连接，可选设置默认模型。服务地址填写对应协议的根地址。
curl -X PUT http://127.0.0.1:3000/admin/agents/<AGENT_ID>/models/providers/shop \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"name":"商城网关","protocol":"openai-completions","baseURL":"https://gateway.example.com/v1","apiKey":"<PROVIDER_KEY>","models":[{"id":"chat-fast"},{"id":"chat-pro","contextWindow":65536,"maxTokens":4096}]}'

curl -X PUT http://127.0.0.1:3000/admin/agents/<AGENT_ID>/models/default \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"model":{"provider":"shop","model":"chat-fast"}}'

# 4. 绑定业务数据库槽位（如 Profile 声明了 dshCloud.databases，激活前必须全部绑定）
curl -X PUT http://127.0.0.1:3000/admin/agents/<AGENT_ID>/databases/kb \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"config":{"type":"postgres","url":"postgres://user:pass@host:5432/kb","poolSize":5},"readonly":true}'

# 5. 激活 ready 状态的版本（同一接口也可用于回滚到历史 ready 版本）
curl -X POST http://127.0.0.1:3000/admin/agents/<AGENT_ID>/versions/<VERSION_ID>/activate \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>"

# 6. 签发调用 API Key（返回 {id, key}，后续可在控制台反复复制）
curl -X POST http://127.0.0.1:3000/admin/agents/<AGENT_ID>/api-keys \
  -H "Authorization: Bearer <PLATFORM_ADMIN_KEY>"
```

#### 模型连接

连接和默认值都只属于当前 Agent。`PUT` 提交完整连接，`name` 是显示名称，URL 中的 Provider ID 匹配 `^[a-z][a-z0-9-]{0,63}$`。`protocol` 取 `openai-completions`、`openai-responses` 或 `anthropic-messages`。`baseURL` 必须是 HTTP(S) 根地址，不含用户名、密码、空白、查询参数或片段。新增时必填 `apiKey`，原地址更新时可省略以保留密钥。

**更换地址前请确认历史消息和工具结果可以发往新地址**，包括当前 Run 的下一次调用。更换时填写新密钥，并提交 `previousBaseURL` 确认原地址。不匹配返回 `409`。删除连接后不再发放密钥，已发出的请求无法撤回。

`models` 是完整白名单。空数组停用该连接的全部模型。每项必填 `id`（同连接内唯一、无空白、最长 256 字符），其余字段可省略以使用适配器默认能力。

| 字段 | 含义 |
|---|---|
| `name` | 模型显示名称。改名保留旧会话选择。 |
| `contextWindow`、`maxTokens` | 上下文窗口和输出上限，均为正整数。两者同时填写时，输出上限不能超过窗口。 |
| `input` | 从 `text`、`image` 选择至少一种。文本对话要求支持 `text`。 |
| `reasoningEfforts` | 模型支持的推理强度，可选 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`。空数组表示不支持推理。 |

模型配置写入成功返回 `204`，参数无效或默认模型不在当前目录返回 `400`，Agent 不存在返回 `404`。移除默认模型会在同一事务中清空默认值。自定义凭据的 `ref` 匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，模型专用前缀 `DSH_CLOUD_MODEL_` 不可用。

#### 管理接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/admin/system` | Node、DSH、profile-base 版本、平台数据库类型和上传大小上限。 |
| `GET` | `/admin/agents`、`/admin/agents/:id` | 全部 Agent 或单个详情，包含激活和排空状态、24 小时调用量、任务和配置统计。 |
| `POST` | `/admin/agents` | 创建 Agent，正文 `{"name":"...","description":"..."}`，说明可选。 |
| `PATCH` | `/admin/agents/:id` | 修改名称或说明，成功返回 204。 |
| `GET` | `/admin/agents/:id/versions` | 按上传时间倒序返回版本摘要、声明的数据库、缺失槽位和可激活状态。 |
| `POST` | `/admin/agents/:id/versions` | 上传 `.tgz` 构建并预检，变更说明可用表单字段 `summary` 或 URI 编码的请求头 `x-version-summary`，返回 `201` 版本详情（失败版本自动清理安装目录并保留报告）。 |
| `GET` | `/admin/agents/:id/versions/:vid` | 查询版本状态与完整 `preflightReport`（含安装日志与错误原因）。 |
| `POST` | `/admin/agents/:id/versions/:vid/activate` | 激活或回滚到指定 `ready` 版本；未绑定全量声明槽位时返回 `409`。 |
| `GET` | `/admin/models/catalog` | 内置 DeepSeek、OpenAI 和 Anthropic 的预设地址、协议与候选模型。只有保存到 Agent 的模型才可选。 |
| `GET` | `/admin/agents/:id/models` | 返回 `{providers, defaultModel}`，默认值可为 `null`。每条连接含 `id` 和 `hasApiKey`，不返回密钥。 |
| `PUT` | `/admin/agents/:id/models/providers/:provider` | 创建或替换一条连接，正文见上方示例。 |
| `DELETE` | `/admin/agents/:id/models/providers/:provider` | 删除指定连接及所属模型。 |
| `PUT` | `/admin/agents/:id/models/default` | 设置默认模型，传 `{"model":null}` 清空。 |
| `GET` | `/admin/agents/:id/credentials` | 凭据名称、脱敏预览和更新时间。 |
| `GET` | `/admin/agents/:id/session-database` | 会话库引擎、脱敏目标、是否使用默认库、连接池上限和更新时间。 |
| `POST` | `/admin/agents/:id/session-database/test` | 空请求体测试当前会话库，传入与 PUT 相同的配置可测试目标库。 |
| `PUT` | `/admin/agents/:id/session-database` | 传 `{"config":{"type":"postgres","url":"postgres://user:password@host/chat","poolSize":10}}` 切换会话库，也支持 `mysql`。传 `{"config":null}` 恢复平台默认库。成功返回 204。 |
| `GET` | `/admin/agents/:id/databases` | 已绑定的数据库、脱敏目标、只读配置及占用版本。 |
| `PATCH` | `/admin/agents/:id/databases/:slot` | 修改 `poolSize` 或 `readonly`，保留连接地址和密码。 |
| `POST` | `/admin/agents/:id/databases/:slot/test` | 空请求体检查已保存连接，也可传与 PUT 相同的配置进行保存前检查。返回 `ok`、`latencyMs` 等。 |
| `GET` | `/admin/agents/:id/api-keys` | 按签发时间倒序返回密钥。旧密钥和已吊销密钥的 `key` 为 `null`。 |
| `PUT` | `/admin/agents/:id/credentials/:ref` | 新增/更新加密凭据，正文 `{"value":"..."}`，立即生效。 |
| `DELETE` | `/admin/agents/:id/credentials/:ref` | 删除凭据。 |
| `PUT` | `/admin/agents/:id/databases/:slot` | 绑定或更新业务库，`config` 包括 `type`（`postgres` 或 `mysql`）、`url` 和可选的 `poolSize`（默认 10）。 |
| `DELETE` | `/admin/agents/:id/databases/:slot` | 删除业务库绑定；当前激活版本或仍有排队/运行中任务的旧版本占用时返回 `409`。 |
| `POST` | `/admin/agents/:id/api-keys` | 签发调用密钥，可选正文 `{"name":"..."}`，返回 `{"id":"...","key":"dsh_..."}`。 |
| `DELETE` | `/admin/agents/:id/api-keys` | 吊销调用密钥，正文 `{"keyId":"签发时返回的id"}`。 |

---

### D. 业务调用手册（Runtime API 与 SSE）

所有 `/v1/*` 接口必须在请求头携带 `Authorization: Bearer <Agent API Key>`。

#### 1. 快速调用示例

```sh
# 1) 创建归属于当前 Agent 的会话（无需请求体，返回 {"sessionId":"..."}）
curl -X POST http://127.0.0.1:3000/v1/sessions \
  -H "Authorization: Bearer <AGENT_API_KEY>"

# 2) 同步调用：等待执行结束并返回最后一条助手文本
curl -X POST http://127.0.0.1:3000/v1/sessions/<SESSION_ID>/invoke \
  -H "Authorization: Bearer <AGENT_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"input":"你好","model":{"provider":"shop","model":"chat-pro"},"context":{"userId":"u1"},"requestId":"req-1"}'
# 响应: {"runId":"...","status":"completed","output":"..."}

# 3) 异步提交 + SSE 流式订阅
curl -X POST http://127.0.0.1:3000/v1/sessions/<SESSION_ID>/runs \
  -H "Authorization: Bearer <AGENT_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"input":"介绍一下公司考勤制度","context":{"userId":"u1"},"requestId":"req-2"}'
# 响应 202: {"runId":"..."}

curl -N http://127.0.0.1:3000/v1/runs/<RUN_ID>/events \
  -H "Authorization: Bearer <AGENT_API_KEY>"
```

#### 2. 调用接口一览

| 方法 | 路径 | 用途 |
|---|---|---|
| `POST` | `/v1/sessions` | 签发归属于当前 Agent 的新会话，返回 `{"sessionId":"..."}`。 |
| `POST` | `/v1/sessions/:id/runs` | 异步提交 Run，返回 `202 {"runId":"..."}`，支持 `requestId` 幂等。 |
| `POST` | `/v1/sessions/:id/invoke` | 提交并阻塞等待至终态，返回 `{"runId","status","output","error"?}`。 |
| `GET` | `/v1/runs/:id` | 查询 Run 状态、本次显式选择的 `model`（未指定为 `null`）、时间戳与最新事件序号 `lastEventSeq`。 |
| `GET` | `/v1/runs/:id/events` | 订阅 Run 实时与历史事件流（SSE），支持 `Last-Event-ID` 或 `?after=<seq>` 续传。 |
| `POST` | `/v1/runs/:id/cancel` | 取消排队中或执行中的 Run，返回 `{"runId","status"}`。 |
| `GET` | `/v1/sessions/:id/events` | 查询 DSH 原生会话历史；`after` 默认 `-1`，`limit` 默认 `200`（最大 `1000`）。 |
| `GET` | `/health` | 无需鉴权的进程健康检查。 |

#### 3. 关键行为与协议约定

- **会话并发控制**：同一会话同时只允许一个 `queued` / `running` 状态的 Run；并发冲突返回 `409 SESSION_BUSY`。
- **请求幂等**：同一会话内复用相同的 `requestId` 且 `input`、`context`、`model` 一致时直接返回原 `runId`。换模型或从指定改为省略也会返回 `409 REQUEST_CONFLICT`。
- **断连语义**：`POST /v1/sessions/:id/invoke` 客户端断开连接仅停止等待，**不会**取消已提交的 Run；如需取消请显式调用 `POST /v1/runs/:id/cancel`。
- **模型选择**　`runs` 和 `invoke` 均可传 `"model":{"provider":"shop","model":"chat-pro"}`，两项必须同时给出。按本次指定、会话已有选择、Agent 默认值的顺序选模。默认值变更只影响尚无选模记录的会话。上例第二次提交省略模型，继续用 `chat-pro`。
- **选模失败**　格式错误返回 `400`。模型未配置、已移除、无授权或能力不匹配时，Worker 将 Run 标记为 `failed`，不覆盖原选择，调用方可换用新 `requestId` 重新选模。三项都为空时需指定模型或设置默认值。服务请求失败沿用 DSH 重试策略，对外错误保留分类并隐藏网关错误正文。
- **SSE 协议**：
  - 只发送增量事件，不发送 snapshot。
  - 每帧包含 `id: <seq>`（Run 内从 1 递增）、`event: <type>`、`data: {"seq":1,"type":"...","data":{...}}`。
  - `session.event` 与 `assistant.stream` 保持 DSH 原生结构；相邻同内容块文本增量会自动合并，移除重复的持久化 stream 数组。
  - 每 15 秒发送 `: heartbeat` 心跳注释；Run 进入终态且所有历史事件推送完毕后服务端主动关闭连接。
