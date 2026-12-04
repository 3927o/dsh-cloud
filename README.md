# dsh-cloud

从 `../ghost` 抽出来的 Agent Worker。和 ghost 的区别只有一处：Worker 不再加载写死的 `cordis-core.yml`，改为加载一个 Profile 目录（`agent.yml` + 它自己的 `node_modules`），数据库和会话持久化由 Worker 在 `boot()` 的 `prepare` 中注入。

DSH 版本：`0.2.3-alpha.3`（npm 上还没有正式的 0.2.3）。

## 目录

```text
apps/agent-worker/
  main.ts                 进程入口：BullMQ 消费 → run-handler → runtime
  run-handler.ts          准入、owner token、100ms 批量落事件（沿用 ghost）
  runtime/index.ts        AgentRuntime：boot(Profile) + prepare 注入；一个 run = 一个 turn
  plugins/                数据库 provider 与会话持久化插件（ghost 原样）
packages/
  database-client/        TypeORM 客户端，sqlite / postgres / mysql（ghost 原样）
  database/session/       sessions、session_events、session_writers（ghost 原样）
  database/business/      runs、run_events、run_outbox（改写，见下）
  queue/                  RedisQueue / QueueWorker（ghost 原样）
  contracts/              RunJob、RunEventPayload 等类型
  config/                 Worker 部署配置（.env）
examples/echo-agent/      最小 Profile：Agent 内核 + 回显模型（不需要密钥）
scripts/smoke.ts          不依赖 Redis 的端到端检查
docs/                     设计文档与评审意见
```

## 相对 ghost 的改动

| | ghost | 这里 |
|---|---|---|
| 插件树 | 写死的 `cordis-core.yml`，靠环境变量拼配置 | Profile 的 `agent.yml`；包名从 Profile 自己的 `node_modules` 解析 |
| 持久化 | yml 里的配置行 | Worker 在 `prepare` 中挂载；Profile 自己再挂一份会在启动时报错 |
| 会话定位 | `conversations` 表（userId + channel） | run 直接带 `session_id` |
| 对外事件 | `RunProjection` 折叠成视图 | 原样透传 `session/event` 与 `agent/assistant-stream`，只去掉 `assistant/message` 中重复的 `stream` 字段 |
| 同会话并发 | defer 排队 | 不排队，判失败 `SESSION_BUSY` |
| 模型 | 环境变量 `MODEL_PROVIDER/NAME` | run 可以带 `model`；新会话不带时取 Profile 中的 `agent-default-model`，已有会话沿用原来的选择 |
| `messages` 表 | 有 | 删除 |

## 运行

```bash
npm install
(cd examples/echo-agent && npm install --no-workspaces)
npm run smoke                     # SQLite，不需要 Redis
```

线上方式（需要 Redis）：

```bash
cp .env.example .env              # 设置 AGENT_PROFILE_DIR、数据库、REDIS_URL
npm run start:worker
```

## Profile 约定

- 入口文件是 `agent.yml`（可用 `AGENT_PROFILE_ENTRY` 修改），依赖需要先安装好；
- 不挂会话持久化，不挂数据库插件；
- DSH 版本与 Worker 一致。

## 还没做

- API（提交 run、SSE、outbox 投递）：ghost 的 `apps/api` 还没有搬过来。`run_outbox` 表和 `outboxStore` 已保留；
- 取消、Supervisor、上传与预检、凭据服务；
- 平台的模型配置与数据源（见设计讨论）；
- 经过 Redis 的完整链路没有在本机跑过：本机没有 Redis，Docker 也没有启动。
