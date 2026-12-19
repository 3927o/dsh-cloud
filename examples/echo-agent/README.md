# 本地运行 Echo Agent

按[部署说明](../../README.md)安装依赖、构建平台，启动 API 和一个 Worker。在仓库根目录执行以下命令，生成可上传的最小 Profile，并启动本地模型服务。

```sh
npm run profiles:prepare
tar -czf echo-agent.tgz -C examples/echo-agent package.json pnpm-lock.yaml pnpm-workspace.yaml vendor cordis.patch.yml
node examples/echo-server.ts
```

1. 在控制台新建 Agent，上传 `echo-agent.tgz`。预检无需数据库和模型凭据。
2. 由所有者在工作空间「数据库」中添加独立的 PostgreSQL 或 MySQL 连接，再在 Agent「运行配置 → 数据库」绑定为会话库，账号需要建表和读写权限。此示例无需业务库。
3. 由所有者在「模型库」添加 `echo` 连接，使用 OpenAI Chat Completions 和地址 `http://127.0.0.1:8099/v1`。本地服务不校验密钥，填写临时非空值即可。添加 `echo-1`，在 Agent「运行配置 → 模型」授权并设为默认模型。
4. 激活版本，在 Playground 发送 `hello`，应收到 `echo: hello`。模型和数据库连接都由平台维护，打包时无需写入 Profile。
