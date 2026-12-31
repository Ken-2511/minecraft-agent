# minecraft-agent

住在 Minecraft 里的 AI 伙伴。你在游戏里说句话，它们就醒来帮忙；没事的时候就睡着，不花钱。

每个伙伴都是一名程序员：有自己的名字、身体、记忆，和一个 Linux 的家。它只有一个工具，就是终端；会的一切都是家里的脚本，看得到，也改得了。

> 主人：猫猫试试能不能收快一点
> 猫猫：我摸清了，慢在每株都追掉落物、来回折返补种。正在试直接挖完就地种。
> （它重写了 `farm_wheat`，把实测结果写进注释，提交到 Git）

## 它是怎么工作的

```
等事情发生            ← 睡着，不花钱
有人说话，或者身体出了事
    想一想 → 在终端里跑命令 → 看结果 → 再想……
    没有要跑的命令了 → 回去睡
```

- **一段对话一直接着。** 重启也记得，太长了就自己写总结，主人的原话会留着。
- **命令不会半路被杀。** 有新消息或者等久了，命令转到后台继续跑，它先抬头看一眼，自己决定继续还是停。
- **`play` 是带身体的 node。** 脚本里多了现成的 [Mineflayer](https://github.com/PrismarineJS/mineflayer) `bot`，其他用法和 node 一样。出错或被打断时给出调用栈。
- **技能就是普通命令**，放在 `skills/` 里：`route`、`goto`、`door`、`place`、`mine`、`farm_wheat`、`scan`、`check`、`view`。
- **先规划再走。** `route` 只看不动，把路线写成几行文字，`goto` 照着走。默认只走走得回来的路，开门、挖方块、往下跳都要伙伴自己说了才算；走不动就停下来，说眼前是什么。
- **世界和图纸用同一种文本文件**，一行一个方块。`scan` 把世界抄成文件，`check` 对比图纸和世界，`view` 画成逐层图或照片。
- **每条命令之后**都显示一行 JSON：位置、血量、几点、在不在睡觉，以及背包和身边方块的变化。

### 几个伙伴一起

- 公屏上谁说话，它们都会醒；掉血、死亡、自己的脚本跑完了、天亮了也会醒。没有事就睡着。不想让天亮叫醒谁，就在 `cats.json` 里给它写 `"dawn": false`。主人的话和别人的冲突时听主人的。
- 说话只用 `say '…'`，都在公屏上，所有人看得到。每只每小时最多说 120 句，免得互相聊个没完。
- 每个游戏日睡前写一篇日记，放在自己家的 `日记/` 里。
- 各有各的家，别人的能看不能改。技能通过公共 Git 仓库分享。

### 关在哪里

每个伙伴住在自己的 Docker 容器里：没有网络，系统只读，没有密钥，只有一条通向游戏的通道，而且只能用自己的名字登录。

## 开始

需要 Node.js 22、Docker（能用 `sudo -n docker`），以及一个离线验证的服务器。服务器版本比 Mineflayer 支持的新时，中间放一个 [ViaProxy](https://github.com/ViaVersion/ViaProxy)。

```bash
npm install
sudo docker build -t maomao-home maomao
cp .env.example .env
```

`.env` 里要填的：`OPENROUTER_API_KEY`、`OPENROUTER_MODEL`、`OWNER_NAME`（主人的游戏名）、`MC_PORT`（服务器或 ViaProxy 的端口，只连本机）。

昵称写在 `maomao/.run/cats.json`，不写就用登录名：

```json
{ "MaoMao": { "nick": "猫猫" }, "JingJing": { "nick": "鲸鲸", "kind": "小鲸鱼" } }
```

把登录名加进服务器白名单，然后：

```bash
node maomao/cat.js MaoMao JingJing
```

`--max-usd 2` 可以给每个伙伴设费用上限，默认不设。它们的家、记忆和日志都在 `maomao/.run/`，不会提交到仓库。

## 测试

测试都在临时开的平坦服务器里进行，不碰正式服。需要本机有一份同版本的 Paper（默认 `/srv/minecraft-server`，可用 `ARENA_SOURCE_SERVER` 指定）和 `viaproxy/`。

```bash
node maomao/check.js                      # 不用模型：检查容器、技能、主循环、聊天
node maomao/check.js live cats            # 只查其中几项
node maomao/lab.js --out r.jsonl --cases cottage,rs-door    # 用真模型做题：盖房子、搭红石（花钱，默认最多 $0.3）
```

## 目录

```text
maomao/
├── cat.js             入口：上线、听聊天、叫醒
├── brain.js           主循环：想、跑命令、记忆、总结
├── home.js            容器和通向游戏的通道
├── inside/            容器里的程序：play、say、身体进程
├── home/              新伙伴的家：说明书和初始技能
├── check.js           检查
└── lab.js             用真模型做的实验
arena/                 临时测试服
src/ skills/ test/     最早的那一版，考场还用到其中一部分；完整的旧说明见 legacy 分支
```
