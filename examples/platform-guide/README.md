# dsh-cloud 平台介绍 Agent

这个示例帮助开发者了解 dsh-cloud、部署第一个 Agent，并从 Playground 走到业务 API 调用。平台知识和回答方式写在 [`cordis.patch.yml`](cordis.patch.yml) 的 `personaPrefix` 中。它没有管理工具，无法读取或修改你的工作空间。

## 打包和运行

按[部署手册](../../README.md#二用户使用手册)安装依赖并启动平台。在仓库根目录执行以下命令。

```sh
npm run profiles:prepare
tar -czf artifacts/platform-guide.tgz -C examples/platform-guide package.json pnpm-lock.yaml pnpm-workspace.yaml vendor cordis.patch.yml
```

1. 在[控制台](http://127.0.0.1:3000/console/)新建或选择一个 Agent，进入「版本管理」，上传 `artifacts/platform-guide.tgz`。
2. 在「运行配置 → 数据库 → 会话存储」绑定可建表、可读写的 PostgreSQL 或 MySQL 数据库。已有会话库可以沿用，示例无需业务库。
3. 在「运行配置 → 模型」授权一个能理解系统提示词的对话模型，并将它设为默认。缺少模型或数据库时，请空间所有者先在「模型库」或「数据库」添加连接。
4. 预检通过后，在「版本管理」激活新版本。进入 Playground，新建会话并提问。

## 试着问

- 我有一个在本地跑通的客服 Agent，dsh-cloud 能帮我做什么？
- 我的 Profile 预检通过了，为什么还不能激活？
- Playground 已经能聊天了，怎样把流式回复接到网站上？

如果一直收到 `echo: ...`，请检查 Playground 选中的模型。`echo-1` 是联调用的本地回显服务，会忽略系统提示词。可以直接切换对话模型，或在更改默认模型后新建会话。
