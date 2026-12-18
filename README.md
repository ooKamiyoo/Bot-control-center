# 天网 · 企微机器人本地控制终端

天网（control-center）是一个面向 Windows 的本地控制台，用于集中管理本机上运行的企业微信智能机器人实例（WebSocket 长连接桥接进程）：统一监控状态、启停进程、查看对话记录与实时日志、在线编辑配置，并提供桌面端托盘常驻与 NSIS 安装包。

## 功能特性

- **多机器人管理**：自动发现机器人目录下的所有实例（含 `config.json` 且目录名不以 `_` 开头），汇总状态（在线空闲 / 工作中 / 已关闭 / 连接中 / 异常）；支持拖动调整侧栏列表显示顺序（仅影响展示排序，顺序持久化到系统配置 `robotOrder`）
- **一键启停**：启动 / 停止 / 重启独立进程，关闭控制台窗口不影响机器人继续运行
- **守护与自动重启**：记录期望状态（desired），每 10 秒巡检，进程异常退出自动拉起；服务启动时按期望状态自动恢复
- **状态面板**：模型、PID、累计消耗（credits）、累计调用、最近消息、启动时间；工作中横幅显示当前轮次与已耗时
- **对话记录与实时日志**：查看 `conversations.jsonl` 问答记录（时间 / 轮次 / credits / 耗时 / 全文，带引用消息时在问题上方展示引用块）与 `bridge.log` 实时 tail
- **配置管理**：添加机器人向导（名称 / 目录 ID / BotID / Secret / 工作区 / 附加目录 / 模型 / PAT，自动复制模板并生成实例配置）；在线编辑配置，Secret / PAT 打码显示、留空不修改
- **多轮记忆与自动压缩**：机器人默认开启多轮上下文（默认 5 轮），达到轮次上限后下一次提问先自动将上文压缩为摘要再继续对话，避免直接丢失上下文；可在配置页关闭（单轮模式）或调整轮次上限（1-50），保存后重启机器人生效（对应 `config.json` 的 `memoryEnabled` / `maxTurns`）
- **记忆有效期与对话指令**：可配置记忆有效期（`memoryTTLMinutes`，单位分钟，0 = 永不过期，默认 0），到期后下一条消息自动清空旧上下文并开启新会话；对话中发送「停止」（或 `/stop`）可中断当前回答，发送「清空记忆」（或 `/clear`）可清空当前会话上下文记忆
- **长期记忆点**：可按机器人开启（`longTermMemoryEnabled`，默认关闭），在对话中保存长期偏好与约定：私聊使用个人记忆（`user:<userid>`），群聊仅使用群共享记忆（`group:<chatid>`，不读取个人记忆）；存储于实例目录 `memory.json`；模型自动提炼（`MEMORY_SAVE` 标记块，桥接层代理写入）+ 对话指令 `/memory`（或「查看记忆」）查看、`/remember 内容` 添加、`/forget 序号|关键词|all` 删除/清空；配置页「角色配置」菜单下的「长期记忆管理」可查看 / 编辑 / 删除 / 清空条目
- **机器人角色配置（管理员）**：每个机器人可单独配置角色设定（`rolePrompt`，上限 4000 字），定义身份、职责与回复风格；仅可在控制中心「角色配置」一级菜单编辑，普通用户对话中不可查看或修改；非空时每次回答作为系统提示注入（角色设定 → 文档协议 → 长期记忆 → 工作区限制策略，策略约束优先），保存后重启生效
- **工作区限制开关**：配置页提供四个机器人级控制按钮（保存后重启生效，对群聊与单聊均生效）：读取工作区内容（默认允许回复详细文件内容，关闭后仅回复抽象信息，机器人仍可读取工作区但不直接暴露文件原文 / 密钥等私密内容）、写入工作区内容（关闭后剥离 Edit/Write 工具并禁用 Bash）、强制限制本机了解范围在工作区及附加目录内（允许访问工作区与附加目录，禁用 Bash、权限模式降级，拒绝访问范围外内容）、仅回复工作区相关内容（与工作区无关的问题回复固定拒绝话术）；对应 `config.json` 的 `allowWorkspaceDetail` / `allowWorkspaceWrite` / `restrictToWorkspace` / `onlyReplyWorkspace`
- **文档自动落盘**：配置文档输出目录（`docOutputDir`）后，机器人产出的需求文档、测试用例等正式文档由桥接层代为保存为 Markdown 到该目录，无需开放工作区写权限（工作区保持只读）；内置需求讨论约定（先澄清后定稿，确认后用 `DOC_SAVE` 标记块交付）与测试用例梳理规范；流式回复隐藏文档正文避免刷屏，对话记录新增 `docs` 字段
- **引用消息与多消息类型**：支持企微「引用」消息——被引用的文本 / 语音转写 / 图文混排内容注入当前提问上下文（截断上限 4000 字符），引用图片 / 文件自动下载解密落盘至实例目录 `media/quotes/` 供 Qoder 读取，下载失败或过期自动降级占位，缓存超 24 小时自动清理；同时支持图文混排与语音（转写文本）提问，直接发送图片 / 文件 / 视频会回复提示
- **环境配置向导**：Node（20.18.1+，推荐 22）与 Qoder CLI（`qoderclicn.js`）路径可在界面配置，未配置时自动探测常见安装位置
- **桌面端**：Electron 窗口 + 系统托盘（机器人快捷启停、开机自启开关），支持主界面 / 桌面悬浮监控 / 最小化后台三种模式，关闭窗口最小化到托盘
- **安装包**：electron-builder 打包 NSIS 安装程序，内置机器人模板

## 技术栈

- **后端**：Node.js 原生 `http` 模块（无第三方运行时依赖），本地服务监听 `127.0.0.1:8765`
- **前端**：原生 HTML / CSS / JavaScript（`public/`）
- **桌面端**：Electron（内嵌启动本地服务，端口被占用时自动复用已有服务）
- **打包**：electron-builder（NSIS，x64）

## 目录结构

```
control-center/
├── docs/                     # 本地开发报告与验证截图（.gitignore 忽略，不参与运行与打包）
├── electron/                 # Electron 主进程（窗口、托盘、开机自启、内嵌服务）
├── lib/paths.js              # 路径与环境解析（开发/打包双模式）
├── public/                   # 前端页面（index.html / app.js / style.css）
├── robot-template/           # 机器人模板源（index.cjs / qoder.cjs / package.json），打包与新建实例使用
├── scripts/
│   ├── prepare-template.js   # 打包前复制机器人模板到 build-resources/template
│   └── make-icon.ps1         # 生成应用图标
├── server.js                 # 本地 HTTP 服务与 API
├── electron-builder.yml      # 打包配置
├── start-app.cmd             # 启动桌面版（开发）
├── start-console.cmd         # 启动控制台（浏览器访问）
├── 天网.cmd                  # 启动桌面版快捷方式
├── CHANGELOG.md              # 更新日志
└── package.json
```

## 环境要求

- Windows 10/11 x64
- Node.js >= 20.18.1（推荐 22）
- Qoder CN CLI：`npm install -g @qodercn-ai/qoderclicn`
- 机器人实例目录（开发模式默认 `../robots`，安装版默认 `%APPDATA%\天网\robots`）：
  - 每个实例为一个子目录，需包含 `config.json` 及桥接程序（`index.cjs` 等）
  - `_template` 子目录为新建机器人时复制使用的模板，需预装 `@wecom/aibot-node-sdk`（开发模式缺失时回退使用仓库内 `robot-template/`）

## 快速开始

```bash
npm install          # 安装 Electron / electron-builder 开发依赖
npm --prefix robot-template install   # 安装机器人模板依赖（@wecom/aibot-node-sdk）

# 方式一：桌面版（窗口 + 系统托盘）
npm run electron     # 或双击 天网.cmd / start-app.cmd

# 方式二：控制台模式（start-console.cmd 会自动用带令牌的地址打开浏览器）
npm start            # 或双击 start-console.cmd
```

首次运行时若未检测到可用的 Node 或 Qoder CLI，会进入环境配置向导，校验通过后进入主界面；之后可随时从侧栏「环境配置」重新打开。

## 环境变量

| 变量                    | 说明                                                    |
| ----------------------- | ------------------------------------------------------- |
| `CC_PORT`               | 本地服务端口，默认 `8765`                               |
| `TIANWANG_DATA_DIR`     | 数据目录（打包模式下由 Electron 注入 `%APPDATA%\天网`） |
| `TIANWANG_ROBOTS_DIR`   | 覆盖机器人实例目录                                      |
| `TIANWANG_TEMPLATE_DIR` | 覆盖机器人模板目录                                      |
| `TIANWANG_NODE_EXE`     | 指定 `node.exe` 路径                                    |
| `TIANWANG_QODER_CLI`    | 指定 `qoderclicn.js` 路径                               |

## 数据与配置

系统级文件：

| 文件                 | 说明                                                                                |
| -------------------- | ----------------------------------------------------------------------------------- |
| `config.json`        | 系统配置（`robotsDir` / `nodeExe` / `qoderCliPath` / `templateDir` / `robotOrder`） |
| `runtime-state.json` | 各机器人期望状态（desired），用于守护与自动拉起                                     |
| `.api-token`         | 本地接口访问令牌（首次运行随机生成，控制台页面与 API 调用凭此鉴权；勿外泄）         |

开发模式下位于项目根目录；打包模式下位于 `%APPDATA%\天网`。

单个机器人实例目录（如 `robots/<id>/`）：

| 文件                           | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.json`                  | 机器人配置（BotID / Secret、工作区、模型、白名单 `allowedUsers` 与显式放行开关 `allowAllUsers`（勾选才放行全部成员，留空且未勾选则全部拒绝）、超时、多轮记忆开关 `memoryEnabled` 与轮次上限 `maxTurns`、记忆有效期 `memoryTTLMinutes`、长期记忆点开关 `longTermMemoryEnabled`、角色配置 `rolePrompt`、工作区限制开关 `allowWorkspaceDetail` / `allowWorkspaceWrite` / `restrictToWorkspace` / `onlyReplyWorkspace`、文档输出目录 `docOutputDir` 等；含凭证，切勿提交到仓库） |
| `status.json`                  | 运行状态                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sessions.json` / `usage.json` | 会话与用量数据                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `memory.json`                  | 长期记忆点存储（按作用域：私聊 `user:<userid>` / 群聊 `group:<chatid>`，开启长期记忆后由桥接层与配置页读写）                                                                                                                                                                                                                                                                                                                                                                 |
| `contacts.json`                | 对话来源备注（`user:<userid>` / `group:<chatid>` → 显示名称，对话记录筛选与卡片标签优先显示备注名）                                                                                                                                                                                                                                                                                                                                                                          |
| `conversations.jsonl`          | 对话记录（每条带 `userKey` 区分私聊/群聊来源；控制台按行读取展示，带引用时含 `quote` 字段）                                                                                                                                                                                                                                                                                                                                                                                  |
| `bridge.log`                   | 桥接日志                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `media/quotes/`                | 引用图片 / 文件下载缓存（24 小时自动清理，可随时删除）                                                                                                                                                                                                                                                                                                                                                                                                                       |

## HTTP API

本地服务仅监听 `127.0.0.1`。所有 `/api/*` 请求（`/api/ping` 除外）必须携带令牌：页面首次以 `http://127.0.0.1:8765/?token=<令牌>` 打开后换取 `HttpOnly; SameSite=Strict` Cookie（地址栏令牌随即去除）；脚本 / 主进程调用使用 `X-TW-Token: <令牌>` 请求头。服务端同时校验 `Host` / `Origin` 仅允许本机来源，带请求体的写接口要求 `Content-Type: application/json`。

| 方法      | 路径                            | 说明                                                                                                                                            |
| --------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| GET       | `/api/ping`                     | 免鉴权探活（仅返回应用标识）                                                                                                                    |
| GET / PUT | `/api/system/env`               | 查询 / 更新环境配置（Node、Qoder CLI、机器人目录）                                                                                              |
| GET       | `/api/robots`                   | 机器人列表与状态                                                                                                                                |
| POST      | `/api/robots`                   | 添加机器人（复制模板并生成实例配置）                                                                                                            |
| GET / PUT | `/api/robots/order`             | 读取 / 保存侧栏机器人列表显示顺序                                                                                                               |
| POST      | `/api/robots/:id/start`         | 启动机器人                                                                                                                                      |
| POST      | `/api/robots/:id/stop`          | 停止机器人                                                                                                                                      |
| POST      | `/api/robots/:id/restart`       | 重启机器人                                                                                                                                      |
| GET / PUT | `/api/robots/:id/config`        | 读取 / 更新机器人配置                                                                                                                           |
| GET / PUT | `/api/robots/:id/memory`        | 读取 / 保存长期记忆条目（`memory.json`）                                                                                                        |
| GET / PUT | `/api/robots/:id/contacts`      | 读取 / 设置对话来源备注（`contacts.json`）                                                                                                      |
| GET       | `/api/robots/:id/conversations` | 对话记录（`limit` 默认 50 最大 200；可选 `userKey` 来源过滤 / `since` 起始时间 / `before` 向前翻页游标；响应附带 `users` 来源汇总与 `hasMore`） |
| GET       | `/api/robots/:id/log?lines=200` | 实时日志（最大 500 行）                                                                                                                         |
| GET       | `/api/watchdog`                 | 守护日志                                                                                                                                        |
| GET       | `/api/changelog`                | 版本号与更新日志                                                                                                                                |

## 打包安装包

```bash
npm run pack   # 生成免安装目录 dist/win-unpacked
npm run dist   # 生成 NSIS 安装包 dist/天网-Setup-<version>.exe
```

打包前 `scripts/prepare-template.js` 会将模板源复制到 `build-resources/template`（依赖目录改名 `deps` 以避开 electron-builder 对 `node_modules` 的过滤，运行时自动恢复为 `node_modules`）。模板源优先使用仓库内自带的 `robot-template/`，不存在时回退到开发模式的 `../robots/_template`；若模板依赖未安装，脚本会自动执行 `npm install`（需要联网，也可提前手动安装）。

安装包默认按用户安装（免管理员权限），支持自定义安装目录与桌面 / 开始菜单快捷方式；卸载时保留 `%APPDATA%\天网` 下的配置与运行数据。

## 更新日志

详见 [CHANGELOG.md](CHANGELOG.md)。
