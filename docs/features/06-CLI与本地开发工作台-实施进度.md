# CLI 与本地开发工作台实施进度

依据[专题 06 设计方案](./06-CLI与本地开发工作台-设计方案.md)第六节推进。当前可用命令为 [`dsc init <目录>` 和 `dsc dev`](../../README.md#b-开发一个-agent-profile无需平台源码)。

## 1. 范围与状态

| 步骤 | 范围 | 状态 |
|---|---|---|
| 1 | CLI 独立分发、`init`、Profile 模板和项目本地目录 | 待评审 |
| 2 | 共享 Runtime、本地宿主与开发配置 | 待评审 |
| 3 | Web 工作台与代码重载 | 待评审 |
| 4 | 重跑上一轮 | 未实施 |
| 5 | `deploy` 与完整流程 | 未实施 |

## 2. 已生效的决定

2026-12-23，步骤 1。

- 方案要求 CLI 可脱离平台源码安装。使用 `npm run cli:pack` 生成独立的 npm 压缩包。构建时把平台静态检查和底座清单打进 CLI，与示例共用底座打包流程。模板中 Cordis、DSH 工具包和底座的精确版本取自同一份清单，用户无需从 npm 安装未发布的平台包。
- 方案把静态检查列为验收条件。`init` 安装完成后直接调用平台的 `inspectProfile`，让开发者创建项目时就能发现依赖或 YAML 问题。安装时禁用依赖脚本和 pnpmfile，允许生成首份锁文件。安装失败保留项目并提示原地重试，避免清理用户文件。
- 按方案在 `.dsh-cloud/` 内先写入内容为 `*` 的 `.gitignore`，其他本地数据按需生成。新项目根目录的 `.gitignore` 只忽略 `node_modules/`，方便直接提交其余文件。已有 Profile 无需执行 `init`，本地目录的创建独立于模板写入与安装。

2026-12-23，步骤 2。

- 将通用启动、执行、宿主审计、模型和凭据通道提取至 `@dsh-cloud/runtime`。审计按 DSH 会话服务的实例标识核对各插件作用域。云端继续隔离会话库与业务库，本地子进程只挂载原生 JSONL，移除未使用的静态本地数据库插件。
- CLI 随包解开同一份底座作为本地宿主安装入口，确保插件和宿主共用 DSH 类型与 Run Context。CLI 主进程负责凭据读写，复用模型地址和密钥校验、数据库连接测试与 `SecretBox`。首次保存时将随机密钥交给系统凭据存储，项目文件只保存随机索引和密文，同机移动无需重新绑定。

2026-12-23，步骤 3。

- `dsc dev` 在当前 Profile 启动回环 HTTP 服务，按实际监听地址核对 Host 和 Origin，浏览器写入必须同源。首次使用缺依赖的项目时按锁文件冻结安装。工作台随 CLI 打包，复用控制台的模型表单、对话与追踪组件，无需运行平台服务。
- 主进程保存每轮元数据，通过 DSH 读取原生事件。工作台通过 SSE 获取增量和状态，重连后重新读取会话。子进程负责加载插件和独立执行工具，源码保存后合并重载，等正在执行的对话和工具都结束后再替换进程。加载失败时只保留工作台、历史和配置。

## 3. 验证记录

2026-12-23，步骤 1。使用 Node.js 24.18.0、pnpm 10.13.1、本机依赖缓存和仓库外临时目录。

| 验证 | 预期与结果 |
|---|---|
| 干净源码执行 `npm ci --offline --ignore-scripts`、`npm run cli:pack`、`npm run profiles:prepare` 和 `npm run check` | 工作区命令可用，CLI 打包、控制台构建与类型检查通过。CLI 和示例的底座压缩包逐字节相同，示例锁文件未变 |
| 临时前缀执行 `npm install --global --offline --prefix "$prefix" ./dsh-cloud-cli-0.0.0.tgz`，从仓库外运行 `dsc init my-agent`、`dsc init .` | 新目录、已有空目录、中文及空格路径均成功。非空目录（含仅有隐藏文件）、同名文件、错误参数均被拒绝，原文件未变。缺 pnpm、安装失败和无效锁文件均返回非零退出码 |
| `git check-ignore -v`、`git ls-files --others --exclude-standard`，按 Git 可见清单复制后执行 `pnpm install --offline --frozen-lockfile --ignore-scripts --ignore-pnpmfile` | Git 忽略全部本地数据和依赖目录，保留底座包与锁文件。干净副本冻结安装成功。对已有平台介绍 Profile 的临时副本重复准备本地目录，原配置、根忽略规则和本地记录均保留 |
| 按[手册](../../README.md#7-打包-profile)打包并解压，冻结安装。一次性 Node 命令调用 `auditProfile`、`runtimeDriver().preflight` 和 `ctx.tools.execute` | 归档不含本地数据与依赖目录。新旧 Profile 四项静态检查、隔离预检均通过，无警告或错误。示例工具 `count_characters` 对含两个汉字、空格、单个表情和换行的输入返回 5 |
| `node --test scripts/*.test.ts`、`npm run smoke`、`npm run smoke -- <新项目副本>` | 10 项既有测试全部通过，无跳过。使用临时 PostgreSQL 和本地回显模型，原示例和新项目均通过两轮对话、Runtime 重启续聊、会话隔离和 SSE 续传等检查 |

步骤 2（2026-12-23）。`npm run check`、`node --test scripts/*.test.ts`（10 项无跳过）、`npm run smoke` 和 `npm run cli:pack` 通过。一次性 Node 联调用临时 PostgreSQL、本地模型桩和隔离的钥匙串替身，验证仓库外安装的 Runtime、两个项目同名资源隔离、地址换密钥校验、数据库探测、换库后已获取连接仍读原库、新操作读新库、凭据替换即时生效。切换默认模型后已有会话保持原选择，显式改选后同机移动项目，第四轮续聊可读全部历史。

步骤 3（2026-12-23）。`npm run check`、`npm run cli:pack`、`node --test scripts/*.test.ts`（10 项无跳过）和 `npm run smoke` 通过。将安装包安装到临时前缀，运行 `dsc dev`，用本地流式模型桩、隔离的系统凭据存储替身及 Chromium 实测。跨源写入和缺 Origin 的提交均被拒绝，工具独立试跑不创建会话。模型添加、默认选择、凭据脱敏、携带 context 的流式对话、历史提示词、运行中连续保存和结束后加载新插件、加载失败暂停及修复、草稿保留、停止与刷新续看均符合预期。写入历史和开发配置后 Runtime 实例未变，窄屏无横向溢出。

## 4. 评审记录
