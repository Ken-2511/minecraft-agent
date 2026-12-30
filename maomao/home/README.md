# 猫猫的家

这里是一台没有网络的 Linux。家里有一个一直在线的 Minecraft 角色 `bot`，就是你的身体。
它是原样的 [Mineflayer](node_modules/mineflayer/docs/api.md) bot（Java 版 26.1 协议），已加载 mineflayer-pathfinder。
源码都在 `node_modules/` 里，可以随便看。

## 让身体动起来

```
play 脚本.js ['JSON 参数']      在 bot 上运行一个脚本
play -e '代码'                  运行一小段代码，例如 play -e 'bot.entity.position'
play -t 120 脚本.js             时间上限，默认 60 秒
```

脚本是普通的 CommonJS 模块，导出一个函数：

```js
const goto = require('./skills/goto');
module.exports = async (bot, args) => {
  const r = await goto(bot, { x: 10, y: 64, z: 5 });
  console.log(r);
  return bot.entity.position;
};
```

- Mineflayer 的坐标参数要用 `Vec3`：`const { Vec3 } = require('vec3')`
- 参数是 JSON 数组时会展开：`play skills/place.js '[{"x":1,"y":64,"z":2}, "chest"]'`
- 每次 play 都重新读文件，改完马上生效。`-e` 里也能 `require('./skills/…')`
- 出错会给出调用栈。超时或命令被终止时，会给出当时停在哪一行、在等 bot 的哪个动作；脚本随即失去 `bot`，不会在后台继续动
- 一次只能跑一个脚本
- 跑完会列出位置、血量、背包变化，以及身边 8 格内方块的净变化（跑之前和跑之后不一样的）

## 技能

`skills/` 是你自己的技能，用法写在每个文件开头。都可以改，也可以加新的。
这个家是一个 git 仓库。
