# minecraft-agent

一个轻量、简洁的 Minecraft AI 生存搭子，基于 **Mineflayer** + **CodeAct 沙箱架构**。

除了内置常见生存动作（移动、挖矿、合成、盖房、箱子、熔炉、钓鱼、打猎、引动物），Agent 遇到新需求时可以直接在隔离的 JS 沙箱中**现场编写并运行代码**，把验证通过的脚本自动沉淀到 `skills/` 目录下持续复用。

## 项目结构

```text
.
├── src/
│   ├── bot.js            # 入口：连接服务器、公屏聊天监听、! 快捷指令
│   ├── gemini.js         # 大脑：多轮工具调用、环境摘要、CodeAct 闭环
│   ├── sandbox.js        # 权限隔离沙箱（Node vm）+ 后台长期任务 + 技能读写
│   ├── controller.js     # 总控：安全寻路、状态感知、持久化小本本
│   ├── aliases.js        # 中英文方块 / 物品 / 生物别名词典
│   └── modules/          # 基础动作模块
│       ├── navigation.js # 移动、跟随、地标管理
│       ├── gathering.js  # 挖掘、拾取掉落物、合成、插火把
│       ├── building.js   # 方块放置与简易庇护所
│       ├── storage.js    # 物品给予、箱子、熔炉、吃睡
│       └── mobs.js       # 战斗、护卫、钓鱼、打猎、诱饵引动物
├── skills/               # Agent 探索并自动沉淀的可复用 JS 技能脚本
│   ├── find_nearest_water.js
│   ├── gather_wheat_seeds.js
│   ├── farm_wheat_near_water.js
│   └── guard_wheat_farm.js
├── package.json
└── .env.example
```

## 核心特性

- **CodeAct 自写技能**：遇到内置工具未覆盖的需求（如 9×9 水润种麦、长期挂机守田），Agent 直接写 JS 在沙箱中执行，报错自动修正，成功后保存为 `skills/*.js`。
- **轻量权限隔离沙箱**：Agent 生成的代码运行在受控 `vm` 上下文中，屏蔽 `fs` / `process` / `require` / `fetch` 等系统能力，只通过白名单 `api.*` 与游戏交互。
- **后台挂机不阻塞聊天**：`// @longRunning true` 技能在后台本地循环运行（零额外 API 费用），期间依然可以正常聊天和询问进度，发 `!stop` 或派新任务随时打断。
- **自动周围感知 & 小本本**：每次对话自动附带昼夜、天气、周围设施/生物摘要及持久化笔记，减少无效探索。

## 快速开始

1. 安装依赖（需要 Node.js 18+）：

```bash
npm install
```

2. 复制配置模板并填入你的 API Key 与游戏 ID：

```bash
cp .env.example .env
```

3. 启动（支持离线验证的本地或私服；若服务器版本高于 Mineflayer 原生支持版本，可配合本地 ViaProxy 桥接）：

```bash
node src/bot.js
```

## 游戏内快捷指令

- `!help`：查看全部快捷指令
- `!stop`：立刻停止当前动作或后台任务
- `!status` / `!inv`：查看血量、饱食度、后台任务进度与背包
- `!skills` / `!run <技能名> [key=val]` / `!forget <技能名>`：管理与运行自定义技能
- `!places` / `!save <地名>` / `!go <地名>`：地标记忆与导航
- `!notes` / `!notes <内容>` / `!notes del <序号或关键词>`：持久化小本本
- `!chat` / `!reset`：切换免唤醒对话模式 / 清空短期对话记忆
