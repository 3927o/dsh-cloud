# dsh-cloud

DSH Profile 的运行平台。一个 Agent 可以上传多个版本；API 负责鉴权、会话、run 和事件流，Supervisor 为各版本启动独立 Worker。Worker 注入会话持久化、凭据和业务数据库，Profile 只包含 Agent 内核配置和业务插件。

当前精确锁定 DSH `0.2.3-alpha.3`，基础 bundle 为 `@dsh-cloud/profile-base@0.2.3-alpha.3-1`。npm 尚无正式 `0.2.3`；Cordis 使用各包实际的独立版本号。具体方案差异见 [v2 实施说明](docs/实施说明-v2.md)。

## 运行

需要 Node.js 24+、pnpm（当前验证版本 12.23.0）、Redis。平台数据库支持 PostgreSQL、SQLite、MySQL；线上建议使用 PostgreSQL。本机检查使用独立临时库。

```sh
npm ci
npm run build
npm run profiles:prepare
npm run check
npm run smoke
npm --prefix profiles/onboarding-qa run check
npm --prefix profiles/onboarding-qa run smoke
```

`profiles:prepare` 构建并打包基础 bundle，放入两个示例 Profile 的 `vendor/`，再生成/更新 pnpm lockfile。基础包尚未发布到 npm，示例用 `pnpm-workspace.yaml` 将精确版本指向随包携带的 tarball；正式发布基础包后可以移除该 override 并重建 lockfile。上传前请重新执行准备命令。上传安装始终使用 frozen lockfile、禁用生命周期脚本。

复制 `.env.example` 为 `.env`，填写数据库、Redis 和两个平台密钥。`PLATFORM_MASTER_KEY` 是随机 32 字节的 Base64，`PLATFORM_ADMIN_KEY` 是管理接口的 Bearer token。主密钥用于解密已存凭据，重启时保持一致。

```sh
npm run start:api
npm run start:supervisor
```

运行一个 Supervisor，它与 API 共用平台数据库、部署密钥和 Profile 文件目录。Supervisor 管理 Worker；`start:worker -- <agentId> <versionId>` 仅用于单独调试。更新数据库绑定后重启相应 Worker 生效，凭据则每次解析读库，轮换立即生效。

## 上传与调用

管理请求带 `Authorization: Bearer <PLATFORM_ADMIN_KEY>`：

1. `POST /admin/agents`，正文 `{"name":"echo"}`，取得 Agent 的 `id`。
2. 在 Profile 根目录打包 `package.json`、`pnpm-lock.yaml`、`cordis.patch.yml`、业务插件；示例还需 `pnpm-workspace.yaml` 和 `vendor/`。不要打包 `node_modules`。
3. `POST /admin/agents/:id/versions`，以 `application/gzip` 发送 `.tgz`，或用 multipart 单文件上传。压缩包的根目录直接放 `package.json`，不额外套一层目录。接口等待安装、静态检查及独立进程预检，返回版本和报告。只有 `ready` 版本可激活。
4. `POST /admin/agents/:id/versions/:vid/activate`；同一接口可回滚。需要业务库的版本必须先绑定所有声明槽位。
5. `POST /admin/agents/:id/api-keys` 签发调用密钥，只在签发响应中返回明文。

调用请求带 `Authorization: Bearer <Agent API Key>`：

```http
POST /v1/sessions

{"sessionId":"..."}
```

```http
POST /v1/sessions/:sessionId/invoke
Content-Type: application/json

{"input":"你好","context":{"userId":"u1"},"requestId":"req-1"}
```

响应为 `{"runId":"...","status":"completed","output":"..."}`。也可用 `/runs` 异步提交，得到 `202 {runId}`，随后查询状态或连接 SSE。invoke 连接断开只停止等待，不取消已经提交的 run。

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/v1/sessions` | 签发所属当前 Agent 的会话 |
| POST | `/v1/sessions/:id/runs` | 提交 run，支持 requestId 幂等 |
| POST | `/v1/sessions/:id/invoke` | 等待结束，返回最后一条助手消息的文本 |
| GET | `/v1/runs/:id` | 状态与时间戳 |
| GET | `/v1/runs/:id/events` | SSE，`Last-Event-ID` 或 `?after=` 续传 |
| POST | `/v1/runs/:id/cancel` | 取消排队或正在执行的 run |
| GET | `/v1/sessions/:id/events` | 原生会话历史；`after` 默认 -1，`limit` 默认 200 |
| GET | `/health` | 进程健康检查 |

同一会话同时只能有一个 queued/running run；冲突返回 `409 SESSION_BUSY`。同一会话内复用 requestId 会返回原 run，input/context 不一致则 409。平台不做模型覆盖；Profile 配置默认模型，后续会话保留 DSH 的模型选择。

SSE 只发事件，不发 snapshot。每帧 `id` 是 run 内从 1 开始的 `seq`，`event` 是类型，`data` 是 `{seq,type,data}`。`session.event` 和 `assistant.stream` 保留 DSH 原生形状；相邻同内容块文本增量合并，重复的持久化 stream 数组移除。15 秒心跳，终态且历史发送完后关闭连接。

## 凭据与业务数据库

```http
PUT /admin/agents/:id/credentials/DEEPSEEK_API_KEY
Content-Type: application/json

{"value":"实际密钥"}
```

```http
PUT /admin/agents/:id/databases/kb
Content-Type: application/json

{"config":{"type":"postgres","url":"postgres://user:pass@host/kb","poolSize":5},"readonly":true}
```

Profile 声明示例：

```json
{
  "dependencies": { "@dsh-cloud/profile-base": "0.2.3-alpha.3-1" },
  "dsh": { "profile": { "bundles": ["@dsh-cloud/profile-base"] } },
  "dshCloud": { "databases": { "kb": { "readonly": true } } }
}
```

业务插件用 `inject: ['databases']` 和 `ctx.databases.get('kb')`，得到 `query` / `transaction` 接口。SQL 使用驱动原生占位符（PostgreSQL 为 `$1`，SQLite/MySQL 为 `?`），数据库连接和释放由宿主负责。声明或绑定任一侧只读即只读；只读句柄拒绝 `transaction()`，查询通过只读事务/连接执行。入职问答 Profile 已迁到 `kb` 槽位。

凭据和数据库连接配置加密保存。删除使用对应路径的 DELETE；激活版本或仍有 queued/running 任务的旧版本所需槽位不能删除，返回 409。吊销 API key 使用 `DELETE /admin/agents/:id/api-keys`，正文 `{"keyId":"签发时返回的id"}`。`GET /admin/agents/:id/versions/:vid` 可查看构建报告，失败版本的安装目录会清理。

新人培训业务的表结构、草稿解析、导库命令和冒烟脚本全部在 [onboarding-qa](profiles/onboarding-qa/README.md) 内，维护工具有独立依赖和配置，不属于平台 workspace。

## 本地启动

本地与 Worker 均使用基础包导出的 `bootProfile(dir, {prepare, patches, installAnchor})`。本地持久化和凭据插件通过外部调试宿主的 patches 加载，不放进上传的 Profile。仓库的 `apps/agent-worker/plugins/local-databases.ts` 可作为本地数据库 provider，其配置为 `{slot: {config, readonly}}`。

```ts
import { bootProfile, wrapRunInput } from '@dsh-cloud/profile-base'

const ctx = await bootProfile(profileDir, { patches: localHostPatches })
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

工具通过 `getRunContext(exec)` 读取任意 JSON context。context 只在当前 Agent 对象的内存中生效，不进入模型、DSH 会话或事件流；平台 `runs.context` 保存提交输入用于 Worker 取任务。

## 模块

- `packages/profile-base`：可发布 bundle、共同启动函数、run context 和数据库接口类型。
- `packages/platform`：Agent/版本/凭据/数据库绑定、加密、Profile 静态检查。
- `packages/database*`：平台与会话存储、业务数据库连接生命周期。
- `packages/queue`：BullMQ 队列及 Redis 取消频道。
- `apps/api`：HTTP、Profile 构建预检、事务 outbox、SSE。
- `apps/agent-worker`：宿主注入、DSH runtime、run 准入与事件批量提交。
- `apps/supervisor`：按版本启动、退避重启与排空退出。

原 v1 数据库会自动迁移，历史归入 `legacy` Agent，未完成 run 结算失败；原始会话和模型列保留。向 `legacy` 上传并激活新 Profile、签发 API key 后可继续已有会话。迁移时应先停止旧进程。新库直接建立 v2 schema。
