# `dsh-cloud` 设计方案评审（基于 DSH 源码）

> 审阅对象：`设计方案.md`
> 对照源码：`deepseek-ai/deepseek-harness` 主干 `841f76d`（`0.2.3-alpha.3`，2026-11-28），克隆在 `../deepseek-harness`
> 参照实现：`../ghost/apps/agent-worker`（锁定在 `0.2.0-rc.2`）
> 下文路径如无特别说明，均相对 `deepseek-harness/`

---

## 0. 结论摘要

1. **总体架构可以保留**：Control Plane、Worker Supervisor 加按版本隔离的 Runner 子进程池，用 `boot()` 嵌入，在 `agents.create/resume` 的 `setup` 里组装会话作用域。这几处对照源码都成立。DSH 官方的 SDK JSON-RPC 没有 cancel、不能注入业务上下文、也不支持多会话，所以不适合当 Runner 的协议，嵌入 `boot()` 是正确选择。
2. **有 7 处与源码不符，照现在写的实现会出错**（见第 2 节）。最严重的三处：
   - `agentCtx.provide('runContext')` 在同一进程里并发第二个会话时会直接抛错，因为同名服务重复注册；
   - 文中说“Profile 自配持久化会被 Cordis 作用域自然覆盖”，实际不会覆盖，两个持久化插件会冲突；
   - “Profile 自带 DSH 版本”与 DSH 的模块解析机制冲突：核心版本实际由宿主决定。
3. **会话持久化的建议：由平台管理，但拆成两层**。
   - 存储、写租约、TTL、访问控制归 Supervisor，做成一个**与 DSH 版本无关、只存不解析**的事件存储；
   - Runner 内的 `SessionPersistence` 适配器（负责校验和格式迁移）**跟随 DSH 运行时版本**，由平台随运行时一起发布；
   - Profile **禁止**自带持久化插件，预检时直接拒绝。
   - 为此方案需要新增一个概念：**运行时版本线（Runtime Line）**。理由见第 4 节。

---

## 1. 方案中经源码核实可保留的部分

| 方案中的写法 | 源码中的实际情况 | 结论 |
|---|---|---|
| `boot()` 第 4 个参数 `prepare(hostCtx)` 在 Profile 树挂载之前执行 | `packages/boot/app-boot/src/index.ts:1270`：先挂 `Loader`，再执行 `prepare`，然后才 `mountRootInclude`。`prepare` 抛错时报 `host preparation failed` | ✅ 官方 CLI 也是这样用的（`apps/cli/src/profile-boot.ts:333`） |
| `PluginPackages` 和 `createRuntimeResolution` | 均为 app-boot 的导出，CLI 用法与方案一致 | ✅ |
| `agents.create/resume({ setup })` | `packages/core/agent/src/index.ts:131/154`。`setup` 在会话进入 SessionStore 之后、Agent 发布之前执行，失败时会回滚 | ✅ 但官方约定 setup 只做组装、不驱动 Agent |
| `followup` / `whenIdle` / `cancel` / `ctx.sessions.flush` | 在 `runtime-types.ts:213-271` 中存在 | ✅ |
| `agent/assistant-stream` `{agent, frame}` 和 `session/event (session, event)` | `runtime-types.ts:400`、`core/session/src/index.ts:85` | ✅ |
| `defineTool` 的 `output.presentationMeta`、`exec.concludeTurn()`、`exec.agent` | `core/tools/src/schema.ts:557`、`contracts.ts:24/190/275` | ✅ |
| `handle.dispose()` 刷盘、释放写租约、销毁会话 | `AgentHandle` 的契约：停止 loop、注销、移除会话、回收作用域。持久化在 `session/disposed` 时最终排空并关闭句柄 | ✅ |
| 崩溃后恢复 | resume 会自动补上 `interruptedTurnClosers`：没开始的工具调用标为 `TOOL_NOT_STARTED`，开始了但没结果的标为 `TOOL_OUTCOME_UNKNOWN`，并提示模型“有副作用的操作不要盲目重试” | ✅ 这正好支撑“Run 至多执行一次、崩溃即失败”的语义 |

---

## 2. 与源码不符、需要修正的点

### B1. `agentCtx.provide('runContext', …)` 在并发时会抛错【阻断】

- 依据：Cordis 的 `provide` 在同一个隔离域内遇到同名服务会直接 `throw "service has been registered"`（`vendor/cordis/src/reflect.ts:313-330`）。而 agent 作用域只是 `fiber.ctx.extend({[kScope]: key})`，**不建立新的隔离域**（`packages/core/scope/src/index.ts:137-140`）。`dsh-scope` 的 README 也写明：作用域只隔离建立在 `ScopedLayers` 上的注册表（工具、prompt 片段、监听器），**不隔离服务**。
- 后果：同一个 Runner 进程里第二个并发会话执行 `setup` 时抛错，`create/resume` 失败；即使只有一个会话，`runContext` 也注册在全局域，任何插件用 `ctx.get('runContext')` 都能读到。
- 修正：由宿主在 `prepare` 阶段提供一个全局服务，按 Agent 查找，例如：

  ```ts
  // prepare(hostCtx) 中
  hostCtx.provide('cloudRun', {
    contextOf: (agent: Agent) => runContexts.get(agent),   // WeakMap<Agent, RunContext>
  })
  // setup(agentCtx, agent) 中：runContexts.set(agent, run.context ?? {})
  // 工具中：exec.agent && exec.ctx.get('cloudRun')?.contextOf(exec.agent)
  ```

  再把访问方法封装成一个只含类型和读取函数的小包 `@dsh-cloud/runtime-api`，供业务插件依赖。

### B2. “Profile 自配持久化会被 Cordis 作用域自然覆盖”不成立【阻断】

- 依据：同 B1。宿主在根域 `provide('sessionPersistence')` 后，Profile 里的持久化插件再 provide 同名服务会抛错。按 app-boot 的失败处理表（`app-boot/README.md`，“Synchronous apply() throws”一行），**可选条目失败只打一条警告，启动继续**。
- 后果：Profile 自带的持久化插件被静默禁用，或者反过来平台的失效。用户以为自己的配置生效了，实际没有。
- 修正：把规则写死：**`sessionPersistence` 由平台独占**。预检时只要组合后的配置中出现会提供该服务的插件（如 `dsh-session-persistence-jsonl/-sqlite`，或 `startup.composition` 里该服务有其他提供方），就判定构建失败，并给出明确提示。理由见第 4 节。

### B3. 模型覆盖的优先级与 DSH 实际行为不符

- 依据：`packages/core/agent-loop/README.md:57`：“Programmatic resume preserves the Session choice unless its setup explicitly records another route; initial `agentOptions` alone do not override saved history.” `Model.current()` 的优先级是：已记录的选择 > 上一次请求 > `agentOptions`（`runtime-types.ts:53-60`）。
- 后果：
  1. `agentOptions` 只是“会话没有任何选择记录时”的兜底，对已有会话传 `request.model` **不会生效**；
  2. 用 `agent.model.select()` 能生效，但它写入一条持久的 `model/selection` 事件，**之后的轮次会一直沿用**，并不是“单次请求覆盖”；
  3. 控制台修改 `agent.defaultModel` 后，已有会话不受影响。
- 修正：在方案中明确语义，二选一：
  - **(a) 粘性语义**（推荐，与 DSH 一致）：`request.model` 在 setup 中调用 `agent.model.select()`，从这一轮起一直生效；`defaultModel` 只作用于新会话。
  - **(b) 单次语义**：每轮都在 setup 中显式选择（有覆盖就用覆盖值，否则用 `defaultModel`）。代价是每次切换都会写 `model/selection`，并可能打断 KV cache 前缀。
  - 另外注意：只有在路由不变、且覆盖值没指定 effort 时，才沿用已保存的 effort（`v0.2.1-alpha.4/session-model-selection` 第 4 条）。

### B4. 最简 Profile 示例在当前 DSH 上起不来

- 依据：`v0.2.3-alpha.2/tool-registry-roots`：`ctx.tools` 必须有一个根注册表，否则抛 `TOOL_REGISTRY_UNAVAILABLE`；`tool-registry-native` 也在全局必需条目列表里。官方最简树 `packages/bundle/sdk-minimal/cordis.patch.yml` 中包含 `tool-registry-native`、`session-checkpoint-policy`、`timer` 等。
- 后果：方案 2.1 的 YAML 照搬自 ghost（0.2.0-rc.2），在 0.2.3 上不能用。
- 修正：示例以 `sdk-minimal` 为准，去掉 SDK、终端、文件系统相关条目后重新整理；至少补上 `tool-registry-native` 和 `session-checkpoint-policy`。同时在文档里注明：**这个示例绑定某一条运行时版本线**。

### B5. “Profile 自带 DSH 版本”与 runtime resolution 冲突【架构级】

- 依据：
  - `createRuntimeResolution` 采用**安装方优先**：从 `installAnchor`（即 Runner 自己的 `package.json`）出发，沿依赖做广度遍历，得到的包名被保留，Profile 和 bundle 不能覆盖（`app-boot/src/profile.ts:415-460, 631-642`）；
  - 插件兼容性检查拿插件声明的 `engines.dsh` / `peerDependencies` 与 `getDshRuntimeVersion()` 比较，而后者读取的是**宿主 app-boot 自己的版本**；
  - 解析器对 Profile 目录内的模块优先使用本地 `node_modules` 中的副本（`resolver.ts` 中的 `routeProfile`），所以 Profile 通过 pnpm 装的 `@deepseek-ai/dsh-*` 会与宿主的副本**同时存在**。Cordis 用 `Symbol.for` 能容忍多份副本，但 DSH 自身不行：`SESSION_FORMAT_VERSION`、`KNOWN_SESSION_EVENT_TYPES`、错误类的 `instanceof`（如 `agent-loop/src/index.ts:427`）都按副本各自为政。
- 后果：宿主注入的 `HostIpcSessionPersistence` 基于宿主的 DSH 副本编译，Profile 的 agent-loop 基于 Profile 的副本。两边版本不一致时，会出现格式版本或已知事件集不一致、错误类型识别失败，并且不会有明显报错。
- 修正：这正是 DSH CLI 本身的模型：**核心由安装方提供，Profile 只增加插件**。平台应引入“运行时版本线”：
  - 每条版本线是一个独立安装的 Runner 运行时（app-boot、核心 DSH 包、平台适配器，版本全部精确锁定）；
  - Profile 声明 `engines.dsh`；业务插件把 DSH 包写成 `peerDependencies`；
  - 预检规则：lockfile 中出现的 `@deepseek-ai/dsh-*` 和 `@deepseek-ai/cordis`，版本必须与该版本线完全一致，不一致直接失败；
  - `agent_versions` 增加 `runtime_line` 字段；子进程池的 key 改为 `(runtimeLine, agentVersionId, envRevision)`。

### B6. “严格预检”目前只能拦住必需条目

- 依据：`boot()` 只对全局必需列表中的条目抛 `StartupError`（`agent-loop`、`tool-registry-native` 等，见 `app-boot/README.md:45`）。可选条目在 import 失败、配置校验失败、`apply` 抛错、缺少依赖服务时**都只是警告，启动继续**。`skippedBundles` 只针对 bundle；方案的 Profile 写的是 `bundles: []`，这个字段没有任何作用。
- 修正：预检不能只看 `boot()` 是否抛错，还要：
  1. 用 `ctx.loader` 遍历所有已启用条目，凡是不处于 active 状态的（包括还在等待服务的）都判为失败；
  2. 收集启动期间的 warn/error 日志作为诊断信息（boot 内部用的是同一套 logger exporter 机制）；
  3. 另外注意：`loadProfileDirectory` 会从 `package.json` 中删除已退役的 bundle 并**回写文件**（`dropRetiredBundles`），与“绝不改写原文件”的原则冲突。预检应在只读副本上运行，或者遇到退役 bundle 直接失败。

### B7. “任何插件自定义 SessionEvent 原样透传”在持久化这一层就不成立

- 依据：存储层读取时，遇到 `KNOWN_SESSION_EVENT_TYPES` 之外的事件类型，除非信封上带 `ignorable: true`，否则拒绝解释整条日志（`session-persistence/src/storage-contract.ts:69-80`）。ghost 的数据库实现在 **append 时**也做了同样的校验。唯一正式写入 `ignorable` 标记的 API `appendPluginRecord()`，只允许 DSH 仓库内的 experimental 包调用。
- 后果：业务插件写入的自定义事件要么在写入时被拒，要么之后 resume 失败，导致会话无法继续。
- 修正：在方案中写成约定：**业务结构化状态放在 `tool/result.data.meta`（`presentationMeta`）或工具参数里**，不使用自定义 SessionEvent。确实需要时，必须带 `ignorable: true`，且读取方要能接受该事件不存在。

### B8. 嵌入 `boot()` 属于“底层嵌入方”用法，没有稳定性承诺

- 依据：`docs/architecture.md`（Application launch 一节）规定受支持的启动方式只有 `dsh --profile`，`boot` 的 direct-config 辅助函数“remain only for lower-level embedders and tests”。从 0.2.0-rc.2 到 0.2.3-alpha.3 共 19 个版本，`docs/upgrade-guide/` 下有近 200 条破坏性变更说明，其中与平台直接相关的有：`session-store-writes`、`session-model-selection`、`jsonl-persistence-plugin`、`tool-registry-roots`、`sqlite-event-rows`。
- 修正：精确锁定版本，不使用 `^`；每条运行时版本线配一套端到端冒烟测试（create、resume、cancel、子 Agent、崩溃恢复）；升级时新建版本线，不在原地升级。

### 次要问题

- `assistant/attempt`（失败或重试的那次尝试）同样带有 `stream` 数组，应与 `assistant/message.stream` 一起省略。
- 环境变量：可选择不直接改写子进程的 `process.env`，而是在 `prepare` 中提供 `launchEnvironment` 快照（`DSH_LAUNCH_ENVIRONMENT_KEY`）。`llm-pi-ai` 等插件会优先读它，没有时才回退到 `process.env`（`util/launch-environment/src/index.ts:114`）。子进程用干净的 env 启动仍然是必要的。
- 子 Agent：`dsh-subagent` 会用 DSH 自己生成的 sessionId 调用 `ctx.agents.create`（`subagent/subagent/src/child-agent.ts:139`，头部带 `parentSession`），这些子会话同样走持久化。平台的会话鉴权必须允许“本次 Run 中新建的子会话”，不能只允许平台签发的 id。

---

## 3. DSH 会话持久化的实际契约

决定“持久化归谁”之前，先明确 DSH 对持久化提供方的要求（`packages/session/session-persistence/README.md`）：

- **接口**：`create / open(id, 'read'|'write') / stat / list / flush`，以及 `SessionHandle` 上的 `read / append / flush / close`。
- **写入路径由提供方负责**：提供方自己监听 `session/event`、`session/flush`、`session/disposed`，把事件路由到对应的写句柄。只有拿到写句柄的会话才会被持久化。
- **单写者保证只在同一个 backend 实例内有效**，跨进程互斥由提供方自己实现（JSONL 用内核锁，ghost 用 `session_writers` 租约表）。
- **按版本严格校验**：`assertVersion` 遇到不认识的格式版本直接拒绝；遇到未知事件类型、且没有 `ignorable` 标记时也拒绝。旧格式由 `dsh-session-format-catalog` 做相邻版本迁移，**只能升级，不能降级**。
- **崩溃恢复**：存储层只保证返回物理上完整的日志，语义修复（补齐被中断的 turn）由 resume 负责。
- **没有删除或保留期 API**；`list()` 不分页。

由此可以看出：持久化包含两部分。一部分是**与 DSH 版本强绑定的逻辑**（校验、格式迁移、句柄语义）；另一部分是**与平台强绑定的逻辑**（存在哪里、跨机互斥、TTL、谁可以读）。分歧就来自把这两部分混在一起考虑。

---

## 4. 会话持久化：由 Profile 负责还是由平台负责

### 4.1 三个选项

| | A. Profile 自带持久化插件 | B. 平台提供（Runner 内适配器 + Supervisor 存储） | C. 平台发布插件，Profile 显式挂载 |
|---|---|---|---|
| 形态 | 用户在 `cordis.patch.yml` 中挂 jsonl/sqlite/自写数据库插件 | `prepare` 中注入 `HostIpcSessionPersistence`，经 IPC 调 Supervisor | 用户依赖 `@dsh-cloud/session-persistence` 并写一行配置；预检检查这一行必须存在 |
| 跨机恢复 | ❌ JSONL/SQLite 写本机磁盘，换一台 Worker 就丢；要跨机只能连数据库 | ✅ | ✅ |
| 跨机单写者 | 由用户自己实现 | ✅ 平台统一实现租约 | ✅ |
| 数据库凭据 | ❌ 要跨机就得把数据库凭据交给第三方插件进程 | ✅ 凭据只在 Supervisor | ✅ |
| 平台功能（`GET /sessions/:id`、TTL 清理、Runner 崩溃时释放租约、数据量统计） | ❌ 平台不知道数据存在哪，做不了 | ✅ | ✅ |
| 与 DSH 版本的耦合 | 由用户自己负责 | 平台按运行时版本线发布适配器 | 用户需要选对插件版本 |
| 用户负担 | 高 | **零** | 低，但必须记得加这一行 |
| 与“零配置魔改”原则 | 符合 | 符合（`prepare` 注入不修改任何文件） | 符合 |
| 失败方式 | 用户忘了挂持久化插件：会话只存在内存，下一轮 resume 报 not found | 统一，可预检 | 漏挂时预检报错 |

### 4.2 结论：选 B，但把持久化拆成两层

**为什么不选 A**：在这个平台上，会话是**平台的概念**，而不是 Agent 的。sessionId 由平台签发，同会话的排队与防重由平台执行，跨机恢复、TTL、`/sessions/:id` 只读接口、Runner 崩溃后的租约回收，全都依赖平台知道会话存在哪里、由谁持有。把存储交给 Profile，等于把平台的核心能力交给每个 Agent 作者各自实现，而且只有把数据库凭据放进跑第三方代码的进程才能做到跨机。这与“子进程不连数据库、不暴露凭据”的原则直接冲突。

**为什么不选 C**：C 解决不了版本耦合，只是把选对版本的责任交给了用户；“必须挂这一行”与平台独占的效果相同，却多了一个可能出错的环节。如果暂时不想做运行时版本线，C 可以作为过渡方案：平台按 DSH 版本发布适配器包，由预检检查版本匹配。

**你之前犹豫的真正原因**，应该是：平台注入的适配器要与 Profile 的 DSH 版本一致，而方案又允许 Profile 自带 DSH 版本，两者矛盾。解决办法不是把持久化交给 Profile，而是**把 DSH 核心版本也收回平台**（B5 的运行时版本线）。这也是 DSH 自己 CLI 的模型：核心由安装方提供，Profile 只负责增加插件。这样一来，平台注入持久化就没有版本问题了。

### 4.3 两层拆分的具体设计

```text
┌──────── Runner 子进程（运行时版本线 L，DSH 包与 Profile 同一份副本）──────┐
│  CloudSessionPersistence extends SessionPersistence   ← 由平台随版本线 L 发布 │
│   - 实现 create/open/stat/handle 的语义                                      │
│   - assertVersion / validateStoredEvents / materialize*（L 版本的规则）      │
│   - 旧格式用 dsh-session-format-catalog 迁移（只升级）                       │
│   - 写缓冲：session/event 批量写，session/flush 作为刷盘屏障                 │
│   - IPC 失败或失去租约 → agent.cancel()（沿用 ghost 的 reportFailure 做法）  │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │ IPC（只传不透明 JSON，与 DSH 版本无关）
┌───────────────▼──────── Worker Supervisor ───────────────────────────────────┐
│  SessionBlobStore（不 import 任何 DSH 包）                                     │
│   - create(id, headerJson, inheritedCount, parentSessionId?)                 │
│   - stat(id) → { headerJson, eventCount, revision }                          │
│   - read(id, fromSeq) → eventJson[]                     ← 支持增量读取       │
│   - append(id, leaseToken, firstSeq, eventJson[])       ← 只做连续性检查     │
│   - lease.claim / renew / release(id, runId)                                 │
│   - 访问控制：只允许本 Run 的 sessionId，以及本 Run 中新建的子会话           │
│   - Runner 进程退出 → 立即释放它持有的所有租约                               │
└──────────────────────────────────────────────────────────────────────────────┘
```

要点：

1. **Supervisor 侧不解析事件**：表结构、租约、TTL 与 DSH 版本完全无关。同一个 Supervisor 可以同时服务多条运行时版本线，DSH 升级时数据库表不需要改。
2. **校验和迁移只在 Runner 内做**，使用与 Profile 同一份 DSH 副本，从根上避免 B5 中的版本错配。
3. **租约与 Run 绑定，而不是与进程绑定**。ghost 的 `claimWriter` 用 `hostname + pid` 判断写者是否存活；放到 Supervisor 代理后，pid 永远是 Supervisor 自己的，Runner 崩溃时租约不会失效。应改为：租约令牌由 runId 派生，Runner 退出时 Supervisor 主动释放，并保留过期时间作为兜底。
4. **会话记录所属版本线**：`agent_sessions` 增加 `runtime_line` 和 `format_version` 两个字段。resume 时，目标版本线的格式低于会话已写入的格式就拒绝，因为格式不能降级。这与“会话固定到创建时的 Agent 版本”的建议合并考虑。
5. **`list()`** 返回空结果或抛出“不支持”。平台不需要在 Runner 内枚举会话，也不应该允许。
6. **性能**：ghost 的 `read()` 每次加载完整日志；放到 IPC 上应改为按 `fromSeq` 增量读取，并在 Runner 内缓存已读前缀。

### 4.4 需要先做的验证（spike）

在定稿前，建议用 0.2.3-alpha.3 做一个最小原型，验证以下几点：

1. 用 `prepare` 注入的适配器，与 Profile 中 pnpm 安装的 DSH 包，在版本完全一致时是否共用同一份模块实例（检查 `instanceof` 与 `KNOWN_SESSION_EVENT_TYPES`）；如果不共用，就改为 Profile 不安装核心包、由安装方提供；
2. 两个会话在同一进程中并发 create/resume，配合 B1 的修正方案，确认上下文不会串；
3. 用 `kill -9` 杀掉 Runner 后，另一台 Worker resume，检查补齐的 closers 和 `TOOL_OUTCOME_UNKNOWN` 文本；
4. 预检：故意加入一个 import 失败的可选插件，确认能识别出来（B6）。

---

## 5. 其他建议（此前评估的结论，用源码事实修正后）

- **Run 至多执行一次**：DSH 的崩溃修复语义（`TOOL_OUTCOME_UNKNOWN` 提示模型不要盲目重试有副作用的操作）正好与“崩溃即失败，不自动重试”配合。BullMQ 的 stalled 重投递要关闭，或者在执行前用 runId 做 CAS 检查。
- **前端不能直接持有 Agent Key**：业务后端签发短期 token，作用域限定到单个 sessionId 或 runId，否则 `context` 可以被伪造。
- **子进程池的 key** 改为 `(runtimeLine, agentVersionId, envRevision)`；Env 更新后，旧子进程排空当前任务再退出。
- **跨节点信号**（`/invoke` 等待结果、SSE 推送、cancel）需要明确选型：Redis pub/sub 或 PG `LISTEN/NOTIFY`。
- **`pnpm install` 的安全性**：默认加 `--ignore-scripts`，强制 `--frozen-lockfile`，并在构建时把安装产物整体归档，保证每个节点装出的依赖一致。

## 6. 建议对方案文档做的修改

1. 新增“运行时版本线”一节，并同步改写 §1.2、§2、§3.2、§8.1 中“Profile 自带 DSH 版本”的表述；
2. §4.1：持久化改为两层拆分，删掉“会被 Cordis 作用域自然覆盖”，改为“平台独占，预检拒绝 Profile 自带的持久化”；
3. §4.2：`runContext` 改为 B1 的宿主服务方案；
4. §6.2：重写模型选择优先级，并写明粘性语义；
5. §2.1：最简示例改为以 `sdk-minimal` 为准；
6. §2.2.3：预检规则改为 B6 的写法；
7. §4.4 / §5.2：新增约定“业务状态放在 `tool/result.data.meta`，不使用自定义 SessionEvent”；
8. §7.1：`agent_sessions` 增加 `runtime_line`、`format_version`、`parent_session_id`；`session_writers` 的租约改为与 runId 绑定。
