# dsh-cloud 控制台

## 启动

使用 Node.js 24 或更高版本。按[平台部署说明](../../README.md)准备 pnpm、平台库、Redis、主密钥和管理密钥。以下命令都在仓库根目录执行。

1. 首次安装执行 `npm ci`，再执行 `npm run build` 构建基础包和控制台。
2. 在两个终端分别运行 `npm run start:api` 和 `npm run start:supervisor`，后者负责启动执行对话的 Worker。
3. 打开 [API 托管的控制台](http://127.0.0.1:3000/console/)，地址默认指向当前站点。填入 `PLATFORM_ADMIN_KEY` 连接。管理密钥仅保存在页面内存中，重载后需重新填写。远程连接请使用可信的 HTTPS 服务。

## 前端开发

保持 API 运行，另开终端执行 `npm run dev:web`，默认打开 [Vite 开发地址](http://localhost:5173/console/)。登录时保留页面默认地址，Vite 将 `/admin` 和 `/v1` 转发到 `http://127.0.0.1:3000`。后端使用其他端口时，在启动 Vite 前设置环境变量，例如 PowerShell 下执行 `$env:DSH_API_URL='http://127.0.0.1:3100'`。

仅更新前端时执行 `npm run build:web`，它会检查 TypeScript 并生成 `apps/web/dist/`。API 直接托管该目录。独立部署时把目录内容挂到 `/console/`，登录时指定 API 地址，并在 API 的 `CORS_ORIGINS` 中允许前端来源。

- `src/main.tsx` 管理连接和 React Router 路由，`src/pages/` 按功能划分页面，`src/ui.tsx` 提供共用控件。
- `src/api.ts` 封装请求、TanStack Query 查询和 SSE 解析。`src/useConversation.ts` 管理会话、消息及事件流。同一 Agent 下切换页面保留对话，切换 Agent、重新连接或重载页面会清空本地对话视图。
- `tokens.css` 定义颜色、字体和间距，`styles.css` 管理共用控件，`src/console.css` 管理导航与工作区布局，各页样式位于 `src/pages/`。字体使用系统字体，图标和插图随前端构建发布。

## 从上传到对话

1. 在 Agents 新建 Agent。名称可以修改，系统生成的 ID 可在编辑窗口查看和复制。列表支持按名称、说明、ID 和当前版本搜索。未激活筛选也包含未上传版本的 Agent。
2. 上传根目录含 `package.json` 和 `pnpm-lock.yaml` 的 Profile 压缩包，最大 64 MiB。等待安装和启动预检结束。构建失败可查看该版本的报告和日志。
3. 按需添加模型凭据、绑定声明的数据库槽位。缺少必需槽位时不能激活。激活历史就绪版本即可回滚。
4. 在 Playground 发送消息。页面自动选取最新可读取且未吊销的 Agent Key，通过 `/v1` 创建会话并订阅 SSE。没有可用密钥时可点击生成调试密钥，它是普通 Agent Key，可在配置中吊销。
5. 每条消息默认生成新的 requestId。手动重用相同 ID 时，同会话内的输入和 context 必须与原请求一致。点击事件可固定查看该条的 Payload，点击「跟随最新」恢复自动跟随。断线时在事件流中点击「继续接收」，停止运行后以服务端终态为准。

Playground 对话区支持直接输入 Markdown。按 Shift + Enter 换行，Enter 发送。用户消息和 Agent 的流式回复都支持标题、引用、代码块、表格、任务列表、删除线和脚注。宽表格和长代码可在块内横向滚动。图片只显示替代文本，原始 HTML 按文本显示。

Markdown 只影响消息展示。下方事件流保留原始 JSON。工作区内容宽度达到 680 像素时，事件列表在左侧，当前事件的 Payload 在右侧，两边可独立滚动。宽度不足时，Payload 显示在列表下方。

窄屏下 Agents 自动显示为卡片。屏幕宽度不超过 1024 像素时，版本管理通过下拉菜单选择历史版本。

## 配置与状态

- API Key 可反复查看和复制，最近使用时间按分钟更新。v3 以前签发的 Key 仍能鉴权，无法恢复原文。模型凭据只显示脱敏预览。
- Agent 业务库支持 PostgreSQL 和 MySQL。连接测试由 API 进程执行 `SELECT 1`，不验证业务表权限。编辑时地址留空可只改只读设置和连接池大小。已运行的 Worker 需要重启才能加载新绑定。
- 已激活表示新任务将使用该版本。排空表示旧版本仍有排队或执行中的任务。控制台不统计 Worker 实时存活数。点击顶部刷新可重新读取当前状态。
