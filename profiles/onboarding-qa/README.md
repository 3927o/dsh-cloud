# 新人培训问答 Profile

本目录包含运行时插件和知识库维护工具，可独立作为业务仓库使用。运行时只读宿主绑定的 `kb` 数据库槽位，模型凭据通过宿主 credentials 服务解析。

- `plugins/kb-tools.ts`：实时目录、检索、章节阅读与原文引用。
- `kb/`：运行时和维护工具共用的数据类型、Markdown 草稿解析。
- `maintenance/`：独立 npm 包，负责建表、导入、列出和归档；数据库驱动只在这里安装。
- `scripts/smoke.ts`：与 dsh-cloud 的集成冒烟，仍需在平台仓库内运行。

## 安装与维护

从本目录执行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
npm --prefix maintenance ci
npm run check
```

基础 bundle 尚未发布，`vendor/dsh-cloud-profile-base.tgz` 由平台的 `npm run profiles:prepare` 生成。独立复制本目录时需连同 vendor 一并复制。

将 `maintenance/.env.example` 复制为 `maintenance/.env`。维护 CLI 只读 `KB_DATABASE_*`，不会回退到平台库。SQLite 默认文件为本目录下 `data/kb.sqlite`，相对路径也以本目录为基准；PostgreSQL/MySQL 配置 `KB_DATABASE_TYPE` 和 `KB_DATABASE_URL`。然后把同一个库通过管理 API 绑定到 Agent 的 `kb` 槽位。

```sh
npm run kb:validate -- /absolute/path/document.draft.md
npm run kb:import -- /absolute/path/document.draft.md
npm run kb:list -- --all
npm run kb:archive -- document-id
```

首次打开知识库会创建表，已有库沿用原有 schema 标记和数据。导入会以文档 ID 更新文档并在事务内替换章节，插件下一次调用就能读到变更。

草稿使用 YAML frontmatter 声明 `id`、`title`、`source_type`，正文每个 `##` 或 `###` 章节必须包含 `<!-- source-location: 原文位置 -->`。可额外声明 `source_url`、`owner`、`source_updated_at`，以及章节的 `section-id`、`source-url`、`original-quote` 注释。

## 上传与验证

只打包运行时所需文件，不打包维护工具、数据库、环境文件或 node_modules：

```sh
tar -czf onboarding-qa.tgz package.json pnpm-lock.yaml pnpm-workspace.yaml cordis.patch.yml plugins kb vendor
```

在平台仓库内，沿用现有 smoke 检查模型适配器、三个知识库工具、引用、热更新和归档：

```sh
npm --prefix profiles/onboarding-qa run smoke
```

默认使用临时 SQLite。设置 `ONBOARDING_SMOKE_DATABASE_URL` 后，同一套场景改用 PostgreSQL；该地址必须指向专用临时库，脚本会导入和归档合成数据。模型使用假密钥，仅验证适配器注册，不调用真实模型生成接口。
