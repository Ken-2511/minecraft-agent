# minecraft-agent

一个极简、统一的 Minecraft AI 生存搭子，采用 **薄原子内核（Mineflayer）+ 统一 `skills/*.js` 技能库 + CodeAct 沙箱** 架构，通过 **OpenRouter API** 接入任意大模型。

- **`src/`（只读薄内核）**：只封装 Mineflayer 底层物理/协议原语（安全寻路与荷叶脱困、`raycast` 挖掘与防弹回、方块放置、合成、箱子、熔炉、吃睡、战斗、钓鱼）和权限隔离沙箱。
- **`skills/`（统一可进化技能库）**：所有游戏玩法（挖矿/砍树、插火把、盖房子、打猎、引动物、找水、刷种子、种麦、后台守田……）全部是纯 `.js` 脚本，Agent 可读、可改、可 `require('./技能名')` 互相组合，返回纯结构化 JSON 数据。

## 项目结构

```text
.
├── src/
│   ├── bot.js               # 入口：连接服务器、公屏聊天监听、! 快捷指令
│   ├── agent.js             # 大脑：OpenRouter API + 8 个核心工具（move / run_code / skill_library / memory_note / swarm / sleep / github_issue / ask_advisor）
│   ├── swarm.js             # 猫猫分身管理：Linux fork 语义召唤分身小猫并发干活
│   ├── issues.js            # GitHub Issues 自动工单追踪（去重、隐私脱敏、自动抓取故障现场）
│   ├── advisor.js           # 「请教高人」只读教练（支持 Antigravity CLI `agy -p --mode plan` 或 OpenRouter）
│   ├── sandbox.js           # 权限隔离沙箱（Node vm）+ 安全 require('./...') + 后台长期任务
│   ├── controller.js        # 总控：安全寻路（避荷叶、穿开门）、状态感知、持久化小本本
│   ├── utils.js             # 共享轻量工具（ID 归一化、库存对账、门/敌怪判断、工具取证提取）
│   └── modules/             # 极薄底层原语（仅协议与物理封装）
│       ├── navigation.js    # 寻路、荷叶脱困、地标管理
│       ├── interaction.js   # raycast 挖掘、放方块、拾取掉落物、合成
│       ├── storage.js       # 丢物品、箱子、熔炉、吃睡
│       └── combat.js        # 装备武器、攻击、贴身护卫、钓鱼
├── skills/                  # 统一 JS 技能库（Agent 可读、可改、可互相 require）
│   ├── map2d.js
│   ├── mine_blocks.js
│   ├── place_torches.js
│   ├── place_batch.js
│   ├── build_shelter.js
│   ├── hunt_animals.js
│   ├── lure_animals.js
│   ├── find_nearest_water.js
│   ├── gather_wheat_seeds.js
│   ├── farm_wheat_near_water.js
│   └── guard_wheat_farm.js
├── package.json
└── .env.example
```

## 核心特性

- **极简 8 工具 + CodeAct**：大脑面对 8 个核心工具（`move`、`run_code`、`skill_library`、`memory_note`、`swarm`、`sleep`、`github_issue`、`ask_advisor`），支持主动休眠（最长 55 分钟、消息毫秒级唤醒）、5 秒自动续行心跳、遇到框架 Bug 自动去重提报 GitHub Issues，以及卡住时呼叫只读「老手高人」（`agy -p --mode plan`）翻源码出谋划策。
- **Linux `fork()` 分身协作**：遇到并行大工程或多项任务时，主猫猫按需 `swarm(fork)` 召唤 `MaoMao1~MaoMao10` 分身小猫——分身继承主猫当前完整记忆与 `session_id`（首轮即复用热 KV 缓存），并发独立干活并在完工后自动汇报，主猫可随时 `tell` 中途调度或 `dismiss` 遣散。
- **技能自由组合（`require('./...')`）**：技能统一采用带顶部注释的 `.js` 文件，返回纯 JSON 数据，支持技能间通过受限 `require('./技能名')` 复用（如 `farm_wheat_near_water.js` 直接复用 `find_nearest_water.js`）。
- **轻量权限隔离沙箱**：Agent 生成的代码运行在受控 `vm` 上下文中，屏蔽 `fs` / `process` / `fetch` / `import` / `export`，`require` 严格锁死在 `skills/` 目录内。
- **后台挂机不阻塞聊天**：`// @longRunning true` 技能在后台本地循环运行（零额外 API 费用），期间可随时聊天和询问进度，发 `!stop` 或派新任务随时打断。
- **OpenRouter 任意切换模型**：零额外 LLM SDK 依赖，直接原生 `fetch` 对接 OpenRouter（或通过 `OPENROUTER_BASE_URL` 接本地 Ollama），游戏内发 `!model <模型ID>` 随时热切换。
- **Append-Only 前缀缓存 + 持久化恢复 + 自动压缩**：历史对话与工具记录严格只追加不修改并自动落盘 `history.json`（重启也能无缝续上记忆），配合 `session_id` 粘性路由最大化 OpenRouter 缓存命中率；当 `usage.prompt_tokens` 超过阈值（默认 `100000`）时自动摘要压缩，也支持 `!compact` 手动压缩。

## 快速开始

1. 安装依赖（需要 Node.js 18+）：

```bash
npm install
```

2. 复制配置模板并填入 `OPENROUTER_API_KEY`、模型名与游戏 ID：

```bash
cp .env.example .env
```

3. 启动（支持离线验证的本地或私服；若服务器版本高于 Mineflayer 原生支持版本，可配合本地 ViaProxy 桥接）：

```bash
node src/bot.js
```

## 考场（基础动作自动测试）

`arena/` 会临时开一个独立的平坦测试服，让考生猫用真实的内核、沙箱和技能做题，由服务器判分。不调用大模型，不碰正式服存档。

```bash
npm run arena                   # 考全部题目
npm run arena -- gate harvest   # 只考指定题目
ARENA_BIND=<本机局域网IP> npm run arena -- --watch   # 观看模式：等主人进服后开考，考完不关服
```

- 需要本机有同版本 Paper 服务器（默认 `/srv/minecraft-server`，可用 `ARENA_SOURCE_SERVER` 指定）和 `viaproxy/`。
- 考场默认只监听本机。在同一局域网观看时用 `ARENA_BIND` 指定局域网 IP，再用 Minecraft 连 `<该IP>:25566`；只有白名单里的主人能进。
- 新题加在 `arena/exams.js`：摆场景、做题、让服务器判分。

## 游戏内快捷指令

- `!help`：查看全部快捷指令
- `!stop`：立刻停止当前动作或后台任务
- `!status` / `!inv`：查看血量、饱食度、后台任务进度与背包
- `!skills` / `!run <技能名> [key=val]` / `!forget <技能名>`：管理与运行技能库
- `!places` / `!save <地名>` / `!go <地名>`：地标记忆与导航
- `!notes` / `!notes <内容>` / `!notes del <序号或关键词>`：持久化小本本
- `!swarm [chat [on|off] | dismiss [名字|all]]`：查看在线分身、开关分身 `/msg` 私聊汇报或一键遣散
- `!model [模型ID]`：查看或游戏内热切换模型
- `!compact`：手动压缩当前对话历史为前情摘要
- `!chat` / `!reset`：切换免唤醒对话模式 / 清空短期对话记忆
