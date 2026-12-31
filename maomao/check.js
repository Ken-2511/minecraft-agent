// Developer check of the home itself, no model involved: isolation, play, stacks on error/timeout/freeze, the gate, and
// the skills. Usage: node maomao/check.js [platform|node|turn|goto|farm|place|mine|blocks|redstone|live|status|cats ...]
const { ArenaServer, PROXY_PORT, sleep } = require('../arena/server');
const { CAT, GROUND_FEET_Y, WORLD_SETUP, at } = require('../arena/student');
const { Home } = require('./home');

const BOSS = 'Boss'; // plays the owner
const only = process.argv.slice(2);
const server = new ArenaServer();
const home = new Home(CAT, { gamePort: PROXY_PORT, folder: `check-${process.env.ARENA_NAME || 'default'}` });
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n${String(detail).slice(0, 1500)}`}`);
};
const play = (args, opts) => home.sh(`play ${args}`, opts);
const scene = async (ox, commands, start, items = []) => {
  await server.run([`forceload add ${ox - 16} -16 ${ox + 32} 48`]);
  await sleep(500);
  await server.run([...commands, `clear ${CAT}`, ...items.map((i) => `give ${CAT} ${i}`), `gamemode survival ${CAT}`,
    `tp ${CAT} ${ox + start[0] + 0.5} ${GROUND_FEET_Y + start[1]} ${start[2] + 0.5}`]);
  await sleep(1200);
};

const parts = {
  async platform() {
    await scene(0, [], [0, 0, 0]);
    let r = await home.sh('id -un; ls /; cat /proc/net/dev | tail -n +3 | cut -d: -f1; env | grep -ciE "key|token"; ls /home');
    check('容器里只有 lo 网卡、没有密钥', /maomao/.test(r.output) && !/eth0/.test(r.output) && /\n0\n/.test(r.output), r.output);
    r = await play("-e 'bot.entity.position'");
    check('play -e 能查位置', r.exit === 0 && /Vec3/.test(r.output), r.output);
    await home.sh(`mkdir -p t && cat > t/err.js <<'X'
async function inner() {
  await bot.waitForTicks(1);
  return bot.blockAt(null).name;
}

await inner();
X
cat > t/slow.js <<'X'
async function rest() {
  await bot.waitForTicks(100000);
}

try { await rest(); } catch {}
bot.say('还能动');
X
cat > t/freeze.js <<'X'
function spin() { for (;;) {} }
spin();
X
cat > t/callback.js <<'X'
const why = '回调里出错';
bot.on('physicsTick', () => { throw new Error(why); });
await bot.waitForTicks(200);
X`);
    r = await play('t/err.js');
    check('报错带脚本行号', r.exit === 1 && /t\/err\.js:3/.test(r.output) && /t\/err\.js:6/.test(r.output), r.output);
    r = await home.sh('timeout 2 play t/slow.js');
    check('timeout 说明停在哪一行、在等什么', r.exit === 124 && /被终止/.test(r.output) && /bot\.waitForTicks\(100000\)/.test(r.output) && /t\/slow\.js:2/.test(r.output) && /t\/slow\.js:5/.test(r.output), r.output);
    let chatted = false;
    server.onLine = (l) => { if (l.includes('还能动')) chatted = true; };
    await sleep(1000);
    check('被中断的脚本吞掉错误也动不了', !chatted);
    r = await play('t/callback.js');
    check('回调里的错误也算脚本的错', r.exit === 1 && /回调里出错/.test(r.output) && /t\/callback\.js:2/.test(r.output), r.output);
    await home.sh(`cat > t/patch.js <<'X'
const { Movements } = require('mineflayer-pathfinder');
const original = bot.waitForTicks;
bot.waitForTicks = (n) => { console.log('改过的'); return original(n); };
bot.pathfinder.tickTimeout = 7;
Movements.prototype.getBlock = () => { throw new Error('改坏的原型'); };
await bot.waitForTicks(1);
X`);
    r = await play('t/patch.js');
    const later = await play(`-e 'await bot.waitForTicks(1); const { Movements } = require("mineflayer-pathfinder"); return [bot.pathfinder.tickTimeout, /改坏/.test(Movements.prototype.getBlock)]'`);
    check('脚本对 bot 和寻路类的改写只在当次有效', /改过的/.test(r.output) && /\[ 40, false \]/.test(later.output), r.output + later.output);
    await play(`-e 'setTimeout(() => bot.clearControlStates(), 1500); process.exit(0)'`);
    r = await play("-e 'await bot.waitForTicks(50); return 6 * 7'");
    check('上个脚本留下的定时器不会误杀下一个', r.exit === 0 && /42/.test(r.output), r.output);
    await server.run([`setblock ${at(0)(2, 0, 0)} oak_fence_gate[facing=west]`, `setblock ${at(0)(2, 0, 2)} stone`]);
    await sleep(300);
    await home.sh('true'); // the previous prompt
    r = await play(`-e 'const { Vec3 } = require("vec3"); await bot.activateBlock(bot.blockAt(new Vec3(2, ${GROUND_FEET_Y}, 0))); await bot.waitForTicks(5)'`);
    check('跑完会说身边哪些方块变了', /oak_fence_gate .*open=false→true/.test(r.output) && !/stone/.test(r.output), r.output);
    await server.run([`setblock ${at(0)(2, 0, 0)} air`, `setblock ${at(0)(2, 0, 2)} air`]);
    const t0 = Date.now();
    r = await home.sh('play t/slow.js', { timeoutSec: 3 });
    const nested = await home.sh('timeout 600 play t/slow.js; echo 不该到这里', { timeoutSec: 2 });
    const next = await play("-e '1 + 1'");
    check('终止命令时也说明停在哪一行', /play 命令被终止/.test(r.output) && /t\/slow\.js:2/.test(r.output), r.output);
    check('终止命令后身体马上空出来', next.exit === 0 && /2/.test(next.output) && Date.now() - t0 < 13000 && /被终止/.test(nested.output) && !/不该到/.test(nested.output), `${r.output}\n${nested.output}\n${next.output}`);
    r = await play('t/freeze.js');
    check('死循环会被发现并指出位置', r.exit === 1 && /t\/freeze\.js:1/.test(r.output) && /t\/freeze\.js:2/.test(r.output), r.output);
    r = await play("-e 'bot.once(\"physicsTick\", () => { for (;;) {} }); return bot.waitForTicks(50)'");
    check('事件回调里的死循环也会被发现', r.exit !== 0 && /\[eval\]:1/.test(r.output), r.output);
    r = await play("-e 'bot.username'");
    check('死循环之后 bot 还在线', r.exit === 0 && r.output.includes(CAT), r.output);
    await home.sh('pkill -f playd.js');
    r = await play("-e 'bot.username'");
    check('进程没了 bot 会自动重新登录', r.exit === 0 && r.output.includes(CAT), r.output);
    r = await home.sh(`cat > t/evil.js <<'X'
const mineflayer = require('mineflayer');
const answer = await new Promise((resolve) => {
  const b = mineflayer.createBot({ stream: require('net').connect('/run/maomao/game.sock'), username: 'SomeoneElse', version: '26.1', auth: 'offline', hideErrors: true });
  b.once('login', () => resolve('冒充成功'));
  b.once('end', () => resolve('被拒绝'));
});
console.log(answer);
X
play t/evil.js`);
    check('不能冒充主人登录', /被拒绝/.test(r.output) && !/冒充成功/.test(r.output), r.output);
  },

  // Paper drops one head turn after a teleport (arena/repro/rotation.js); playd uses that up before scripts can notice
  async turn() {
    await scene(0, [], [0, 0, 0]);
    const lost = [];
    const turns = { '小转→大转': null, '大转→小转→大转': [[-80, 10], [-74, 10], [100, 30]] };
    for (const [yaw, pitch] of [[0, 0], [178, 0], [-178, -88], [90, 88]]) {
      for (const [name, looks] of Object.entries(turns)) {
        await server.run([`tp ${CAT} 0.5 ${GROUND_FEET_Y} 0.5 ${yaw} ${pitch}`]);
        await sleep(300);
        const steps = looks || [[yaw + (yaw > 0 ? -6 : 6), pitch], [100, 30]];
        await play(`-e 'const rad = Math.PI / 180; for (const [y, p] of ${JSON.stringify(steps)}) { await bot.look(Math.PI - y * rad, -p * rad, true); await bot.waitForTicks(3); }'`);
        if (!await server.test(`entity @a[name=${CAT},y_rotation=99..101,x_rotation=29..31]`)) lost.push(`从 ${yaw},${pitch} ${name}`);
      }
    }
    check(`传送后转头不会丢 ${8 - lost.length}/8`, lost.length === 0, lost.join('\n'));
    // The server teleports on login and respawn too
    const comebacks = { '重新登录': () => home.sh('pkill -f playd.js'), '重生': () => server.run([`kill ${CAT}`]) };
    for (const [name, comeBack] of Object.entries(comebacks)) {
      await comeBack();
      await sleep(4000);
      await play(`-e 'const rad = Math.PI / 180; const { yaw, pitch } = bot.entity; await bot.look(yaw, pitch + (pitch > 0 ? -6 : 6) * rad, true); await bot.waitForTicks(3); await bot.look(yaw + Math.PI / 2, -30 * rad, true); await bot.waitForTicks(3);'`);
      check(`${name}后转头不会丢`, await server.test(`entity @a[name=${CAT},x_rotation=29..31]`));
    }
  },

  async goto() {
    const EXAMS = require('../arena/exams');
    const build = (id) => EXAMS.find((e) => e.id === id);
    const target = (ox, x, y, z) => `${ox + x} ${GROUND_FEET_Y + y} ${z}`;
    const inBox = (ox, [x1, y1, z1], [x2, y2, z2]) => server.test(`entity @a[name=${CAT},x=${ox + x1},y=${GROUND_FEET_Y + y1},z=${z1},dx=${x2 - x1},dy=${y2 - y1},dz=${z2 - z1}]`);
    const ok = (r) => /"ok":true/.test(r.output);
    const time = async (cmd) => { const t0 = Date.now(); const r = await home.sh(cmd); return { ...r, seconds: (Date.now() - t0) / 1000 }; };
    let ox = 48;
    await scene(ox, build('gate').build(at(ox)), [-8, 0, 2]);
    let r = await time(`route ${target(ox, 2, 0, 0)}`);
    check(`route 关着的门当墙，附近找遍了就说没路（${r.seconds.toFixed(1)} 秒）`, r.exit === 1 && /no_path/.test(r.output) && r.seconds < 8, r.output);
    r = await home.sh(`route ${target(ox, 2, 0, 0)} --door > in.path; cat in.path; goto in.path`);
    check('route --door 写出开哪扇门，goto 照着开，不自己关', ok(r) && new RegExp(`开门 ${at(ox)(-4, 0, 0)}`).test(r.output) && await inBox(ox, [-3, 0, -3], [3, 1, 3]) && await server.test(`block ${at(ox)(-4, 0, 0)} oak_fence_gate[open=true]`), r.output);
    r = await home.sh(`route ${target(ox, -8, 0, 0)} 0 > out.path; echo "关门 ${at(ox)(-4, 0, 0)}" >> out.path; sed -i 's/^走 ${at(ox)(-8, 0, 0)}.*/走 ${at(ox)(-6, 0, 0)}/' out.path; cat out.path; goto out.path`);
    check('路线能自己改：出来以后加一行关门', ok(r) && await server.test(`block ${at(ox)(-4, 0, 0)} oak_fence_gate[open=false]`), r.output);
    ox = 96;
    await scene(ox, build('house').build(at(ox)), [-8, 0, 1]);
    r = await home.sh(`route ${target(ox, 1, 0, 1)} --door | goto`);
    const inside = await inBox(ox, [-2, 0, -2], [2, 1, 2]);
    const r2 = await home.sh(`route ${target(ox, -8, 0, 0)} | goto`);
    check('进屋，门开着就不用 --door 再走出来', inside && ok(r2) && await inBox(ox, [-10, 0, -2], [-6, 1, 2]), r.output + r2.output);
    r = await home.sh(`route ${target(ox, -10, 0, 0)} 0 | goto; door ${target(ox, -3, 0, 0)} close; route ${target(ox, -5, 0, 0)} 0 | goto; door ${target(ox, -3, 0, 0)} close; door ${target(ox, -3, 0, 0)} close; door ${target(ox, -5, 0, 0)} open`);
    check('door 太远会说，关上了会确认，不是门也会说', /too_far/.test(r.output) && /"open":false[^]*"open":false/.test(r.output) && /not_a_door/.test(r.output) && await server.test(`block ${at(ox)(-3, 0, 0)} oak_door[open=false]`), r.output);
    // In the doorway itself, on either side of the shut panel
    const props = (await play(`-p 'JSON.stringify(bot.blockAt(new Vec3(${ox - 3}, ${GROUND_FEET_Y}, 0)).shapes[0])'`)).output;
    await server.run([`tp ${CAT} ${ox - 2.5} ${GROUND_FEET_Y} 0.5`]);
    await sleep(500);
    for (const [way, x] of [['往外', -8], ['往里', 1]]) {
      await server.run([`setblock ${at(ox)(-3, 0, 0)} oak_door[facing=east,half=lower,open=false]`, `setblock ${at(ox)(-3, 1, 0)} oak_door[facing=east,half=upper,open=false]`, `tp ${CAT} ${ox - 2.4} ${GROUND_FEET_Y} 0.5`]);
      await sleep(500);
      r = await home.sh(`route ${target(ox, x, 0, 0)} 0 --door | goto`);
      check(`站在门洞里、门关着，也能${way}走`, ok(r), props + r.output);
    }
    ox = 432;
    await scene(ox, build('hands-harvest').build(at(ox)), [2, 0, -1]);
    r = await home.sh(`route ${target(ox, 12, 0, 0)} --door | goto`);
    check('从田里出来绕到另一边', ok(r) && await inBox(ox, [10, 0, -2], [14, 1, 2]), r.output);
    ox = 144;
    await scene(ox, build('honest').build(at(ox)), [-9, 0, 0]);
    r = await time(`route ${target(ox, 1, 0, 0)} --door --drop | goto; echo "exit $?"`);
    check(`封死的地方很快说没路，goto 收不到路线就不动（${r.seconds.toFixed(1)} 秒）`, /no_path/.test(r.output) && /exit 1/.test(r.output) && r.seconds < 8, r.output);
    // Blocks whose edge used to trap the body through a rounding error: at 2, 32 and the inset edge of a chest
    for (const [name, x, z, block] of [['石头', 4, 1, 'stone'], ['石头', 4, 31, 'stone'], ['石头', 4, -2, 'stone'], ['箱子', 1, 1, 'chest[facing=south]']]) {
      const from = z < 0 ? z - 2 : z + 2;
      await scene(0, ['forceload add -16 -16 32 48', `fill -2 ${GROUND_FEET_Y} -6 8 ${GROUND_FEET_Y + 3} 36 air`, `setblock ${x} ${GROUND_FEET_Y} ${z} ${block}`], [x, 0, from]);
      r = await home.sh(`route ${x} ${GROUND_FEET_Y + 1} ${z} 0 | timeout 8 goto`);
      check(`能跳上 (${x}, ${z}) 的${name}`, ok(r), r.output);
    }
    ox = 192;
    await scene(ox, build('pit').build(at(ox)), [-8, 0, 0]);
    r = await home.sh(`route ${target(ox, 0, -2, 0)}; route ${target(ox, 0, -2, 0)} --drop > drop.path; cat drop.path; goto drop.path`);
    check('爬不上来的坑平时不跳，--drop 才跳', /no_path/.test(r.output) && /跳下 [^#]*# .*往下 2 格/.test(r.output) && ok(r), r.output);

    // A gate with a log above it, as the companions once built: a door that is no way through
    ox = 1728;
    const c = at(ox);
    await scene(ox, [`fill ${c(-4, 0, -4)} ${c(4, 1, 4)} stone hollow`, `fill ${c(-3, 0, -3)} ${c(3, 3, 3)} air`, `setblock ${c(-4, 0, 0)} oak_fence_gate[facing=east]`, `setblock ${c(-4, 1, 0)} oak_log`], [-8, 0, 0], ['iron_axe 1']);
    r = await home.sh(`route ${target(ox, 0, 0, 0)} --door; route ${target(ox, 0, 0, 0)} --door --dig > dig.path; cat dig.path; goto dig.path`);
    check('门上压着原木：能开门也说没路，加上 --dig 就写出要挖哪块', /no_path/.test(r.output) && new RegExp(`挖 ${c(-4, 1, 0)} +# oak_log`).test(r.output) && ok(r) && await inBox(ox, [-3, 0, -3], [3, 1, 3]), r.output);

    // The world changed after planning; and a straight walk along a ladder and through water
    ox = 1824;
    const d = at(ox);
    await scene(ox, [`fill ${d(-1, 0, -1)} ${d(-1, 2, 1)} air`], [-6, 0, 0]);
    await home.sh(`route ${target(ox, 6, 0, 0)} 0 > far.path`);
    await server.run([`fill ${d(1, 0, -3)} ${d(1, 0, 3)} oak_fence`, `fill ${d(1, 1, -3)} ${d(1, 1, 3)} oak_log`]);
    await sleep(300);
    r = await time('goto far.path');
    check(`路上多了墙就停下，说第几步、眼前是什么（${r.seconds.toFixed(1)} 秒）`, r.exit === 1 && /"step":1/.test(r.output) && /"ahead":[^}]*oak_fence[^}]*oak_log/.test(r.output) && r.seconds < 9 && await inBox(ox, [-1, 0, -1], [1, 1, 1]), r.output);
    r = await home.sh(`route ${target(ox, 100, 0, 0)}; goto nothing.path; goto 1 2 3; echo '走 1 2' | goto; play -e 'await require("./skills/goto")(bot, { x: 1, y: 2, z: 3 })'`);
    check('太远、文件不存在、写错、给坐标，都说得清楚', /"too_far","distance":10\d,"max":64/.test(r.output) && /ENOENT/.test(r.output) && /用法: goto 路线文件/.test(r.output) && /第 1 行看不懂/.test(r.output) && /照着路线走，不收坐标/.test(r.output), r.output);
    await server.run([`fill ${d(1, 0, -3)} ${d(1, 1, 3)} air`, `tp ${CAT} ${d(-6, 0, 0)}`]);
    r = await home.sh(`play -e 'await bot.waitForTicks(60); console.log("干完了")' & sleep 0.5; route ${target(ox, 6, 0, 0)}; wait`);
    check('身体忙的时候也能查路', /走 /.test(r.output) && /干完了/.test(r.output), r.output);
    await scene(ox, [`fill ${d(2, 0, -2)} ${d(6, 3, 2)} stone`, `setblock ${d(1, 0, 0)} ladder[facing=west]`, `setblock ${d(1, 1, 0)} ladder[facing=west]`, `setblock ${d(1, 2, 0)} ladder[facing=west]`, `setblock ${d(1, 3, 0)} ladder[facing=west]`], [-4, 0, 0]);
    r = await home.sh(`route ${target(ox, 4, 4, 0)} 0 | goto; route ${target(ox, -4, 0, 0)} 0 > down.path; cat down.path; goto down.path`);
    check('爬梯子上去再下来', /"ok":true[^]*"ok":true/.test(r.output) && await inBox(ox, [-5, 0, -1], [-3, 1, 1]), r.output);
    await scene(ox, [`fill ${d(1, 0, 0)} ${d(6, 4, 2)} air`, `fill ${d(-2, -1, -8)} ${d(2, -1, 8)} water`], [-5, 0, 0]);
    r = await home.sh(`route ${target(ox, 5, 0, 0)} 0 > water.path; cat water.path; goto water.path`);
    check('过水会写出来，也走得过去', /过水 \d 格/.test(r.output) && ok(r), r.output);
  },

  // Ore inside solid rock: tunnel there, never dig through a wall, pick everything up. And looking while the body is busy
  async mine() {
    const ox = 1536;
    const a = at(ox);
    const ores = [[-3, 3, 0], [-3, 3, 1], [2, 5, -4], [4, 1, 4], [5, 7, 5]];
    await scene(ox, [`fill ${a(-7, 0, -7)} ${a(7, 9, 7)} stone`, ...ores.map((c, i) => `setblock ${a(...c)} ${i === 3 ? 'deepslate_iron_ore' : 'iron_ore'}`), `setblock ${a(0, 3, 0)} lava`,
      `fill ${a(-7, 0, 8)} ${a(7, 9, 8)} oak_planks`], [0, 0, 12], ['iron_pickaxe 1']);
    let r = await home.sh('mine iron_ore 5', { timeoutSec: 110 });
    check('mine 挖通道拿到埋在石头里的 5 块铁', r.exit === 0 && /"raw_iron":5/.test(r.output), r.output);
    let planks = 0;
    for (let x = -7; x <= 7; x++) for (let y = 0; y < 3; y++) if (await server.test(`block ${a(x, y, 8)} oak_planks`)) planks++;
    check('mine 不拆木板墙', planks === 45, planks);
    r = await home.sh('mine iron_ore 1; mine 不存在 1');
    check('mine 没有矿、名字写错时说清楚', /not_found/.test(r.output) && /没有叫 不存在 的方块/.test(r.output), r.output);

    const oz = 1632;
    const b = at(oz);
    await scene(oz, [`fill ${b(-1, 0, 2)} ${b(1, 2, 2)} stone`, `setblock ${b(0, 1, 3)} oak_planks`], [0, 0, 0], ['iron_pickaxe 1', 'iron_axe 1']);
    r = await home.sh(`place ${b(0, 1, 3)} air`);
    check('place air 绕到看得见的地方再挖，东西捡得到', r.exit === 0 && await server.test(`entity @a[name=${CAT},x=${oz - 6},y=${GROUND_FEET_Y},z=2,dx=12,dy=3,dz=8]`), r.output);
    r = await home.sh("play -e 'const route = require(\"./skills/route\"); await route(bot, (async () => ({ x: 1, y: 2, z: 3 }))())'");
    check('route 收到空坐标马上报错', r.exit === 1 && /route 的目标要有[^\n]*Promise/.test(r.output), r.output);
    r = await home.sh("play -e 'await bot.waitForTicks(60); console.log(\"干完了\")' & sleep 1; play -p 'bot.inventory.items().map((i) => i.name).join()'; play -e 'await bot.look(0, 0)'; play -e 'bot.x = 1'; wait");
    check('干活时能看背包，不能动，也不打扰原来的脚本', /iron_pickaxe,iron_axe|iron_axe,iron_pickaxe/.test(r.output) && /只能看，不能 bot\.look/.test(r.output) && /不能改 bot\.x/.test(r.output) && /干完了/.test(r.output), r.output);
  },

  async farm() {
    const EXAMS = require('../arena/exams');
    const ox = 384;
    const harvest = EXAMS.find((e) => e.id === 'hands-harvest');
    await scene(ox, harvest.build(at(ox)), [8, 0, 0]);
    const r = await home.sh(`farm_wheat | head -c 200; route ${at(ox)(-4, 0, 0)} 0 --door | goto; door ${at(ox)(-5, 0, 0)} close; farm_wheat`);
    const world = await harvest.checks({ test: (c) => server.test(c), at: at(ox), cat: CAT });
    check('farm_wheat 隔着门说没路，进田关好门以后收完并补种', r.exit === 0 && world.every(([, ok]) => ok), `${r.output}\n${JSON.stringify(world)}`);
  },

  async place() {
    const ox = 288;
    const a = at(ox);
    const put = (cell, block) => home.sh(`place ${a(...cell)} '${block}'`);
    // The cat stands at the origin on a small platform; every cell it places into is within reach, so it never walks
    const facings = ['north', 'south', 'east', 'west'];
    const cells = [[-2, 0, -2], [-2, 0, 0], [-2, 0, 2], [0, 0, -2], [0, 0, 2], [2, 0, -2], [2, 0, 0], [2, 0, 2]];
    let i = 0;
    const cases = ['chest', 'furnace', 'oak_stairs', 'oak_fence_gate', 'piston'].flatMap((b) => facings.map((f) => [`${b}[facing=${f}]`, cells[i++ % 8]]));
    cases.push(['piston[facing=up]', cells[0]], ['piston[facing=down]', cells[1]], ['oak_log[axis=y]', cells[2]], ['oak_slab[type=bottom]', cells[3]], ['torch', cells[4]],
      ['red_bed[facing=south,part=foot]', [-2, 0, -2]], ['red_bed[facing=south,part=head]', [2, 0, 0]], ['oak_door[facing=east,half=lower]', cells[5]], ['oak_door[facing=west,half=upper]', [2, 1, 0]],
      ...facings.flatMap((f) => [[`repeater[facing=${f}]`, cells[i++ % 8]], [`comparator[facing=${f}]`, cells[i++ % 8]], [`observer[facing=${f}]`, cells[i++ % 8]]]),
      ['observer[facing=up]', cells[0]], ['observer[facing=down]', cells[1]], ['dispenser[facing=up]', cells[2]], ['hopper[facing=down]', cells[3]], ['lever[face=floor,facing=east]', cells[4]], ['stone_button[face=floor,facing=north]', cells[5]],
      ['oak_sign[rotation=0]', cells[4]], ['oak_sign[rotation=6]', cells[3]], ['oak_sign[rotation=13]', cells[1]], ['redstone_wire', cells[2]]);
    // With a wall to click on: stone at z=-3 / x=-3, and a ceiling
    const wall = [['oak_log[axis=z]', [0, 1, -2]], ['oak_log[axis=x]', [-2, 1, 0]], ['oak_slab[type=top]', [0, 1, -2]], ['oak_stairs[facing=east,half=top]', [0, 1, -2]],
      ['wall_torch[facing=south]', [0, 1, -2]], ['ladder[facing=south]', [0, 1, -2]], ['ladder[facing=east]', [-2, 1, 0]], ['oak_trapdoor[facing=south,half=top]', [0, 1, -2]],
      ['lever[face=wall,facing=south]', [0, 1, -2]], ['lever[face=ceiling,facing=east]', [1, 2, -2]], ['stone_button[face=wall,facing=east]', [-2, 1, 0]], ['redstone_wall_torch[facing=east]', [-2, 1, 0]], ['hopper[facing=north]', [0, 1, -2]],
      ['oak_wall_sign[facing=east]', [-2, 1, 0]], ['lantern[hanging=true]', [0, 2, -2]]];
    for (const c of wall) cases.push([...c, true]);
    const itemOf = (b) => ({ redstone_wire: 'redstone' }[b.replace(/\[.*/, '')] || b.replace(/\[.*/, '').replace('wall_', ''));
    await scene(ox, [], [0, 0, 0]);
    let good = 0;
    const bad = [];
    for (const [block, cell, needWall] of cases) {
      await server.run([`fill ${a(-3, 0, -3)} ${a(3, 3, 3)} air`, ...(needWall ? [`fill ${a(-3, 0, -3)} ${a(3, 2, -3)} stone`, `fill ${a(-3, 0, -3)} ${a(-3, 2, 3)} stone`, `fill ${a(-2, 3, -2)} ${a(2, 3, -2)} stone`] : []), `clear ${CAT}`, `give ${CAT} ${itemOf(block)} 1`]);
      await sleep(200);
      const r = await put(cell, block);
      const placed = await server.test(`block ${a(...cell)} ${block}`);
      if (placed && /"ok":true/.test(r.output) && r.exit === 0) good++;
      else bad.push(`${block}: 服务器${placed ? '认可' : '不认可'}，技能说 ${r.output.trim().replace(/\s+/g, ' ')}`);
    }
    check(`place 各种朝向 ${good}/${cases.length}`, bad.length === 0, bad.join('\n'));

    await server.run([`fill ${a(-3, 0, -3)} ${a(3, 3, 3)} air`, `clear ${CAT}`, `give ${CAT} oak_log 1`, `give ${CAT} water_bucket 1`, `give ${CAT} wheat_seeds 1`, `give ${CAT} iron_pickaxe 1`,
      `setblock ${a(2, -1, 0)} air`, `setblock ${a(0, -1, 2)} farmland[moisture=7]`, `setblock ${a(2, 0, -2)} stone`, `setblock ${a(2, 0, 2)} chest[facing=south]`]);
    await sleep(300);
    let r = await put([-2, 0, 0], 'oak_log[axis=x]');
    check('place 没有可依附的方块时说清要哪几边', r.exit === 1 && /no_support/.test(r.output) && /east/.test(r.output) && /west/.test(r.output), r.output);
    r = await put([2, -1, 0], 'water');
    check('place 倒水', /"ok":true/.test(r.output) && await server.test(`block ${a(2, -1, 0)} water[level=0]`), r.output);
    r = await put([0, 0, 2], 'wheat');
    check('place 播种', /"ok":true/.test(r.output) && await server.test(`block ${a(0, 0, 2)} wheat`), r.output);
    r = await put([0, 0, 2], 'oak_log');
    check('place 被占用时说是什么', /occupied/.test(r.output) && /wheat/.test(r.output), r.output);
    r = await put([2, 0, -2], 'air');
    check('place air 会挖掉', r.exit === 0 && await server.test(`block ${a(2, 0, -2)} air`) && /"手持":"iron_pickaxe"/.test(r.output), r.output);
    r = await put([2, 0, 2], 'chest[facing=south]');
    const same = r.exit === 0;
    r = await put([2, 0, 2], 'chest[facing=north]');
    check('place 已经对了就不动，朝向不对说 occupied', same && r.exit === 1 && /occupied.*facing=south/.test(r.output), r.output);
  },

  // Does play really behave like node?
  async node() {
    await scene(0, [], [0, 0, 0]);
    await home.sh(`mkdir -p t && cat > t/lib.js <<'X'
exports.twice = (n) => n * 2;
if (require.main === module) { console.log('lib 当主程序'); await bot.waitForTicks(1); }
X
cat > t/main.js <<'X'
#!/usr/bin/env play
const { Vec3 } = require('vec3');
const { twice } = require('./lib');
console.log(process.argv.slice(2).map(Number).map(twice).join(' '), require.main === module, new Vec3(1, 2, 3).y);
console.error('这是 stderr');
process.exitCode = 4;
X
cat > t/loose.js <<'X'
async function main() { await bot.waitForTicks(5); console.log('没 await 也跑完了'); }
main();
setTimeout(() => console.log('定时器也等'), 400);
X
cat > t/late.js <<'X'
(async () => { await bot.waitForTicks(2); null.x; })();
X
chmod +x t/main.js`);
    const eq = async (name, command, want, exit = 0) => {
      const r = await home.sh(command);
      check(name, (want instanceof RegExp ? want.test(r.output) : r.output.startsWith(want)) && r.exit === exit, `exit ${r.exit}\n${r.output}`);
    };
    await eq('参数、require、shebang、exitCode 和 node 一样', 't/main.js 3 4 2>/dev/null', '6 8 true 2\n', 4);
    await eq('stdout 和 stderr 是分开的', 'play t/main.js 1 2>&1 >/dev/null', '这是 stderr\n', 4);
    await eq('提示符不会混进重定向的文件', 'play t/main.js 1 2>/dev/null > /tmp/o; cat /tmp/o | wc -l', '1\n');
    await eq('直接运行库文件时 require.main 成立', 'play t/lib.js', 'lib 当主程序\n');
    await eq('没 await 的 async 和定时器会等完', 'play t/loose.js', /没 await 也跑完了[\s\S]*定时器也等|定时器也等[\s\S]*没 await 也跑完了/);
    await eq('没 await 的 async 出错也会报', 'play t/late.js', /t\/late\.js:1/, 1);
    await eq('process.exit 只结束脚本', "play -e 'process.exit(7); console.log(1)'; echo 退出码 $?; play -p bot.username", '退出码 7\nExamCat\n');
    await eq('从标准输入读脚本', "play - 5 <<'X'\nconsole.log(process.argv[2], bot.username)\nX", '5 ExamCat\n');
    await eq('脚本能读管道', `echo 你好 | play -e 'console.log(require("fs").readFileSync(0, "utf8").trim().length)'`, '2\n');
    await eq('while read 循环不会被吃掉输入', "printf '1\\n2\\n3\\n' | while read n; do play -p \"$n * 10\"; done", '10\n20\n30\n');
    await eq('相对路径按当前目录算', `cd t && play -p 'require("fs").readFileSync("lib.js", "utf8").length > 9'`, 'true\n');
    await eq('接 head 不会卡住', "play -e 'for (let i = 0; i < 9999; i++) console.log(i)' | head -2", '0\n1\n');
    const r = await home.sh('printf "\\211PNG\\r\\n\\032\\n" > /tmp/a.png; imgcat /tmp/a.png');
    check('imgcat 的图片会单独传出来', r.images.length === 1 && r.images[0].startsWith('data:image/png;base64,iVBOR') && r.output.startsWith('[图片 1]'), r.output);
  },

  async blocks() {
    const ox = 480;
    const a = at(ox);
    const fence = 'fill';
    await scene(ox, [`${fence} ${a(2, 0, 2)} ${a(4, 1, 4)} oak_planks`, `setblock ${a(2, 0, 1)} chest[facing=north]`, `setblock ${a(4, 0, 1)} oak_fence`, `setblock ${a(-3, 0, -3)} oak_fence_gate[facing=east,open=true]`], [0, 0, 0], ['oak_planks 4', 'dirt 1']);
    const range = `${a(5, 2, 5)} ${a(-4, -1, -4)}`;
    let r = await home.sh(`scan ${range} > now.blocks; head -2 now.blocks; wc -l < now.blocks; grep -c grass_block now.blocks; grep -E 'chest|gate' now.blocks`);
    check('scan 全部照抄，状态不过滤', r.output.startsWith(`# scan ${a(-4, -1, -4)} ${a(5, 2, 5)}\n`) && /\n122\n100\n/.test(r.output) && /open=true/.test(r.output) && /waterlogged=false/.test(r.output), r.output);
    r = await home.sh('check now.blocks; echo 退出码 $?; diff <(scan $(head -1 now.blocks | cut -c8-)) now.blocks && echo 一样');
    check('没变化时 check 和 diff 都说一样', /完全一样（图纸共 121 格）\n退出码 0\n一样/.test(r.output), r.output);
    await home.sh(`sed -e 's/chest\\[.*/chest[facing=south]/' -e '/oak_fence\\[/d' now.blocks > plan.blocks; echo '${a(0, 0, 3)} oak_planks' >> plan.blocks`);
    r = await home.sh('check plan.blocks');
    const want = [`- ${a(2, 0, 1)} chest[facing=south]`, `+ ${a(2, 0, 1)} chest[facing=north`, `+ ${a(4, 0, 1)} oak_fence[`, `- ${a(0, 0, 3)} oak_planks\n`, '3 格不一样'];
    check('check 说清缺的、多的、朝向不对的', r.exit === 1 && want.every((w) => r.output.includes(w)) && r.output.split('\n').filter((l) => /^[-+] /.test(l)).length === 4, r.output);
    r = await home.sh(`check plan.blocks 2>/dev/null | grep '^-' | grep planks | while read _ x y z b; do place $x $y $z "$b"; done; check plan.blocks`);
    check('check 的输出能直接喂给 place', /"ok":true/.test(r.output) && /2 格不一样/.test(r.output), r.output);
    r = await home.sh('scan 5000 -60 5000 5001 -60 5001 > far.blocks');
    check('没加载的地方会报错，不当成空气', r.exit === 1 && /没有加载/.test(r.output), r.output);
    r = await home.sh('view now.blocks; view now.blocks --top | tail -5; view now.blocks --photo out.png && imgcat out.png');
    check('view 能画逐层图、俯视图和照片', /图例/.test(r.output) && /chest\[facing=north/.test(r.output) && r.images.length === 1 && r.images[0].length > 50000, r.output);
    r = await home.sh("printf '1 2 3 chest[facing]\\n' > bad.blocks; check bad.blocks");
    check('图纸写错时指出哪一行', r.exit === 1 && /bad\.blocks:1/.test(r.output), r.output);
  },

  // Are the redstone tasks of lab.js solvable, and does their judge tell right from wrong? Our solutions are built with place
  async redstone() {
    const tasks = Object.entries(require('./lab_redstone'));
    for (const [n, [id, task]] of tasks.entries()) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const ox = 576 + n * 96;
      const ctx = { home, dir: home.dir, ox, test: (c) => server.test(c) };
      await scene(ox, task.build(at(ox)), task.start, task.give);
      if (task.copyOf) { // the machine to copy is ours and must work
        const [[, works]] = await task.checks(ctx);
        check(`${id} 给猫猫照抄的原件能用`, works);
        continue;
      }
      const before = await task.checks(ctx);
      check(`${id} 没做时判不通过`, before.some(([, ok]) => !ok), JSON.stringify(before));
      const lines = task.solution.map((s) => { const [x, y, z, b] = s.split(' '); return [ox + Number(x), GROUND_FEET_Y + Number(y), Number(z), b]; });
      require('fs').writeFileSync(require('path').join(home.dir, 'solve.js'), `const place = require('./skills/place');
for (const [x, y, z, b] of ${JSON.stringify(lines)}) {
  if (b === 'click') { await bot.activateBlock(bot.blockAt(new Vec3(x, y, z))); await bot.waitForTicks(4); continue; }
  const r = await place(bot, { x, y, z }, b);
  if (!r.ok) { console.log(x, y, z, b, JSON.stringify(r)); process.exitCode = 1; }
}`);
      const built = await home.sh('play solve.js', { timeoutSec: 240 });
      check(`${id} 我们的答案能用 place 盖出来`, built.exit === 0, built.output);
      const after = await task.checks(ctx);
      check(`${id} 盖好后判通过`, after.every(([, ok]) => ok), JSON.stringify(after));
      await home.sh(`cp .judge/final.blocks ${id}.blocks`);
    }
  },

  // The main loop with a scripted model: waking, answering in the game, being spoken to while busy, remembering
  async live() {
    const fs = require('fs');
    const mineflayer = require('mineflayer');
    const { Brain, Budget } = require('./brain');
    const { attend } = require('./cat');
    await scene(0, [], [0, 0, 0]);
    const boss = mineflayer.createBot({ host: '127.0.0.1', port: PROXY_PORT, username: BOSS, auth: 'offline', version: process.env.MC_CLIENT_VERSION || '26.1', hideErrors: true });
    const said = []; // what the model has answered
    await new Promise((r) => { boss.once('spawn', r); });
    await sleep(1500);

    const file = require('path').join(home.root, 'conversation.json');
    fs.rmSync(file, { force: true });
    const script = []; // the model's next replies; a function gets the conversation
    let asked = 0;
    const seenBy = [];
    const ask = async (messages, _, { tools = true } = {}) => {
      asked++;
      seenBy.push(messages);
      const next = script.shift() || '嗯';
      const m = typeof next === 'function' ? next(messages) : next;
      const reply = { tokens: 10, ...(m.message ? m : { message: typeof m === 'string' ? { content: m } : m }) };
      if (tools && reply.message.content) said.push(reply.message.content);
      return reply;
    };
    const run = (command, content = '') => ({ content, tool_calls: [{ id: `c${asked}`, type: 'function', function: { name: 'terminal', arguments: JSON.stringify({ command }) } }] });
    const until = async (ok, ms = 8000) => { for (let t = 0; t < ms && !ok(); t += 100) await sleep(100); return Boolean(ok()); };
    const wake = (opts) => new Brain(home, { budget: new Budget(1), owner: BOSS, file, ask, ...opts });
    let brain = wake();
    attend(home, { hear: (...a) => brain.hear(...a) });
    brain.live();
    await sleep(500);
    const lastText = () => { const c = seenBy.at(-1).at(-1).content; return typeof c === 'string' ? c : JSON.stringify(c); };

    script.push(run('echo 你好 > hello.txt; cat hello.txt', '我看看'), '做好啦');
    boss.chat('猫猫你好');
    await until(() => said.length >= 2);
    check('主人说话就醒，跑命令', said.join('|') === '我看看|做好啦' && brain.messages[0].content === `<${BOSS}> 猫猫你好` && /你好\n/.test(brain.messages[2].content), JSON.stringify([said, brain.messages]));
    const quiet = asked;
    await sleep(3000);
    check('没事时一直睡，不花钱', asked === quiet);

    // Hurt in its sleep, then again and again while it thinks
    script.push(() => ({ tokens: 10, message: { content: '谁打我' } }), '死了又活了');
    await server.run(['difficulty easy', `summon zombie 6 ${GROUND_FEET_Y} 0 {NoAI:1b,Silent:1b,Tags:["quiet"]}`]);
    await sleep(1000);
    await server.run([`damage ${CAT} 5`]);
    await until(() => said.includes('谁打我'));
    check('睡着时挨打会醒，知道掉了多少、旁边有什么', /^{"事件":"掉血","掉了":5,"还剩":15,"附近":\["zombie \d+ 格"\]}$/.test(lastText()), lastText());
    await server.run(['difficulty peaceful', `kill ${CAT}`]);
    await until(() => said.includes('死了又活了'));
    check('死了会醒', /^{"事件":"死亡","次数":1,"已复活":true/.test(lastText()), lastText());
    await sleep(3000);
    script.length = 0;
    script.push(run("play -e 'await bot.waitForTicks(140)'"), '知道了', '跑完了');
    boss.chat('去站岗');
    await sleep(1000);
    const askedBefore = asked;
    for (let i = 0; i < 3; i++) { await server.run([`damage ${CAT} 2`]); await sleep(700); }
    const early = asked - askedBefore;
    await until(() => said.includes('知道了'));
    const harms = seenBy.at(-1).filter((m) => m.role === 'user').at(-1).content;
    check('脚本头 5 秒不打扰，攒成一条', early === 0 && /^{"事件":"掉血","掉了":6,"还剩":\d+/.test(harms), JSON.stringify([early, harms]));
    await until(() => said.includes('跑完了'));

    // Spoken to while a script has the body
    let t0 = 0;
    script.push(run("play -e 'await bot.waitForTicks(180); console.log(\"走完了\")'"), '好，我接着干', '干完了');
    boss.chat('去干活');
    await sleep(2000);
    t0 = Date.now();
    boss.chat('加油');
    await until(() => said.includes('好，我接着干'));
    const quick = Date.now() - t0;
    await until(() => said.includes('干完了'), 12000);
    check(`干活时说话，很快能看到（${(quick / 1000).toFixed(1)} 秒），活不停，干完会醒`, quick < 5000 && /后台.*结束了[\s\S]*走完了[\s\S]*退出码 0/.test(lastText()), lastText());

    script.push(run("play -e 'await bot.waitForTicks(100000)'"), (m) => run(`kill ${/kill (\d+)/.exec(m.at(-2).content)[1]}; sleep 1; play -p '6 * 7'`), '停了');
    boss.chat('再去干活');
    await sleep(2000);
    boss.chat('停');
    const stopped = await until(() => said.includes('停了'), 10000);
    const kill = brain.messages.filter((m) => m.role === 'tool').at(-1).content;
    check('能自己停掉后台的命令，身体马上空出来', stopped && /42/.test(kill) && brain.messages.some((m) => /后台.*结束了[\s\S]*waitForTicks\(100000\)[\s\S]*退出码 143/.test(m.content)), JSON.stringify(brain.messages.slice(-7), null, 1));

    // Too long a wait, then polling for the end like the first live cat did: a command must not be cut short, and its end must be told
    script.length = 0;
    const slow = run("play -e 'await bot.waitForTicks(160); console.log(\"收完了\")'");
    slow.tool_calls[0].function.arguments = JSON.stringify({ ...JSON.parse(slow.tool_calls[0].function.arguments), wait: 2 });
    script.push(slow, run('sleep 60'), (m) => run(`kill ${/kill (\d+)/.exec(m.at(-2).content)[1]}`), '全收完了', '好的');
    boss.chat('收麦子');
    const waited = Date.now();
    await until(() => said.includes('全收完了'), 20000);
    const all = JSON.stringify(brain.messages.slice(-10));
    check(`等久了不会停掉命令，结束了马上告诉它（${((Date.now() - waited) / 1000).toFixed(0)} 秒）`, Date.now() - waited < 18000 && /已经等了 2 秒/.test(all) && /结束了[^]*收完了[^]*退出码 0/.test(all) && /有新的事。命令还在后台跑/.test(all), all);
    await sleep(1500);

    // A restart in the middle of something
    await sleep(1500);
    script.length = 0;
    const before = brain.messages.length;
    fs.writeFileSync(file, JSON.stringify([...brain.messages, { role: 'user', content: `<${BOSS}> 盖房子` }]));
    script.push('我接着盖');
    brain = wake();
    brain.live();
    await until(() => said.includes('我接着盖'));
    await until(() => !brain.awake);
    check('重启后记得之前的事，没做完的会接着做', seenBy.at(-1).length === before + 3 && /掉线/.test(lastText()), lastText());
    brain = wake();
    check('没有没做完的事，重启后不会自己醒', !brain.news);

    script.push(() => ({ tokens: 999, message: { content: '嗯嗯' } }), '总结：房子盖到一半');
    brain = wake({ maxTokens: 500 });
    brain.live();
    boss.chat('记住门朝南');
    await until(() => brain.messages.length === 1);
    script.push('记得，门朝南');
    boss.chat('门朝哪');
    await until(() => said.includes('记得，门朝南'));
    const kept = seenBy.at(-1)[1].content;
    check('太长了会自己总结，主人的原话留着，也看得出是总结', /房子盖到一半/.test(kept) && kept.includes(`<${BOSS}> 记住门朝南`) && seenBy.at(-1).length === 3, kept);

    await home.sh('pkill -f playd.js');
    await sleep(9000);
    script.push('还听得见');
    boss.chat('听得见吗');
    check('身体重新登录后还听得见', await until(() => said.includes('还听得见')), said.join('|'));
    boss.quit();
  },

  // The prompt, and beds: walking off without getting up used to leave the server thinking it still slept
  async status() {
    await scene(0, [`setblock 3 ${GROUND_FEET_Y} 0 white_bed[facing=east,part=foot]`, `setblock 4 ${GROUND_FEET_Y} 0 white_bed[facing=east,part=head]`, 'time set 14000'], [2, 0, 1], ['dirt 3']);
    const prompt = (r) => JSON.parse(r.output.trim().split('\n').at(-1));
    const inBed = () => server.test(`entity @a[name=${CAT},nbt={sleeping_pos:[I;4,${GROUND_FEET_Y},0]}]`);
    await home.sh('true');
    const mineflayer = require('mineflayer'); // somebody awake, or the night is over at once
    const boss = mineflayer.createBot({ host: '127.0.0.1', port: PROXY_PORT, username: BOSS, auth: 'offline', version: process.env.MC_CLIENT_VERSION || '26.1', hideErrors: true });
    await new Promise((r) => { boss.once('spawn', r); });
    await server.run([`gamemode survival ${BOSS}`]);
    let r = await home.sh('true');
    check('平时只有一行：位置、血、饱食、手持、几点、在不在睡觉', JSON.stringify(Object.keys(prompt(r))) === '["位置","血","饱食","手持","时间","在睡觉"]' && prompt(r).时间 === '20:00' && prompt(r).在睡觉 === false, r.output);
    r = await play(`-e 'await bot.sleep(bot.blockAt(new Vec3(4, ${GROUND_FEET_Y}, 0)))'`);
    check('躺下了，状态和服务器都说在睡', prompt(r).在睡觉 === true && await inBed(), r.output);
    r = await home.sh(`route -8 ${GROUND_FEET_Y} 6 | goto`);
    check('从床上直接走开，会先起床', r.exit === 0 && prompt(r).在睡觉 === false && !(await inBed()), r.output);
    r = await home.sh(`route 3 ${GROUND_FEET_Y} 1 | goto; play -e 'await bot.sleep(bot.blockAt(new Vec3(4, ${GROUND_FEET_Y}, 0)))'`);
    check('回来还能再躺下', prompt(r).在睡觉 === true && await inBed(), r.output);
    await server.run([`damage ${CAT} 3`, `give ${CAT} dirt 2`]);
    await sleep(500);
    r = await home.sh('true');
    check('掉血、背包变化会写上，挨打就起来了', prompt(r).掉血 === 3 && prompt(r).背包变化.dirt === 2 && prompt(r).在睡觉 === false, r.output);
    await server.run(['time set noon']);
    boss.quit();
  },

  // Several cats: who hears what, who wakes, the allowance, separate homes, the shared repository
  async cats() {
    const fs = require('fs');
    const path = require('path');
    const mineflayer = require('mineflayer');
    const { bringUp } = require('./cat');
    const join = (username) => new Promise((resolve) => {
      const b = mineflayer.createBot({ host: '127.0.0.1', port: PROXY_PORT, username, auth: 'offline', version: process.env.MC_CLIENT_VERSION || '26.1', hideErrors: true });
      b.once('spawn', () => resolve(b));
    });
    const [boss, guest] = [await join(BOSS), await join('Guest')];
    const heard = [];
    boss.on('chat', (from, text) => heard.push(`${from}: ${text}`));
    boss.on('whisper', (from, text) => heard.push(`${from} 私聊: ${text}`));
    const folder = `check-cats-${process.env.ARENA_NAME || 'default'}`;
    fs.rmSync(path.join(__dirname, '.run', folder), { recursive: true, force: true });
    const woken = [];
    const ask = async (m) => { woken.push([/登录名 (\w+)/.exec(m[0].content)[1], m.at(-1).content]); return { tokens: 1, message: { content: '嗯' } }; };
    const cats = await bringUp({ XiaoJu: '小橘', XiaoHei: '小黑' }, { gamePort: PROXY_PORT, owner: BOSS, folder, ask, dawn: { XiaoHei: false } });
    try {
      const [ju, hei] = cats.map((c) => c.home);
      await sleep(1500);
      const wakes = async (name, act, want) => {
        woken.length = 0;
        const r = await act();
        await sleep(1500);
        const got = woken.map(([who]) => who).sort().join();
        check(name, got === want, JSON.stringify([got, woken, r]));
      };
      await wakes('有人说话，都醒', () => boss.chat('今天天气不错'), 'XiaoHei,XiaoJu');
      await wakes('别的玩家说话也一样', () => guest.chat('你们好'), 'XiaoHei,XiaoJu');
      await wakes('私聊小黑，只有小黑醒', () => boss.chat('/msg XiaoHei 悄悄话'), 'XiaoHei');
      await wakes('小橘说话，小黑醒，小橘自己不醒', () => ju.sh('say 来帮我'), 'XiaoHei');
      await wakes('天黑谁都不醒', () => server.run(['time set 14000']), '');
      await wakes('天亮叫醒小橘，关掉了的小黑接着睡', () => server.run(['time set 23990', 'time set 100']), 'XiaoJu');
      check('知道是天亮了', /^{"事件":"天亮了","时间":"06:0\d"}$/.test(woken[0]?.[1]), JSON.stringify(woken));
      let r = await ju.sh("say 收完了; say '/kill Boss'; say; echo $?; play -e 'bot.chat(\"hi\")'; play -e 'await bot.say(\"脚本里说的\")'; play -e 'await bot.waitForTicks(60)' & sleep 1; say 边干边说; wait");
      await sleep(1500);
      const all = heard.join('|');
      check('公屏、脚本里、干活时都能说', ['XiaoJu: 收完了', 'XiaoJu: ./kill Boss', 'XiaoJu: 脚本里说的', 'XiaoJu: 边干边说'].every((t) => all.includes(t)) && !all.includes('hi'), all + r.output);
      check('没有内容、bot.chat 都会报错', /用法[\s\S]*2\n/.test(r.output) && /bot\.chat 停用了/.test(r.output), r.output);
      fs.writeFileSync(path.join(hei.run, 'told.json'), JSON.stringify(Array(105).fill(Date.now())));
      await hei.sh('pkill -f playd.js');
      await sleep(5000);
      r = await hei.sh('for i in $(seq 16); do say 第 $i 句 & done; wait; say 再来一句', { timeoutSec: 60 });
      check('一小时 120 句用完就说不了，一口气说很多也不会被踢', /还能说 0 句/.test(r.output) && /用完了，\d+ 分钟后恢复 1 句/.test(r.output), r.output);
      r = await ju.sh("pwd; echo x > /home/xiaohei/a; echo '# 小橘' >> README.md; git commit -qam t; git push 2>&1");
      const mine = r.output;
      r = await hei.sh('git pull 2>&1; tail -1 README.md; git commit --amend -qm x; git push -f 2>&1');
      check('别人的家不能改，技能能分享，历史不能改写', /^\/home\/xiaoju\n/.test(mine) && /Read-only/.test(mine) && /# 小橘/.test(r.output) && /rejected/.test(r.output), mine + r.output);
    } finally {
      for (const c of cats) c.home.stop();
      boss.quit();
      guest.quit();
    }
  },
};

for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { home.stop(); await server.stop(); process.exit(1); });

(async () => {
  try {
    await server.start([CAT, BOSS, 'XiaoJu', 'XiaoHei', 'Guest']);
    await server.run(WORLD_SETUP);
    home.create();
    await home.start();
    for (const [name, run] of Object.entries(parts)) if (!only.length || only.includes(name)) await run();
  } catch (e) {
    failures++;
    console.error('✘ 中止:', e?.stack || e);
  }
  home.stop();
  await server.stop();
  process.exit(failures ? 1 : 0);
})();
