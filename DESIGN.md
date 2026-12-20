---
version: alpha
name: dsh-cloud 控制台
description: 面向 Agent 开发和运维的中文控制台。浅色工作区、蓝色操作、就地反馈，深色区域用于查看原始运行数据。
colors:
  primary: "#2354DF"
  primary-hover: "#1945C3"
  on-primary: "#FFFFFF"
  accent: "#1C4FCF"
  accent-soft: "#EAF1FF"
  accent-border: "#C2D5FF"
  nav-selected: "#E5EDFF"
  bg-canvas: "#FFFFFF"
  bg-shell: "#F7F9FC"
  bg-surface: "#FFFFFF"
  bg-subtle: "#F1F4F9"
  bg-hover: "#EBEFF6"
  border-subtle: "#E9EDF3"
  border-default: "#DDE3EC"
  border-strong: "#C8D0DE"
  text-primary: "#142039"
  text-secondary: "#42516A"
  text-muted: "#61708A"
  text-placeholder: "#68778F"
  success: "#08744F"
  success-soft: "#E5F8EF"
  success-dot: "#13A375"
  warning: "#935407"
  warning-soft: "#FFF6E4"
  warning-dot: "#DF901A"
  danger: "#B72339"
  danger-soft: "#FFF0F1"
  danger-border: "#F8CBCF"
  danger-hover: "#99152C"
  bg-terminal: "#111A2C"
  bg-terminal-header: "#1A263D"
  border-terminal: "#2A3953"
  text-on-dark: "#E1EAFA"
  text-terminal-muted: "#B4C1D8"

typography:
  body:
    fontFamily: &sans '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.55
  terminal:
    fontFamily: &mono 'ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace'
    fontSize: 12.5px
    fontWeight: 400
    lineHeight: 1.65
  page-title: { fontFamily: *sans, fontSize: 25px, fontWeight: 650, lineHeight: 1.35, letterSpacing: -0.02em }
  page-title-mobile: { fontFamily: *sans, fontSize: 22px, fontWeight: 650, lineHeight: 1.35, letterSpacing: -0.02em }
  page-subtitle: { fontFamily: *sans, fontSize: 13.5px, fontWeight: 400, lineHeight: 1.6 }
  modal-title: { fontFamily: *sans, fontSize: 17px, fontWeight: 700, lineHeight: 1.55 }
  panel-title: { fontFamily: *sans, fontSize: 15px, fontWeight: 600, lineHeight: 1.55 }
  button-primary: { fontFamily: *sans, fontSize: 13.5px, fontWeight: 600, lineHeight: 1.55 }
  button: { fontFamily: *sans, fontSize: 13.5px, fontWeight: 500, lineHeight: 1.55 }
  label: { fontFamily: *sans, fontSize: 13px, fontWeight: 500, lineHeight: 1.55 }
  caption: { fontFamily: *sans, fontSize: 12.5px, fontWeight: 400, lineHeight: 1.55 }
  pill: { fontFamily: *sans, fontSize: 12px, fontWeight: 500, lineHeight: 1.5 }
  input: { fontFamily: *sans, fontSize: 14px, fontWeight: 400, lineHeight: 1.5 }
  assistant: { fontFamily: *sans, fontSize: 14px, fontWeight: 400, lineHeight: 1.75 }
  version-id: { fontFamily: *mono, fontSize: 20px, fontWeight: 600, lineHeight: 1.3 }

rounded:
  xs: 5px
  sm: 8px
  md: 12px
  modal: 16px
  status: 20px
spacing:
  action-gap: 4px
  row-gap: 8px
  toolbar-gap: 12px
  card-gap: 16px
  form-gap: 18px
  panel-gap: 20px
  page-top-mobile: 24px
  header-gap: 28px
  page-top: 36px
  page-bottom: 42px
motion:
  state-change: { duration: 140ms, timingFunction: ease }
  press: { duration: 140ms, timingFunction: "cubic-bezier(.23, 1, .32, 1)" }
  backdrop-enter: { duration: 150ms, timingFunction: ease-out }
  menu-enter: { duration: 160ms, timingFunction: "cubic-bezier(.23, 1, .32, 1)" }
  surface-enter: { duration: 200ms, timingFunction: "cubic-bezier(.23, 1, .32, 1)" }
  spinner: { duration: 1000ms, timingFunction: linear }

components:
  workspace: { backgroundColor: "{colors.bg-canvas}", textColor: "{colors.text-primary}", typography: "{typography.body}" }
  sidebar: { width: 220px, backgroundColor: "{colors.bg-shell}", textColor: "{colors.text-secondary}" }
  topbar: { height: 64px, backgroundColor: "{colors.bg-surface}" }
  nav-item: { height: 42px, rounded: "{rounded.sm}", textColor: "{colors.text-secondary}" }
  nav-item-hover: { backgroundColor: "{colors.bg-hover}", textColor: "{colors.text-primary}" }
  nav-item-active: { backgroundColor: "{colors.nav-selected}", textColor: "{colors.accent}" }
  page-title: { typography: "{typography.page-title}", textColor: "{colors.text-primary}" }
  page-title-mobile: { typography: "{typography.page-title-mobile}" }
  page-subtitle: { typography: "{typography.page-subtitle}", textColor: "{colors.text-muted}" }
  panel: { backgroundColor: "{colors.bg-surface}", rounded: "{rounded.md}" }
  panel-title: { typography: "{typography.panel-title}", textColor: "{colors.text-primary}" }
  modal: { width: 470px, backgroundColor: "{colors.bg-surface}", rounded: "{rounded.modal}" }
  modal-title: { typography: "{typography.modal-title}" }
  version-id: { typography: "{typography.version-id}" }
  meta-label: { typography: "{typography.caption}", textColor: "{colors.text-muted}" }
  meta-value: { typography: "{typography.label}", textColor: "{colors.text-primary}" }

  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button-primary}"
    rounded: "{rounded.sm}"
    height: 38px
  button-primary-hover: { backgroundColor: "{colors.primary-hover}", textColor: "{colors.on-primary}" }
  button-secondary:
    backgroundColor: "{colors.bg-surface}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.button}"
    rounded: "{rounded.sm}"
    height: 38px
  button-secondary-hover: { backgroundColor: "{colors.bg-shell}" }
  button-danger: { backgroundColor: "{colors.danger}", textColor: "{colors.on-primary}", rounded: "{rounded.sm}" }
  button-danger-hover: { backgroundColor: "{colors.danger-hover}", textColor: "{colors.on-primary}" }
  button-small: { height: 33px, rounded: "{rounded.sm}" }
  button-icon: { size: 32px, textColor: "{colors.text-muted}", rounded: "{rounded.sm}" }
  button-icon-touch: { size: 44px }
  segmented: { backgroundColor: "{colors.bg-subtle}", rounded: "{rounded.sm}", padding: 3px }
  segmented-active: { backgroundColor: "{colors.bg-surface}", textColor: "{colors.accent}", rounded: "{rounded.xs}" }
  input:
    backgroundColor: "{colors.bg-surface}"
    textColor: "{colors.text-primary}"
    typography: "{typography.input}"
    rounded: "{rounded.sm}"
    height: 38px
  input-placeholder: { textColor: "{colors.text-placeholder}", backgroundColor: "{colors.bg-surface}" }
  text-selection: { backgroundColor: "{colors.accent-border}", textColor: "{colors.text-primary}" }

  status: { typography: "{typography.pill}", rounded: "{rounded.status}" }
  status-neutral: { backgroundColor: "{colors.bg-subtle}", textColor: "{colors.text-secondary}" }
  status-building: { backgroundColor: "{colors.accent-soft}", textColor: "{colors.accent}" }
  status-active: { backgroundColor: "{colors.success-soft}", textColor: "{colors.success}" }
  status-draining: { backgroundColor: "{colors.warning-soft}", textColor: "{colors.warning}" }
  status-failed: { backgroundColor: "{colors.danger-soft}", textColor: "{colors.danger}" }
  status-active-dot: { backgroundColor: "{colors.success-dot}", size: 6px }
  warning-note-dot: { backgroundColor: "{colors.warning-dot}", size: 7px }
  probe-pending: { backgroundColor: "{colors.accent-soft}", textColor: "{colors.accent}" }
  probe-success: { backgroundColor: "{colors.success-soft}", textColor: "{colors.success}" }
  probe-error: { backgroundColor: "{colors.danger-soft}", textColor: "{colors.danger}" }

  message-user: { backgroundColor: "{colors.accent-soft}", textColor: "{colors.text-primary}" }
  message-assistant: { typography: "{typography.assistant}", textColor: "{colors.text-primary}" }
  event-row: { height: 44px, backgroundColor: "{colors.bg-surface}", textColor: "{colors.text-secondary}" }
  event-row-selected: { backgroundColor: "{colors.accent-soft}", textColor: "{colors.accent}" }
  terminal-header: { height: 42px, backgroundColor: "{colors.bg-terminal-header}", textColor: "{colors.text-terminal-muted}" }
  terminal-body: { typography: "{typography.terminal}", backgroundColor: "{colors.bg-terminal}", textColor: "{colors.text-on-dark}" }

  divider: { height: 1px, backgroundColor: "{colors.border-subtle}" }
  divider-section: { height: 1px, backgroundColor: "{colors.border-default}" }
  divider-terminal: { height: 1px, backgroundColor: "{colors.border-terminal}" }
  input-outline: { size: 1px, backgroundColor: "{colors.border-strong}" }
  probe-error-outline: { size: 1px, backgroundColor: "{colors.danger-border}" }
---

# dsh-cloud 控制台设计规范

## Overview

控制台供开发和运维人员管理 Agent、激活 Profile 版本、调整运行配置、排查对话问题。用户切到任何页面，都应能看出**正在操作哪个 Agent、当前状态如何、接下来能做什么**。

浅灰蓝侧栏划出工作区，顶部保留空间和 Agent 切换入口，右侧展示邀请、账号和刷新操作。白色主区以对齐的标题、数据列和细分隔线组织内容。把操作放在它影响的对象旁，结果也留在同一处。日志和原始 JSON 使用局部深色底，方便从大量业务信息中找到诊断数据。

本规范覆盖 `apps/web`，采用 [Google DESIGN.md 格式](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md)。前置 YAML 给出桌面默认值，下文说明响应式覆盖与交互。开发时复用 `@apps/web/tokens.css` 的变量、`@apps/web/styles.css` 的基础样式和 `@apps/web/src/ui.tsx` 的共享组件。

调整共用设计值时同步更新本文件。在仓库根目录运行 `npx -p "@google/design.md" designmd lint DESIGN.md` 可检查格式、引用和组件配色。

## Colors

`primary` 用于实心主按钮、焦点和筛选下划线，`accent` 用于链接和选中项的文字。当前侧栏项用 `nav-selected` 铺底，选中版本、事件和用户消息用 `accent-soft`。这样可以同时看清选中了哪一行、哪个动作会改变数据。

| 场景 | 前景与背景 | 文字示例 |
| --- | --- | --- |
| 正文、名称与关键值 | `text-primary` 配 `bg-surface` | 当前版本 |
| 辅助操作、普通状态 | `text-secondary` 配白底或 `bg-subtle` | 未上传、未激活、就绪 |
| 提示、时间、字段名 | `text-muted` 配白底 | 最近更新 |
| 进行中 | `accent` 配 `accent-soft` | 构建中、正在测试 |
| 已生效或成功 | `success` 配 `success-soft` | 已激活、连接成功 |
| 仍需关注 | `warning` 配 `warning-soft` | 排空中、激活前需绑定 |
| 失败或危险操作 | `danger` 配 `danger-soft`，确认删除时用红底白字 | 连接失败、吊销密钥 |

状态始终有文字。绿色的「已激活」表示新任务会使用该版本。「就绪」仍用中性色，避免让人误以为已上线。头像颜色只区分身份。

## Typography

内网环境使用系统字体。正文用 `--font-sans`，ID、哈希、槽位、日志和 JSON 用 `--font-mono`。计数与耗时加 `.tnum`，让数字变化时列宽稳定。

- 页面标题为 25 px、字重 650，副标题距标题 6 px，最多两行。窄屏分别缩到 22 px 和 13 px。
- 面板标题为 15 px、字重 600。正文用 14 px，表格和字段值用 13 px，说明用 12.5 px。先靠位置和字重区分主次。
- 对话回复行高为 1.75。日志和 Payload 用 12.5 px 等宽字、1.65 倍行高，保留缩进并允许长行折行。Markdown 代码块可在块内横向滚动。

## Layout

工作区占满 `100dvh`，主内容独立滚动。桌面侧栏宽 220 px，顶栏高 64 px。正文在剩余宽度内居中，最大宽度 1320 px **包含**两侧各 `clamp(24px, 3.2vw, 52px)` 的内边距。普通页面上留 36 px、下留 42 px，页头下留 28 px。页头左侧放标题和范围说明，右侧放页面操作或筛选。

| 视口宽度 | 布局变化，窄屏规则依次叠加 |
| --- | --- |
| ≤ 1080 px | 侧栏缩至 190 px，两侧内边距各 24 px。Agents 自动使用双列卡片。 |
| ≤ 1024 px | 版本历史改为下拉选择，预检结果占满整行。 |
| ≤ 980 px | Agent 卡片变单列，搜索框移至状态筛选上方。 |
| ≤ 760 px | 顶栏高 58 px，侧栏改为按可见项等分的底部导航（版本、配置、追踪、调试显示短标签，访客隐藏追踪）并留出安全区。两侧各 16 px，普通页头下留 20 px。 |
| ≤ 530 px | 顶栏隐藏 账号文字，保留带可访问名称的图标按钮。 |
| ≤ 370 px | 两侧各 12 px，缩紧筛选和卡片内边距。 |

图标操作间隔 4 px，相关字段间隔 8–12 px，卡片间隔 16 px，配置面板间隔 20 px。允许操作组换行。长名称可截断并提供全文，错误原因要能换行阅读。外框与导航见 `@apps/web/src/console.css`、`@apps/web/src/main.tsx`。

## Elevation & Depth

页面和面板都用白底。面板外缘用 1 px 的 `border-default`，行与标题栏之间用 `border-subtle`，输入框用 `border-strong`。YAML 中 `divider` 与 `outline` 的背景色表示线条本身的颜色，组件实现用 CSS 边框。

| 层级 | 使用范围 | 阴影 |
| --- | --- | --- |
| 常驻 | 面板、实心按钮、带边框按钮 | `--shadow-xs`，向下 1 px，模糊 2 px，深蓝 5% |
| 选中或悬停 | 分段控件选中项、可点击的 Agent 卡片悬停态 | `--shadow-sm`，在基础阴影上增加向下 3 px、模糊 9 px 的深蓝 7% 阴影 |
| 浮层 | Agent 菜单、编辑弹窗 | `--shadow-modal`，主阴影向下 18 px、模糊 60 px、扩散 −10 px。仅弹窗叠加 `rgb(12 23 45 / 38%)` 遮罩 |

## Shapes

5 px 用于标签、代码片段和分段控件选中项，8 px 用于按钮、输入框、导航项和日志框，12 px 用于面板与卡片，16 px 用于弹窗。运行状态用 20 px 圆角和 6 px 圆点，普通属性如「只读」用小圆角标签。

品牌使用本地叠层标志 `@apps/web/src/mark.svg` 和小写字标 **dsh-cloud**。功能图标用 Lucide 线性图标，按钮内 16 px，面板标题旁 17 px，桌面导航 18 px。复用 `AgentAvatar` 按 ID 生成对称的 5 × 5 像素图案，列表中 36 px，切换菜单中 25 px，改名后保持一致。

## Motion & Micro-interaction

- 悬停时用 140 ms 过渡背景、描边和文字颜色。按下按钮缩至 97%，松开复位。可点击的 Agent 卡片悬停时上移 2 px，普通面板保持静止。
- 菜单用 160 ms、弹窗用 200 ms，从透明、下移 4 px、缩放 97.5% 的状态进入。位移和缩放使用 `--ease-out`。遮罩单独淡入 150 ms。
- 请求进行中用文字配合每秒一圈的加载图标。复制成功后原图标切为绿色对勾，1.5 秒后复位。请求完成即可显示结果，无需人为延长等待时间。
- 遵循 `prefers-reduced-motion: reduce`，关闭动画、过渡和按压缩放。保留文案、选中底色和焦点轮廓。

## Voice & Content Strategy

用简短、明确的简体中文写操作和结果。保留产品术语 Agent、Profile、Playground、API Key、Payload 和原始事件名。动作写明对象，如「上传并预检」「激活此版本」「测试连接」。有生效条件时直接说清，例如「修改数据库绑定后，下一次获取连接时生效。」

区分首次使用、筛选无结果和请求失败。首次进入给「新建 Agent」，无匹配时给「清除筛选」，连接失败时说明可检查的地址、凭据或网络，并在原处提供重试。敏感字段默认隐藏，错误信息避免回显密钥。

时间按 `zh-CN` 本地日期与 24 小时制显示至秒。缺失值用「—」，真实的零保留。列表 ID 通常展示前 8 位，复制时使用完整值。连接耗时写作「14 ms」，事件行沿用紧凑格式「14ms」。

## Components

### 共用控件

- **页头**复用 `PageHeader`。面板头内边距为上下 14 px、左右 20 px，左侧放图标和标题，右侧放本组操作。多条同类记录共用面板，用横线分行，`Meta` 上方放标签、下方放值。
- 每组操作突出一个**实心主按钮**，次要动作用白底描边，低频操作用 `IconButton` 并提供具体的 `aria-label`。常规、小型、图标按钮最小高度分别为 38、33、32 px。禁用态通常为 50% 不透明度。触屏或视口 ≤ 760 px 时，通用控件最小高度为 44 px，图标按钮宽 44 px。
- **输入框**的标签常显，最小高度 38 px，触屏和窄屏升至 44 px、字号 16 px。键盘焦点用 2 px 主色轮廓并外扩 2 px。输入框聚焦改用主色边框和 3 px、13% 不透明度的主色光环。
- **表单弹窗**复用 `Editor`，最大宽度 470 px，离屏幕边缘至少 16 px。长表单仅内容区滚动，取消和提交靠右。提交中锁定表单，失败时保留输入并在操作区上方展示错误，关闭后焦点回到触发控件。
- **加载反馈**用 `Feedback` 显示三行静态骨架。用 `role="status"` 播报进度或结果，用 `role="alert"` 报错。整页空态用 `EmptyState`，面板内暂无数据时用一行提示。

### 连接与管理

| 页面 | 从上到下的阅读顺序 | 参考实现 |
| --- | --- | --- |
| 登录与注册 | 唯一使用大面积品牌渐变的页面。居中容器最大宽 920 px，左侧 44% 放蓝色叠层插图，右侧放账号表单与登录、注册入口。≤ 760 px 时插图变为顶部横幅。 | `@apps/web/src/pages/connect.css`、`@apps/web/src/pages/stack.svg` |
| 工作空间 | Agents、模型库、数据库、成员。资源和成员页只向所有者展示管理操作，所有人均可退出空间。当前 Agent 下展示版本管理、运行配置和 Playground。 | `@apps/web/src/main.tsx`、`@apps/web/src/Account.tsx` |
| Agents | 总数与近 24 小时调用量、带计数的状态筛选与搜索、表格或卡片。表格左侧放身份，右侧操作对齐。卡片保留任务、数据库、调用量和调试入口。 | `@apps/web/src/pages/Agents.tsx`、`@apps/web/src/pages/agents.css` |
| 版本管理 | 顶部常显当前版本。下方左侧选历史版本，宽 `minmax(280px, 28%)`，右侧展示预检结果和可折叠日志。浏览历史时顶部仍显示已激活版本。 | `@apps/web/src/pages/Versions.tsx`、`@apps/web/src/pages/versions.css` |
| 运行配置 | 页头用分段控件切换类别。全部视图按模型授权、数据库绑定、凭据、API Keys 纵向排列。访客隐藏编辑操作和 API Keys。生效条件紧贴对应面板标题或第一行。 | `@apps/web/src/pages/Config.tsx`、`@apps/web/src/pages/config.css` |

### 测试连接

空间数据库列表和编辑窗口共用 `ProbeButton`。用户点击后视线仍停在按钮处，因此快速返回的结果也要能在这里读完。参见 `@apps/web/src/pages/Databases.tsx`。

| 状态 | 按钮表现 | 后续行为 |
| --- | --- | --- |
| 初始 | 白底描边，脉冲图标和「测试连接」 | 仅所有者显示测试按钮 |
| 进行中 | 浅蓝底、加载图标和「正在测试」 | 保持完整不透明度，标记忙碌并阻止重复提交 |
| 成功 | 浅绿底、对勾和「连接成功 14 ms」 | 真实耗时随结果显示。3 秒后按钮复位，保留最近结果，期间可再次点击 |
| 失败 | 浅红底、警示图标和「重新测试」 | 在按钮附近持续展示原因。重试或修改表单后清除旧结果 |

### Playground

**上方对话，下方事件流。** 对话区与事件流始终各占一整行。只有事件流内部根据可用宽度分栏。参见 `@apps/web/src/pages/Playground.tsx` 和 `@apps/web/src/pages/playground.css`。

- 对话区高度为 `clamp(420px, 62dvh, 960px)`，视口 ≤ 760 px 时改为 `clamp(400px, 58dvh, 760px)`。展开请求参数后最小高度分别为 490 px 和 590 px。消息区独立滚动，输入区留在底部。
- 输入框上方按连接分组选择模型。助手回复旁显示本轮实际使用的连接 ID 和模型 ID。
- 用户消息靠右，浅蓝底，最大宽度 85%，四角按左上起顺时针为 14、14、4、14 px。助手回复靠左，直接在白底排版。工具调用按需展开。向上阅读时暂停自动跟随，提供「回到最新消息」。
- 事件栏显示条数、运行阶段和首字耗时（TTFT）。有 Payload 且**内容区宽度 ≥ 680 px** 时，列表在左，宽 `minmax(310px, 42%)`，右侧深色 JSON 占剩余宽度。两侧独立滚动。宽度不足时先列表后 Payload，没有事件时只显示等待提示。
- 每条事件最小高度 44 px。默认跟随最新事件，点击一行固定查看该条 Payload。「跟随最新」恢复自动跟随，「继续接收」用于断线恢复。新事件到达时保持用户正在查看的内容和整页滚动位置。

### 执行追踪

会话列表位于工作台左侧，详情上方显示 Run 选择器、执行树与 Raw 切换。点击时间轴与事件列表联动检视器，选中项用浅蓝底、原始 JSON 使用深色终端。首个输出用琥珀色竖线标识，只有一个时间戳时显示时间点。详见 `@apps/web/src/pages/traces/`。

内容区不超过 910 px 时，用「会话」在列表和详情间切换。不超过 610 px 时，检视器排在事件列表下方。Playground 的「查看 Trace」仅向成员和所有者显示。

## Do's and Don'ts

| 推荐 | 避免 |
| --- | --- |
| 用蓝色选中态标明正在查看的版本，用绿色状态标明已激活版本 | 让浏览记录看起来像已切换线上版本 |
| 结果贴近触发控件，保留可复查的数值或错误原因 | 点击后只更新远处的数值，或只靠瞬间闪过的动画反馈 |
| 空间不足时切换卡片、换行或折叠次要信息 | 缩小触控目标、隐藏关键操作或让整页横向滚动 |
| 用细线对齐同类记录，把深色面板留给日志和原始数据 | 给每个指标套独立卡片，或把连接页渐变铺到工作区 |
