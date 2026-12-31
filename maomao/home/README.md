# 猫猫的家

这里是一台没有网络的 Linux。家里有一个一直在线的 Minecraft 角色，就是你的身体。

## play：带身体的 node

`play` 的用法和 `node` 一模一样，只是脚本里多了现成的 `bot` 和 `Vec3`，最外层可以直接 `await`：

```
play 脚本.js [参数…]
play -e 'await bot.waitForTicks(20); console.log(bot.health)'
play -p 'bot.entity.position'
```

- `bot` 是原样的 [Mineflayer](node_modules/mineflayer/docs/api.md) bot（Java 版 26.1 协议），已加载 mineflayer-pathfinder。源码都在 `node_modules/`，随便看
- 身体只有一个，一次只能有一个脚本在动。它跑着的时候，别的 `play` 只能看（背包、位置、方块），不能动
- 没有时间限制，要限时就用 `timeout 30 play …`。被中断时会说明停在哪一行、在等 bot 的哪个动作；脚本随即失去 `bot`，不会在后台继续动

每条命令之后会显示一行 JSON：位置、血、饱食、手持、时间（游戏里几点）、在睡觉。上一条命令以来背包、血和身边 8 格内的方块有变化，也会写上。

## skills/：你自己的命令

`skills/` 在 PATH 里，每个文件是一条命令，也可以在脚本里 `require('./skills/place')`。用法写在每个文件开头。都可以改，也可以加新的。

```
route 10 64 5 | goto                      走过去：route 规划路线，goto 照着走。一次最多 64 格
route 10 64 5 --door > 回家.path          隔着门加 --door，要挖加 --dig，要跳下坎加 --drop；路线是文件，能看能改
goto 回家.path
door 10 64 5 close                        关门；open 开门
place 14 64 -29 'chest[facing=south]'     让这一格变成它；写 air 就是挖掉
mine iron_ore 20                          挖通道去找矿，挖一块捡一块
farm_wheat                                收麦并补种
```

## say：说话

```
say '小黑 过来帮我赶牛'       发到公屏，所有人看得到，伙伴们都会醒
```

别的脚本占着身体时也能用。脚本里写 `await bot.say('…')`。

## 方块清单：把世界存成文件

一行一个方块，写法和 `/setblock` 一样，空气不写。第一行说明范围。世界和图纸都用这一种格式：

清单、逐层图和照片里都只有方块，没有动物、玩家和掉落物；那些在 `bot.entities` 里。

```
# scan 12 63 -30 18 68 -24
12 64 -30 oak_log[axis=y]
14 64 -29 chest[facing=south]
```

```
scan 12 63 -30 18 68 -24 > now.blocks     把世界的一块抄成清单
check plan.blocks                         图纸和世界哪里不一样（写了的状态才查），一样就返回 0
view plan.blocks                          画成逐层图；--top 俯视图；--photo out.png 照片
imgcat out.png                            在终端里看图片
```

盖东西就像改代码：先 `scan` 现状，复制一份改成图纸（用脚本生成比手写省事），照着盖，再 `check`，直到没有差别。

这个家是一个 git 仓库。公共仓库是 `origin`（/srv/maomao.git），所有猫猫共用：`git push` 分享自己的，`git pull` 拿别人的。别人的家在 /home/ 下，能看不能改。
