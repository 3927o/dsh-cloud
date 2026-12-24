# dsh-cloud

`dsh-cloud` 是面向 **DSH（DeepSeek Harness）Profile** 的多 Agent、多版本运行平台。

业务方编写包含提示词和业务插件的 **Profile** 并打包上传。平台管理版本、加密凭据和任务队列。每个激活版本在独立进程中运行，使用所属 Agent 的配置直连模型、会话库和业务库。

> **适用范围**　当前 `process` 载体仅适用于可信内部团队或单租户独立部署。安装、预检和 AgentRuntime 都使用独立子进程和临时目录，平台不会向其注入部署凭据。子进程仍有宿主账号的文件和网络访问能力，也没有独立 CPU、内存限额。请勿向互不信任的外部用户开放任意 Profile 上传。
>
> DSH 固定为 `0.2.3-alpha.3`，`@dsh-cloud/profile-base` 固定为 `0.2.3-alpha.3-1`。实现与验证见[专题 03 实施进度](docs/features/03-安全隔离架构-实施进度.md)。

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
  - [C. 平台管理手册（Platform API）](#c-平台管理手册platform-api)
  - [D. 业务调用手册（Runtime API 与 SSE）](#d-业务调用手册runtime-api-与-sse)

---

## 一、项目介绍

### 核心能力

- **宿主统一管理服务**　宿主为 Profile 注入 `sessionPersistence`、`credentials` 和 `databases`，并在启动时检查服务是否被覆盖。当前阶段只应运行可信 Profile，插件可以读取所属 Agent 的数据库和模型凭据。
- **空间模型库**　所有者统一管理连接，每个 Agent 在「运行配置 → 模型」选择获准使用的模型及默认值。业务 API 与 Playground 可以在同一会话中切换模型，换网关或轮换密钥无需重新发布 Profile。
- **上传即预检**　上传 `.tgz` 后先做静态检查，再安装依赖和启动预检。预检只提供空的只读凭据，允许获取数据库句柄，禁止实际读写。激活需要同时满足版本就绪和 Agent 已配置会话库。
- **按版本切换**　新请求绑定当前激活版本。旧版本继续处理此前已受理的排队及运行中任务，全部结束后回收。
- **执行与观测**　平台通过事务 Outbox 派发任务，同会话互斥，支持 `requestId` 幂等、取消及 SSE 断线续传。成员与所有者可在[执行追踪](#执行追踪)查看历史调用、请求上下文与原始事件。

### 系统架构

```mermaid
flowchart LR
    Caller["业务调用方 / 控制台"] -->|HTTP / SSE| API["API"]
    API -->|元数据、会话归属、Run 和 Outbox| Meta[("平台库")]
    API -->|派发和取消| Redis[("Redis")]
    API -.->|载体驱动| Build["安装和预检"]
    Redis -->|按版本消费、订阅取消| Worker["可信 Worker"]
    Worker <-->|版本、加密凭据、Run 和执行事件| Meta
    Worker <-->|WebSocket| Runtime["各版本的 AgentRuntime"]
    Runtime -->|原生会话和写租约| Sessions[("Agent 绑定的会话库")]
    API -->|配置、初始化、查询历史| Sessions
    Runtime --> Resources["本 Agent 的模型、业务库和外部服务"]
```

| 进程 | 启动方式 | 职责 |
|---|---|---|
| API | `npm run start:api` | 提供管理、调用和 SSE 接口，调度安装和预检，派发任务和广播取消。 |
| Worker | `npm run start:worker` | 每秒核对激活及排空中的版本，管理 Runtime，按版本消费队列，校验凭据请求，按 100 毫秒批量写入 Run 事件并结算。 |
| AgentRuntime | Worker 自动启动 | 每个版本一个进程，加载 Profile，主动回连 Worker，直连模型、会话库和业务库。 |

首版只部署**一个 Worker**。每个实例启动时，Worker 将一次性随机令牌绑定到 Agent、版本和实例 ID。Runtime 经 WebSocket 鉴权并上报 `ready` 后，Worker 才开始消费对应队列。任务、事件、取消与凭据请求共用该连接。断线后 Worker 将在途 Run 结算为失败，回收进程，按 1～30 秒指数退避重新启动仍有需要的实例。

### 核心概念

| 概念 | 说明 |
|---|---|
| **Workspace** | 工作空间，成员角色与 Agent 的归属边界。注册时自动创建，用户可加入多个空间。 |
| **Agent** | 平台上的逻辑智能体实体，拥有独立 API Key、凭据空间、业务库绑定空间和当前激活版本指针。 |
| **Profile** | 业务方开发的标准 Node/pnpm 目录，声明 `@dsh-cloud/profile-base`、`cordis.patch.yml` 和业务插件，打包为 `.tgz` 上传。 |
| **Version** | 一次 Profile 上传对应的不可变构建产物，状态为 `building` / `ready` / `failed`；配置会话库后可以激活或回滚到 `ready` 版本。 |
| **Session** | 归属于某个 Agent 的会话上下文；DSH 原生会话事件保存在会话库中，支持跨版本延续和中断恢复。 |
| **Run** | 会话内的一次单轮执行请求，状态机为 `queued` → `running` → `completed` / `failed` / `cancelled`。 |
| **Credential** | 按 Agent 隔离并加密存储的密钥（如 `ORDER_API_KEY`），每次解析实时读库，轮换即时生效。 |
| **数据库** | 由工作空间统一维护。每个 Agent 绑定一个必需的会话库和任意个按名称使用的业务库，所有版本共用。 |

### 仓库结构

- `apps/api` 提供 HTTP 和 SSE 接口。`services` 负责 Agent、版本、凭据、数据库绑定、运行及控制台业务。
- `apps/web` 提供 React + TypeScript 控制台，用于管理 Agent、版本和配置，以及使用登录态运行 Playground。
- `apps/cli` 提供 `dsc init`、`dsc dev`、`dsc deploy`、Profile 模板与独立安装包的构建入口。
- `apps/agent-worker` 负责版本编排、队列消费、WebSocket 通道、凭据鉴权和 Run 状态机。
- `apps/agent-runtime` 负责云端 Profile 预检和运行，挂载 Agent 的会话库。
- `packages/runtime` 提供云端和本地共用的 Profile 加载、宿主审计、凭据通道、模型装配、业务库与执行逻辑。本地宿主由 CLI 启动，使用 DSH 原生 JSONL 存储。
- `packages/runtime-driver` 统一实现安装、预检和正式实例的启动及清理，处理产物复制和回连地址。
- `packages/profile-base`：可发布基础 bundle、共同启动函数 `bootProfile`、Run Context 与业务库接口类型。
- `packages/platform` 提供加解密、数据库与模型凭据格式和键名规则、Profile 静态检查等共享能力。
- `packages/platform-database` 由 API 和 Worker 访问，包含平台实体和仓储。
- `packages/database` 提供会话库实体与仓储、建表逻辑和内置驱动清单。
- `packages/database-client` 提供驱动注册表、统一 SQL 接口和连接池，按引擎、目标配置与只读标志复用连接。
- `packages/database-driver-postgres` 和 `packages/database-driver-mysql` 分别管理引擎依赖、事务、只读访问与建表锁。
- `packages/queue`：BullMQ 队列发布/消费封装与 Redis 取消频道。
- `packages/config` & `packages/contracts`：环境变量加载与跨进程契约类型。
- [平台介绍 Agent](examples/platform-guide/README.md) 是一个只配置系统提示词的最小 Profile。给它授权对话模型后，可以在 Playground 询问部署、调试和业务接入步骤。
- `examples/echo-server.ts` 提供本地回显模型，供自动化测试和离线联调使用。它会忽略系统提示词，原样返回输入并加上 `echo:` 前缀。

---

## 二、用户使用手册

---

### A. 平台部署与运维

#### 1. 环境要求

- **Node.js 24+**
- **pnpm**（本次验证使用 `10.13.1`，用于安装上传的 Profile）
- **Redis**（BullMQ 任务队列与取消通知频道）
- **关系型数据库** 平台库、会话库和 Agent 业务库只支持 PostgreSQL 和 MySQL。部署时请使用空平台库，首次启动自动建表。每个 Agent 在激活前需绑定可写的会话库。

#### 2. 安装、构建与自检

```sh
npm ci
npm run build
npm run profiles:prepare
npm run check
node --test scripts/*.test.ts
npm run smoke
```

- `npm run build` 构建 CLI 和控制台。CLI 构建时会编译并打包 `packages/profile-base`。单独运行 `npm run cli:pack` 即可生成供开发者安装的 `artifacts/dsh-cloud-cli-0.0.0.tgz`，用法见[开发一个 Agent Profile](#b-开发一个-agent-profile无需平台源码)。
- `npm run profiles:prepare` 将本地 `packages/profile-base` 打包到 `examples/platform-guide/vendor/`，并更新示例的 `pnpm-lock.yaml`。上传步骤见[打包和运行](examples/platform-guide/README.md#打包和运行)。
- 运行测试和冒烟检查需要本机 Docker。两条命令自动启动临时 `postgres:17-alpine` 容器，每个用例独立建库，结束后移除容器。它们不使用部署配置，平台运行和上传预检也不依赖 Docker。
- `node --test scripts/*.test.ts` 验证 Agent 隔离、凭据串行修改、会话切库和写租约、只读业务库、事务更新和连接回收。
- `npm run smoke` 在临时 PostgreSQL 实例中分开创建平台库和会话库，进程内直接派发 Outbox 任务，无需 Redis。覆盖预检隔离、Runtime 重启后续聊、API 历史读取、幂等冲突、并发互斥与 SSE 续传。

#### 3. 环境变量配置

复制 [.env.example](.env.example) 为 `.env` 并填写：

| 变量名 | 必填 | 默认值 | 说明 |
|---|---|---|---|
| `PLATFORM_MASTER_KEY` | 是 | 无 | 随机 32 字节 Base64，用于加密/解密数据库中的凭据和业务库连接串。**重启与多实例必须保持一致**。 |
| `COOKIE_SECURE` | 否 | `false` | HTTPS 反代设为 `true` 并保留外部 Host（含非默认端口）。API 将按 HTTPS 校验 Origin，并为 Cookie 添加 Secure。 |
| `DATABASE_TYPE` | 否 | `postgres` | 平台库引擎，可选 `postgres` 或 `mysql`。 |
| `DATABASE_URL` | 是 | 无 | 与所选引擎匹配的 PostgreSQL 或 MySQL 连接串，包含数据库名。 |
| `DATABASE_POOL_SIZE` | 否 | `10` | PG/MySQL 连接池大小。 |
| `REDIS_URL` | 否 | `redis://127.0.0.1:6379` | Redis 连接地址。 |
| `PROFILE_ARTIFACTS_DIR` | 否 | `data/profiles` | 已安装 Profile 产物存放目录。本机部署的 API 和 Worker 必须都能访问该目录。 |
| `RUNTIME_DRIVER` | 否 | `process` | API 和 Worker 使用同一载体。当前只支持 `process`。 |
| `RUNTIME_CALLBACK_URL` | 否 | `ws://127.0.0.1:0/runtime` | Worker 的回连入口，仅接受本机回环 `ws://` 地址。端口 `0` 自动分配，Worker 将实际地址传给子进程。 |
| `WORKER_CONCURRENCY` | 否 | `3` | 每个版本的并发 Run 数。 |
| `WORKER_LOCK_MS` | 否 | `30000` | BullMQ 任务锁时长（毫秒）。 |
| `HOST` / `PORT` | 否 | `0.0.0.0` / `3000` | API 监听地址与端口（`.env.example` 示例为 `127.0.0.1:3000`）。 |
| `CORS_ORIGINS` | 否 | 空 | 允许跨域的 Origin，逗号分隔。 |
| `DSH_CLOUD_ENV_FILE` | 否 | 项目根目录 `.env` | 可选，指定自定义环境变量文件路径。 |

**配置会话库**　由所有者在工作空间「数据库」添加可读写的 PostgreSQL 或 MySQL 连接，再在 Agent「运行配置 → 数据库 → 会话存储」绑定。请提前建库，确保 API 和 Runtime 可访问，并授予建表和读写权限。测试连接只执行 `SELECT 1`。保存时检查会话表字段和读写权限，失败保留原配置。该 Agent 仍有任务排队或执行时，切换返回 `409`。

首次初始化会创建 `sessions`、`session_events` 和 `session_writers`。目标库没有会话库初始化标记却已存在任一同名表时，保存返回 `400` 并提示冲突表名，平台不会改动目标库。已由平台初始化的会话库可直接复用。

**数据边界**　平台库保存 `agent_sessions` 归属索引和 Run 的输入、调用上下文、选择的模型及执行事件，用于调度、结果查询和 SSE 续传。API 先验证归属，再读取会话库中的 DSH 原生历史。Runtime 直接使用所配会话库，可访问其中全部会话。两个 Agent 配置相同的外部数据库即共享其中的数据。请为需要隔离的 Agent 分配独立数据库与账号，切勿把部署凭据配置给 Agent。

**切换生效时机**　API 查询历史、Runtime 创建或打开会话时都会读取最新凭据。已打开的句柄使用原库直至关闭。平台只读当前绑定的会话库，切换前请自行迁移完整历史。API 和 Runtime 各自复用连接池，空闲一分钟后回收。

**凭据存储**　模型连接和数据库连接在空间内各自加密保存。Agent 绑定资源时，平台在同一事务内生成该 Agent 的凭据。资源变更时，同一事务内更新所有关联副本，任意一条失败均回滚。`credentials` 表以 `(owner_id, key)` 为主键。平台分类 `kind` 与 DSH 记录类型 `record_kind` 分开存储。数据库连接配置和只读标志都保存在加密的 `GrantRecord.payload` 中。

| 归属 | 键示例 | kind | record_kind |
|---|---|---|---|
| Agent ID | `ORDER_API_KEY` | secret | 空 |
| Agent ID | `example/auth` | 空 | api-key 或 grant |
| Agent ID | `databases/orders` | database | grant |
| Agent ID | `database/sessions` | session-database | grant |
| Agent ID | `dsh-cloud-models/shop` | model | grant |
| Agent ID | `dsh-cloud/default-model` | model | grant |

Runtime 的 `ctx.credentials.resolve()` 解析字符串密钥，`readRecord()` 读取结构化记录。Worker 仅按连接绑定的 Agent 取数。**同一 Agent 的所有版本和插件都可以读取该 Agent 的凭据**。用户删除或更新凭据后，已发出的长期密钥仍可能有效，需要立即失效时请在外部服务撤销或轮换。

字符串密钥、数据库、模型及默认模型由管理端维护。插件可用 `modifyRecord()` 修改自定义记录。Worker 按 Agent 和记录键串行执行读取、回调与提交，删除同一记录也会等待。回调在 Runtime 执行，等待期间不占用平台库连接。断线时取消该实例仍在排队的写请求。已发出且尚未返回的回调要等实例退出后才释放写锁。

持久化插件在独立的 Cordis 上下文中使用 `database/sessions`。业务库使用 `databases/<名称>`，名称中的 `-` 和 `_` 分别编码为 `--` 和 `-u`。Profile 和管理 API 直接用原始名称，名为 `sessions` 的业务库与会话库互不影响。

请执行以下命令生成主密钥，保存在部署环境中。

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

#### 4. 启动服务

在两个终端分别运行以下命令。API 和 Worker 共用平台库、Redis、主密钥和 Profile 产物目录。

```sh
npm run start:api
npm run start:worker
```

- `GET /health` 检查 API 进程是否可用。Worker 日志中出现对应版本的 `Ready` 表示 Runtime 已就绪。
- Runtime 启动和每个 Run 开始时同步模型目录，每次调用准备时刷新目标连接。密钥引用与服务地址绑定，地址变化或连接撤销后旧引用失效。
- 每次新数据库操作按名称读取配置，无需重启或重新发布。
- 正常停机请向 Worker 发送 `SIGINT` 或 `SIGTERM`，也可在终端按 Ctrl+C。Runtime 使用独立进程组。Worker 停止领取新任务，给在途任务和已开始的凭据修改共计最多 30 秒完成，随后关闭通道并回收 Runtime。

---

### B. 开发一个 Agent Profile（无需平台源码）

安装 Node.js 24+ 和 pnpm（已验证 10.13.1），从平台方取得 CLI 压缩包。在压缩包所在目录执行以下命令。创建和本地调试无需平台账号或源码，只有部署时需要登录。

```sh
npm install --global ./dsh-cloud-cli-0.0.0.tgz
dsc init my-agent
cd my-agent
dsc dev
# 完成调试后按 Ctrl+C 退出。部署时需要平台账号。
dsc deploy
```

`dsc init <目录>` 接受新目录或空目录，遇到已有文件会指出冲突并停止。它会安装依赖、生成锁文件并运行平台的静态检查。安装失败时保留已生成的文件，按终端提示在项目目录重试 pnpm 命令即可。

在 `cordis.patch.yml` 修改系统提示词，在 `plugins/count-characters.ts` 修改示例工具。`count_characters` 按 Unicode 码点统计文本长度，无需外部服务。请把 `vendor/` 中的底座压缩包、`pnpm-workspace.yaml` 和 `pnpm-lock.yaml` 一起提交。Git 默认忽略 `node_modules/` 和 `.dsh-cloud/` 中的全部本地数据。

已有 Profile 可以在根目录直接执行 `dsc dev`。缺少底座依赖时会按锁文件安装。命令仅监听本机回环地址，打印工作台地址并尝试打开浏览器，按 Ctrl+C 退出。同一项目只能运行一个 `dsc dev`，可用多个浏览器窗口打开同一地址。插件拥有当前用户的文件和网络权限，只运行可信项目。

- 在「工具」选择示例工具并输入文本，可直接执行。独立试跑会真实调用工具，不带对话 Agent 或本轮 `context`，结果不写入会话。
- 在「开发配置」添加模型连接并选择默认模型。本轮显式选择优先，其次沿用会话选择。业务库和凭据按插件使用的名称配置。同名数据库不能重复添加，换库或调整只读设置请编辑已有连接。系统凭据存储保管本机加密密钥，项目的 `.dsh-cloud/credentials` 仅保存密文与密钥索引。调试历史可能包含业务内容，保存在 `.dsh-cloud/sessions/` 与 `.dsh-cloud/runs/`，请勿上传。
- 在左侧发送消息、停止或切换会话，点历史回复查看执行追踪。「提示词」只列出选中轮次的模型请求。若该轮在发起请求前失败，面板会显示「本轮暂无模型请求」。
- 工作台监听根目录的 `package.json`、`cordis.patch.yml`、`compatibility.json`，以及项目内的模块依赖和 Cordis 引用的配置。生成报告、日志或缓存不会触发重载。插件自行用 `fs` 读取的文件不会自动加入监听。
- 保存时会等当前对话和工具执行结束才重启 Runtime。若插件仍在初始化，保存会中止旧的加载并使用新代码。启动超过 60 秒会报错，到「插件与日志」查看原因。因缺少导入文件导致加载失败时，补回文件即可自动重载。
- 最新一轮结束、失败或停止后，可点「重新执行」。工作台从该轮开始前的历史创建新会话，复用原输入、`context` 和显式选模，也可以先在顶部改选模型。重跑使用当前代码和资源，**写库、发送消息等操作可能再次发生**。点击来源可回到原会话对照。异常退出后，工作台把未结束的轮次标为失败，按已落盘的事件恢复追踪，不会自动重跑。日志中缺少结果的工具也可能已经完成写入，重跑前请核对实际业务数据。

部署流程见[打包和上传](#7-打包-profile)。手动创建项目时可参考[平台介绍 Agent](examples/platform-guide/) 和以下文件说明。

#### 1. 目录结构

```text
my-agent/
├── package.json            # 声明依赖和底座 bundle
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
      // context 不会自动写入模型提示词或 DSH 历史。工具返回值会提供给模型。
      const runCtx = getRunContext<{ userId?: string }>(exec)

      // 在同一次读操作中确定 SQL 占位符与查询目标。
      const rows = await kb.read(tx => {
        const sql = tx.type === 'postgres'
          ? 'SELECT title FROM docs WHERE title LIKE $1 LIMIT 5'
          : 'SELECT title FROM docs WHERE title LIKE ? LIMIT 5'
        return tx.query<{ title: string }>(sql, [`%${args.keyword}%`])
      })

      // 第三方密钥通过 ctx.credentials.resolve() 解析，勿写入工具返回值。

      return { user: runCtx?.userId ?? null, titles: rows.map(r => r.title) }
    },
  }))
}
```

- **按名称使用业务库**　在 Agent 上配置 `kb` 后，插件直接调用 `ctx.databases.get('kb')`。无需在 Profile 中声明，激活时不检查业务库。名称以小写字母开头，可含小写字母、数字、下划线和连字符，最多 64 个字符。
- **延迟连接**　初始化和预检时可以获取句柄。预检期间 `query()`、`read()`、`transaction()` 和 `acquire()` 都会报错。运行时首次实际访问缺失的库会指出名称，配置后下次访问生效。
- **引擎与只读**　普通句柄不固定引擎和权限。在 `read` 或 `transaction` 回调中通过 `tx.type` 选取占位符。需要跨操作固定目标时，用 `const db = await kb.acquire()` 获取带 `type` 和 `readonly` 的连接，最后在 `finally` 里调用 `db.release()`。空间数据库或 Agent 槽位任一要求只读时，连接禁止写事务。插件可以读取数据库凭据，需要强制只读时请同时给数据库账号限制权限。
- **Run Context 隔离**：`context` 仅通过进程内 `WeakMap` 绑定在当前 Agent 对象内存中，下一轮不继承，也不进入模型消息或 SSE 事件流（平台 `runs.context` 仅用于在队列调度时经 Worker 传给 Runtime）。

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

在 Profile 根目录运行 `dsc dev`，无需登录平台、启动 Worker 或准备会话库。CLI 将工作台与 Runtime 分开运行，自动装配模型、持久化、凭据和数据库插件。Profile 只包含提示词、业务插件及其依赖。

`dev` 和 `deploy` 首次使用时都会在项目中创建 `.dsh-cloud/`，并在目录内写入忽略全部内容的 `.gitignore`。同机移动整个项目时请保留该目录。重新从 Git 检出则有独立的配置、会话和部署目标。保存开发配置或登录平台需要可用的系统凭据存储。

#### 7. 打包 Profile

在 Profile 根目录执行 `dsc deploy`。已有项目可以直接部署，无需先运行 `init` 或 `dev`。

1. 输入站点根地址。远程站点必须使用 HTTPS，包括内网站点。仅本机回环地址（`localhost`、`127.0.0.0/8`、`[::1]`）允许 HTTP，例如 `http://127.0.0.1:3000`。登录后选择工作空间和已有 Agent，或输入名称立即创建 Agent。取消后续上传会保留已创建的 Agent。仅成员和所有者可部署。站点登录态保存在系统凭据存储，过期时命令会提示重新登录。项目内的 `.dsh-cloud/deploy.json` 只记录站点、工作空间 ID 和 Agent ID，下次可回车沿用或改选。
2. CLI 核对平台的 DSH 和底座版本，在临时目录对同一份文件做静态检查和打包，并检查平台上传大小上限。它会跳过各层的 `.dsh-cloud/`、`.git/`、`node_modules/`、`.env*` 和包管理器认证配置，拒绝待上传内容中的符号链接。**其余文件即使被 Git 忽略也可能上传**。核对文件清单和目标后，按需填写版本说明，输入 `y` 才会上传。
3. 上传后查看版本 ID、管理链接和预检结果。预检失败时保留原激活版本。版本就绪且已绑定可写会话库时，输入 `y` 激活。缺少会话库时，按提示打开运行配置，完成绑定后在版本管理页激活已有版本即可。云端模型和其他资源需单独配置，未配置模型也可以激活，但无法对话。
4. 如果激活响应丢失，CLI 会查询该版本的当前激活状态，不会自动重发激活请求。若回查也失败，按终端输出的版本 ID 和版本管理链接核对结果。

如果使用控制台手动上传，压缩包**根目录必须直接包含 `package.json`**（不能多套一层目录），上限 64 MiB。只打包运行所需文件，排除 `.dsh-cloud/`、`.env`、`node_modules/`、`.git/` 和符号链接。在 Profile 根目录运行以下命令。

```sh
tar -czf ../my-agent.tgz package.json pnpm-lock.yaml pnpm-workspace.yaml vendor cordis.patch.yml plugins
```
（若基础包已发布至 npm，打包列表省略 `pnpm-workspace.yaml` 和 `vendor`。）

---

### C. 平台管理手册（Platform API）

打开[控制台](http://127.0.0.1:3000/console/)注册或登录。控制台与 `/platform/*` 同源部署，开发时由 Vite 代理，详见[控制台说明](apps/web/README.md)。使用空的 PostgreSQL 或 MySQL 平台库，当前结构版本为 13。账号开放注册，注册者即可上传 Profile，请将**整个站点和 API** 限制在可信网络内。

#### 登录和权限

用户名为 3～32 位英文字母、数字、下划线或连字符，统一转小写。密码为 8～128 位，服务端使用随机盐和 scrypt 保存哈希。注册和登录成功返回 `{id,username,displayName}`，并设置为期 7 天的 `dsh_session`（HttpOnly、SameSite=Lax、Path=/platform）。所有写请求都必须携带与站点一致的 `Origin`，包括注册和登录。未登录返回 `401`，来源不符或角色不足返回 `403`，非成员访问空间或 Agent 返回 `404`。

注册时自动创建工作空间，创建者为所有者。所有者（`owner`）管理空间、成员、模型库和数据库池。成员（`member`）和所有者都能管理 Agent、版本、模型授权、数据库绑定、凭据和 API Key。访客（`viewer`）可以查看成员、Agent 与配置概览，也可以在 Playground 对话。访客不能修改配置、查看 API Key 或执行追踪。退出或调整角色后，权限从下一次请求起生效。退出空间不会吊销已经签发的业务 Key。

下表均相对 `/platform`。请求体默认使用 JSON，成功默认返回 `200`，无正文的写操作返回 `204`。失败信息见 `message`。

| 方法 | 路径 | 请求与结果 |
|---|---|---|
| POST | `/auth/register`、`/auth/login` | `{username,password}`，注册可带 `displayName`。重名注册返回 `409`，登录失败统一返回 `401`。 |
| GET | `/auth/me` | 当前用户信息。 |
| PUT | `/auth/password` | `{oldPassword,newPassword}`，原密码错误返回 `400`。成功后吊销其余会话。 |
| POST | `/auth/logout` | 吊销当前会话并清除 Cookie。 |
| GET、POST | `/workspaces` | 获取所在空间列表，或传 `{name}` 新建。空间包含 `id,name,role`。 |
| PATCH | `/workspaces/:wid` | 所有者传 `{name}` 重命名。 |
| GET | `/workspaces/:wid/members` | 成员的账号信息和 `role`。 |
| PATCH、DELETE | `/workspaces/:wid/members/:userId` | 所有者传 `{role}` 改角色或用 DELETE 移除成员。 |
| POST | `/workspaces/:wid/leave` | 退出空间。移除、退出、降级导致无所有者时均返回 `409`。 |
| GET、POST | `/workspaces/:wid/invitations` | 所有者查看待接受邀请，或用 `{username,role}` 发出邀请，返回 `{id}`。已加入或已有邀请返回 `409`。 |
| DELETE | `/workspaces/:wid/invitations/:invitationId` | 所有者撤销待处理邀请。 |
| GET | `/invitations` | 自己收到的邀请列表，每条包含 `id,workspaceId,workspaceName,role`。 |
| POST、DELETE | `/invitations/:invitationId/accept`、`/invitations/:invitationId` | POST 接受，DELETE 拒绝。邀请已处理或不属于自己返回 `404`。 |

#### 部署与调试

在 Agents 创建 Agent，上传 Profile 压缩包并等待预检通过。配置模型、会话库和所需业务凭据后激活版本。Playground 直接使用登录态，业务系统在「运行配置」签发专用 Key。调试接口在 `/platform/agents/:id/playground` 下提供 `POST /sessions`、`POST /sessions/:sessionId/runs`、`POST /runs/:runId/cancel` 和 `GET /runs/:runId/events`，请求、返回值和 SSE 续传规则见下文同名业务接口。

#### 执行追踪

打开当前 Agent 的「执行追踪」，或在 Playground 发送消息后点击「查看 Trace」。工作台支持按会话和 Run 定位模型请求、工具调用与错误，详见[控制台说明](apps/web/README.md#执行追踪)。

仅限当前工作空间的 `member` 和 `owner`，使用平台登录 Cookie。未登录返回 `401`，访客返回 `403`，非空间成员、Agent 不存在或会话不属于该 Agent 时返回 `404`。列表和详情均为只读，时间戳为 Unix 毫秒。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/platform/agents/:agentId/sessions` | 返回 `{sessions,hasMore}`，按最近活跃时间、会话 ID 倒序。可选 `page` 从 1 开始，默认 1，最大 2147483647。每页 `limit` 默认 20，范围 1～100。用 `q` 搜索会话 ID、任一 Run ID 或首条完整输入中的字串（最多 256 字符），`hasIssue=true` 限定有失败、模型重试或工具报错的会话。非法参数返回 `400` |
| GET | `/platform/agents/:agentId/sessions/:sessionId/trace` | 返回 `{sessionId,runs,state,header,events}`，Run 按创建时间升序，原生事件按 `seq` 升序。事件来自当前会话库，包含未精简的流式记录 |

列表只查平台库。每项含 `sessionId,createdAt,lastActiveAt,runCount,firstInput,latestRun,hasIssue`。最近活跃时间取各 Run 提交和结束时间的最大值。首条输入截取前 160 字符，最后一次 Run 含 `id,status,agentVersionId,model`。没有 Run 时，最近活跃时间取会话创建时间，输入和最后一次 Run 均为 `null`。

详情中的 Run 含 `id,status,input,context,model,agentVersionId,requestId,createdAt,startedAt,finishedAt,updatedAt,seqStart,seqEnd,error`。`model` 仅表示显式选择，实际模型见 `request/header`。`seqStart` 和 `seqEnd` 是 Worker 已提交的原生事件闭区间，无记录时为 `null`。会话库与平台库独立提交，区间可能暂时缺失。会话库读取状态 `state` 为 `ok`、`empty`（尚无事件）、`not_configured`（未绑定）或 `unavailable`（读取失败）。后三种状态仍返回 `200`、平台 Run 和空事件列表，未读到会话头时 `header` 为 `null`。追踪使用只读连接，连接超时为 5 秒，PostgreSQL 单次查询也限时 5 秒。

会话库保存原始 DSH 记录。插件的纯信息事件须标记 `ignorable: true`，才能在当前 DSH 未注册该类型时持久化并恢复会话。未知的必填事件仍会被拒绝。业务输入、`context`、模型消息、工具参数和插件内容会向有追踪权限的人展示，请勿写入密钥。

#### 模型连接

连接属于工作空间。所有者新建连接后，在 Agent 侧按连接勾选模型，再设置默认值。创建连接不会自动授权。修改连接时，平台在同一事务内只更新已授权 Agent 的加密凭据，保留每个 Agent 的模型子集。不能删除已被授权的连接或模型，冲突返回 `409` 和关联 Agent 名称。

`PUT` 提交完整连接，`name` 是显示名称，URL 中的 Provider ID 匹配 `^[a-z][a-z0-9-]{0,63}$`。`protocol` 取 `openai-completions`、`openai-responses` 或 `anthropic-messages`。`baseURL` 必须是 HTTP(S) 根地址，不含用户名、密码、空白、查询参数或片段。新增时必填 `apiKey`，原地址更新时可省略以保留密钥。

**更换地址前请确认历史消息和工具结果可以发往新地址**，包括当前 Run 的下一次调用。更换时填写新密钥，并提交 `previousBaseURL` 确认原地址。不匹配返回 `409`。删除连接后不再发放密钥，已发出的请求无法撤回。

`models` 是完整白名单。没有 Agent 引用时可传空数组停用该连接。每项必填 `id`（同连接内唯一、无空白、最长 256 字符），其余字段可省略以使用适配器默认能力。

| 字段 | 含义 |
|---|---|
| `name` | 模型显示名称。改名保留旧会话选择。 |
| `contextWindow`、`maxTokens` | 上下文窗口和输出上限，均为正整数。两者同时填写时，输出上限不能超过窗口。 |
| `input` | 从 `text`、`image` 选择至少一种。文本对话要求支持 `text`。 |
| `reasoningEfforts` | 模型支持的推理强度，可选 `minimal`、`low`、`medium`、`high`、`xhigh`、`max`。空数组表示不支持推理。 |

模型配置写入成功返回 `204`，参数无效或默认模型不在当前目录返回 `400`，Agent 不存在返回 `404`。移除默认模型会在同一事务中清空默认值。自定义凭据的 `ref` 匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，模型专用前缀 `DSH_CLOUD_MODEL_` 不可用。

#### 数据库池与绑定

所有者创建数据库连接，填写 `name`、`type`（`postgres` 或 `mysql`）和包含数据库名的 `url`。默认 `poolSize` 为 10，`readonly` 为 `false`。列表和创建结果包含 `id,name,type,target,poolSize,readonly`，其中 `target` 仅展示主机、端口和库名。绑定使用稳定的 `id`。其他空间的数据库与不存在的数据库均返回 `404`。

会话库必须可写。绑定或更换前先确认该 Agent 空闲，再初始化目标库，落库前再次检查。修改用作会话库的连接引擎或 URL（含密码）时，对所有关联的会话库使用者执行同样的空闲检查。初始化失败返回 `400`，有排队或运行中任务、校验期间目标发生变化、将会话库设成只读均返回 `409`。解除会话库绑定同样要求空闲，重新绑定前无法激活、提交新 Run 或读取历史。删除任何正在使用的空间数据库返回 `409` 并列出相关 Agent。

Agent 的 `sessionDatabaseVersion` 是会话库目标的不透明标识，未绑定时为 `null`。更换绑定资源、引擎或完整 URL（含查询参数和密码）时标识改变，改名或调整连接池大小时保持不变。Playground 根据该标识决定是否开启新会话。

业务库的槽位名匹配 `^[a-z][a-z0-9_-]{0,63}$`，对应 Profile 的 `ctx.databases.get(名称)`。绑定可限制只读、覆盖连接池大小。每次 PUT 完整替换该槽位设置，省略覆盖值即继承空间配置。资源级只读无法被槽位解除。解除绑定只影响指定槽位。

#### 管理接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/platform/system` | Node、DSH、profile-base 版本、平台数据库类型和上传大小上限。 |
| `GET` | `/platform/workspaces/:wid/agents`、`/platform/agents/:id` | 当前工作空间的 Agent 列表或单个详情，包含会话库配置状态 `sessionDatabaseConfigured` 和目标标识 `sessionDatabaseVersion`、激活和排空状态、24 小时调用量及任务统计。 |
| `POST` | `/platform/workspaces/:wid/agents` | 创建 Agent，正文 `{"name":"...","description":"..."}`，说明可选。 |
| `PATCH` | `/platform/agents/:id` | 修改名称或说明，成功返回 204。 |
| `GET` | `/platform/agents/:id/versions` | 按上传时间倒序返回版本摘要、激活和排空状态。`canActivate` 表示版本已就绪、尚未激活且 Agent 已配置会话库。 |
| `POST` | `/platform/agents/:id/versions` | 上传 `.tgz` 构建并预检，变更说明可用表单字段 `summary` 或 URI 编码的请求头 `x-version-summary`，返回 `201` 版本详情（失败版本自动清理安装目录并保留报告）。 |
| `GET` | `/platform/agents/:id/versions/:vid` | 查询版本状态与完整 `preflightReport`（含安装日志与错误原因）。 |
| `POST` | `/platform/agents/:id/versions/:vid/activate` | 激活或回滚到指定版本。版本未就绪或缺少会话库时返回 `409`。 |
| `GET` | `/platform/models/catalog` | 内置 DeepSeek、OpenAI 和 Anthropic 的预设地址、协议与候选模型。只有已授权给 Agent 的模型才可选。 |
| `GET` | `/platform/agents/:id/models` | 返回 `{providers, defaultModel}`，默认值可为 `null`。每条连接含 `id` 和 `hasApiKey`，不返回密钥。 |
| `GET` | `/platform/workspaces/:wid/models/providers` | 空间连接与模型清单，包含 `id,name,protocol,baseURL,models,hasApiKey`，不返回密钥。 |
| `PUT` | `/platform/workspaces/:wid/models/providers/:provider` | 创建或替换一条连接，正文包含 `name,protocol,baseURL,models`，密钥与地址变更见上文。 |
| `DELETE` | `/platform/workspaces/:wid/models/providers/:provider` | 删除无引用的连接及所属模型。 |
| `PUT` | `/platform/agents/:id/models/grants/:provider` | 用 `{"modelIds":["chat-pro"]}` 替换该连接下的授权。空数组移除整条连接凭据。按 Agent 所在空间查找连接，缺失返回 `404`，模型未启用返回 `400`。 |
| `PUT` | `/platform/agents/:id/models/default` | 设置默认模型，传 `{"model":null}` 清空。 |
| `GET` | `/platform/agents/:id/credentials` | 凭据名称、脱敏预览和更新时间。 |
| `GET`、`POST` | `/platform/workspaces/:wid/databases` | 查询列表或创建数据库连接，字段见上文。 |
| `PATCH`、`DELETE` | `/platform/workspaces/:wid/databases/:databaseId` | 按需修改连接字段，未提交的字段保持原值。DELETE 仅移除连接。成功返回 `204`。 |
| `POST` | `/platform/workspaces/:wid/databases/test`、`/platform/workspaces/:wid/databases/:databaseId/test` | 仅所有者。前者需传 `type,url`，可传 `poolSize,readonly`。后者可空请求体测试当前连接，也可按 PATCH 字段试用新设置。返回 `ok,latencyMs,type,readonly`，连接失败时另带 `error`。 |
| `GET` | `/platform/agents/:id/session-database` | 未绑定返回 `{"configured":false}`，已绑定返回 `configured: true` 和 `databaseId,name,type,target,poolSize`。 |
| `PUT`、`DELETE` | `/platform/agents/:id/session-database` | PUT 传 `{"databaseId":"<ID>"}` 绑定或更换，选择只读资源返回 `400`。DELETE 解绑。成功返回 `204`。 |
| `GET` | `/platform/agents/:id/databases` | 业务库列表含 `slot,databaseId,name,type,target,updatedAt`，生效值 `readonly,poolSize` 和槽位设置 `readonlyOverride,poolSizeOverride`。 |
| `PUT`、`DELETE` | `/platform/agents/:id/databases/:slot` | PUT 传 `{"databaseId":"<ID>","readonly":true,"poolSize":3}`，后两项可省略。DELETE 解绑。成功返回 `204`。 |
| `GET` | `/platform/agents/:id/api-keys` | 按签发时间倒序返回密钥。已吊销密钥的 `key` 为 `null`。 |
| `PUT` | `/platform/agents/:id/credentials/:ref` | 新增/更新加密凭据，正文 `{"value":"..."}`，立即生效。 |
| `DELETE` | `/platform/agents/:id/credentials/:ref` | 删除凭据。 |
| `POST` | `/platform/agents/:id/api-keys` | 签发调用密钥，可选正文 `{"name":"..."}`，返回 `{"id":"...","key":"dsh_..."}`。 |
| `DELETE` | `/platform/agents/:id/api-keys` | 吊销调用密钥，正文 `{"keyId":"签发时返回的id"}`。 |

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
| `POST` | `/v1/sessions` | 仅在平台库登记新会话归属，返回 `{"sessionId":"..."}`。 |
| `POST` | `/v1/sessions/:id/runs` | 异步提交 Run，返回 `202 {"runId":"..."}`，支持 `requestId` 幂等。 |
| `POST` | `/v1/sessions/:id/invoke` | 提交并阻塞等待至终态，返回 `{"runId","status","output","error"?}`。 |
| `GET` | `/v1/runs/:id` | 查询 Run 状态、本次显式选择的 `model`（未指定为 `null`）、时间戳与最新事件序号 `lastEventSeq`。 |
| `GET` | `/v1/runs/:id/events` | 订阅 Run 实时与历史事件流（SSE），支持 `Last-Event-ID` 或 `?after=<seq>` 续传。 |
| `POST` | `/v1/runs/:id/cancel` | 取消排队中或执行中的 Run，返回 `{"runId","status"}`。 |
| `GET` | `/v1/sessions/:id/events` | 查询 DSH 原生会话历史；`after` 为 `-1` 至 `2147483647` 的整数，默认 `-1`，越界返回 HTTP 400，`limit` 默认 `200`（最大 `1000`）。 |
| `GET` | `/health` | 无需鉴权的进程健康检查。 |

#### 3. 关键行为与协议约定

- **会话库与归属**　向当前 Agent 的会话提交新 Run（含 `invoke`）或读取历史时，未配置会话库返回 `409`。对不属于本 Agent 的会话返回 `404`。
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
