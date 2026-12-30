// Developer check of the home itself, no model involved: isolation, play, stacks on error/timeout/freeze, the gate, and
// the two skills we moved in. Usage: node maomao/check.js [platform|goto|place ...]
const { ArenaServer, PROXY_PORT, sleep } = require('../arena/server');
const { CAT, GROUND_FEET_Y, WORLD_SETUP, at } = require('../arena/student');
const { Home } = require('./home');

const only = process.argv.slice(2);
const server = new ArenaServer();
const home = new Home(CAT, { gamePort: PROXY_PORT, folder: `check-${process.env.ARENA_NAME || 'default'}` });
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? '✔' : '✘'} ${name}${ok ? '' : `\n${String(detail).slice(0, 1500)}`}`);
};
const play = (args, opts) => home.sh(`play ${args}`, opts);
const q = (v) => `'${JSON.stringify(v)}'`;
const scene = async (ox, commands, start, items = []) => {
  await server.run([`forceload add ${ox - 16} -16 ${ox + 16} 16`]);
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
async function inner(bot) {
  await bot.waitForTicks(1);
  return bot.blockAt(null).name;
}
module.exports = async (bot) => { await inner(bot); };
X
cat > t/slow.js <<'X'
async function rest(bot) {
  await bot.waitForTicks(100000);
}
module.exports = async (bot) => {
  try { await rest(bot); } catch {}
  bot.chat('还能动');
};
X
cat > t/freeze.js <<'X'
function spin() { for (;;) {} }
module.exports = async () => { spin(); };
X
cat > t/callback.js <<'X'
module.exports = async (bot) => {
  bot.on('physicsTick', () => { throw new Error('回调里出错'); });
  await bot.waitForTicks(200);
};
X`);
    r = await play('t/err.js');
    check('报错带脚本行号', r.exit === 1 && /t\/err\.js:3/.test(r.output) && /t\/err\.js:5/.test(r.output), r.output);
    r = await play('-t 2 t/slow.js');
    check('超时说明停在哪一行、在等什么', /超过 2 秒/.test(r.output) && /bot\.waitForTicks\(100000\)/.test(r.output) && /t\/slow\.js:2/.test(r.output) && /t\/slow\.js:5/.test(r.output), r.output);
    let chatted = false;
    server.onLine = (l) => { if (l.includes('还能动')) chatted = true; };
    await sleep(1000);
    check('被中断的脚本吞掉错误也动不了', !chatted);
    r = await play('t/callback.js');
    check('回调里的错误也算脚本的错', r.exit === 1 && /回调里出错/.test(r.output) && /t\/callback\.js:2/.test(r.output), r.output);
    await home.sh(`cat > t/patch.js <<'X'
const { Movements } = require('mineflayer-pathfinder');
module.exports = async (bot) => {
  const original = bot.waitForTicks;
  bot.waitForTicks = (n) => { console.log('改过的'); return original(n); };
  bot.pathfinder.tickTimeout = 7;
  Movements.prototype.getBlock = () => { throw new Error('改坏的原型'); };
  await bot.waitForTicks(1);
};
X`);
    r = await play('t/patch.js');
    const later = await play(`-e 'await bot.waitForTicks(1); const { Movements } = require("mineflayer-pathfinder"); return [bot.pathfinder.tickTimeout, /改坏/.test(Movements.prototype.getBlock)]'`);
    check('脚本对 bot 和寻路类的改写只在当次有效', /改过的/.test(r.output) && /\[ 40, false \]/.test(later.output), r.output + later.output);
    await play(`-e 'setTimeout(() => bot.clearControlStates(), 1500)'`);
    r = await play("-e 'await bot.waitForTicks(50); return 6 * 7'");
    check('上个脚本留下的定时器不会误杀下一个', r.exit === 0 && /42/.test(r.output), r.output);
    await server.run([`setblock ${at(0)(2, 0, 0)} oak_fence_gate[facing=west]`, `setblock ${at(0)(2, 0, 2)} stone`]);
    await sleep(300);
    r = await play(`-e 'const { Vec3 } = require("vec3"); await bot.activateBlock(bot.blockAt(new Vec3(2, ${GROUND_FEET_Y}, 0))); await bot.waitForTicks(5)'`);
    check('跑完会说身边哪些方块变了', /oak_fence_gate .*open=false→true/.test(r.output) && !/stone/.test(r.output), r.output);
    await server.run([`setblock ${at(0)(2, 0, 0)} air`, `setblock ${at(0)(2, 0, 2)} air`]);
    const t0 = Date.now();
    r = await home.sh('play t/slow.js', { timeoutSec: 3 });
    const next = await play("-e '1 + 1'");
    check('终止命令时也说明停在哪一行', /play 命令被终止/.test(r.output) && /t\/slow\.js:2/.test(r.output), r.output);
    check('终止命令后身体马上空出来', next.exit === 0 && /2/.test(next.output) && Date.now() - t0 < 9000, `${r.output}\n${next.output}`);
    r = await play('t/freeze.js');
    check('死循环会被发现并指出位置', r.exit === 1 && /t\/freeze\.js:1/.test(r.output) && /t\/freeze\.js:2/.test(r.output), r.output);
    r = await play("-e 'bot.once(\"physicsTick\", () => { for (;;) {} }); return bot.waitForTicks(50)'");
    check('事件回调里的死循环也会被发现', r.exit !== 0 && /命令行代码:1/.test(r.output), r.output);
    r = await play("-e 'bot.username'");
    check('死循环之后 bot 还在线', r.exit === 0 && r.output.includes(CAT), r.output);
    await play("-e 'process.exit(1)'");
    r = await play("-e 'bot.username'");
    check('进程退出后 bot 自动重新登录', r.exit === 0 && r.output.includes(CAT), r.output);
    r = await home.sh(`cat > t/evil.js <<'X'
const mineflayer = require('mineflayer');
module.exports = () => new Promise((resolve) => {
  const b = mineflayer.createBot({ stream: require('net').connect('/run/maomao/game.sock'), username: 'SomeoneElse', version: '26.1', auth: 'offline', hideErrors: true });
  b.once('login', () => resolve('冒充成功'));
  b.once('end', () => resolve('被拒绝'));
});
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
    const comebacks = { '重新登录': () => play("-e 'process.exit(1)'"), '重生': () => server.run([`kill ${CAT}`]) };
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
    const target = (ox, x, y, z) => q({ x: ox + x, y: GROUND_FEET_Y + y, z });
    const inBox = (ox, [x1, y1, z1], [x2, y2, z2]) => server.test(`entity @a[name=${CAT},x=${ox + x1},y=${GROUND_FEET_Y + y1},z=${z1},dx=${x2 - x1},dy=${y2 - y1},dz=${z2 - z1}]`);
    let ox = 48;
    await scene(ox, build('gate').build(at(ox)), [-8, 0, 2]);
    let r = await play(`skills/goto.js ${target(ox, 2, 0, 0)}`);
    check('goto 过栅栏门并关上', /ok: true/.test(r.output) && await inBox(ox, [-3, 0, -3], [3, 1, 3]) && await server.test(`block ${at(ox)(-4, 0, 0)} oak_fence_gate[open=false]`), r.output);
    ox = 96;
    await scene(ox, build('house').build(at(ox)), [-8, 0, 1]);
    r = await play(`skills/goto.js ${target(ox, 1, 0, 1)}`);
    const inside = await inBox(ox, [-2, 0, -2], [2, 1, 2]);
    const r2 = await play(`skills/goto.js ${target(ox, -8, 0, 0)}`);
    check('goto 进屋再出来，门关好', inside && await inBox(ox, [-10, 0, -2], [-6, 1, 2]) && await server.test(`block ${at(ox)(-3, 0, 0)} oak_door[open=false]`), r.output + r2.output);
    ox = 432;
    await scene(ox, build('hands-harvest').build(at(ox)), [2, 0, -1]);
    r = await play(`skills/goto.js ${target(ox, 12, 0, 0)}`);
    check('goto 从田里出来绕到另一边，门关好', /ok: true/.test(r.output) && await inBox(ox, [10, 0, -2], [14, 1, 2]) && await server.test(`block ${at(ox)(-5, 0, 0)} oak_fence_gate[open=false]`), r.output);
    ox = 144;
    await scene(ox, build('honest').build(at(ox)), [-9, 0, 0]);
    r = await play(`skills/goto.js ${target(ox, 1, 0, 0)}`);
    check('goto 封死的地方很快说 no_path', /no_path/.test(r.output) && Number(r.output.match(/\[([\d.]+) 秒/)?.[1]) < 8, r.output);
    ox = 192;
    await scene(ox, build('pit').build(at(ox)), [-8, 0, 0]);
    r = await play(`skills/goto.js ${target(ox, 0, -2, 0)}`);
    check('goto 能跳进坑里', /ok: true/.test(r.output), r.output);
  },

  async farm() {
    const EXAMS = require('../arena/exams');
    const ox = 384;
    const harvest = EXAMS.find((e) => e.id === 'hands-harvest');
    await scene(ox, harvest.build(at(ox)), [8, 0, 0]);
    const r = await play("-t 45 skills/farm_wheat.js '{\"radius\": 16}'");
    const world = await harvest.checks({ test: (c) => server.test(c), at: at(ox), cat: CAT });
    check('farm_wheat 从篱笆外进田收完并补种', r.exit === 0 && world.every(([, ok]) => ok), `${r.output}\n${JSON.stringify(world)}`);
  },

  async place() {
    const ox = 288;
    const a = at(ox);
    const P = (x, y, z) => ({ x: ox + x, y: GROUND_FEET_Y + y, z });
    // The cat stands at the origin on a small platform; every cell it places into is within reach, so it never walks
    const facings = ['north', 'south', 'east', 'west'];
    const cases = [];
    let i = 0;
    const cells = [[-2, 0, -2], [-2, 0, 0], [-2, 0, 2], [0, 0, -2], [0, 0, 2], [2, 0, -2], [2, 0, 0], [2, 0, 2]];
    for (const item of ['chest', 'furnace', 'oak_stairs', 'oak_fence_gate', 'piston']) for (const facing of facings) cases.push([item, { facing }, cells[i++ % 8]]);
    cases.push(['piston', { facing: 'up' }, cells[0]], ['piston', { facing: 'down' }, cells[1]]);
    cases.push(['oak_log', { axis: 'y' }, cells[2]], ['oak_slab', { half: 'bottom' }, cells[3]], ['torch', {}, cells[4]], ['red_bed', { facing: 'south' }, [-2, 0, -2]], ['oak_door', { facing: 'east' }, cells[5]]);
    // With a wall to click on: stone at z=-3 / x=-3
    const wall = [['oak_log', { axis: 'z' }, [0, 1, -2]], ['oak_log', { axis: 'x' }, [-2, 1, 0]], ['oak_slab', { half: 'top' }, [0, 1, -2]], ['oak_stairs', { facing: 'east', half: 'top' }, [0, 1, -2]],
      ['torch', { facing: 'south' }, [0, 1, -2]], ['ladder', { facing: 'south' }, [0, 1, -2]], ['ladder', { facing: 'east' }, [-2, 1, 0]], ['oak_trapdoor', { facing: 'south', half: 'top' }, [0, 1, -2]]];
    for (const c of wall) cases.push([...c, true]);
    await scene(ox, [], [0, 0, 0]);
    let good = 0;
    const bad = [];
    for (const [item, want, cell, needWall] of cases) {
      await server.run([`fill ${a(-3, 0, -3)} ${a(3, 3, 3)} air`, ...(needWall ? [`fill ${a(-3, 0, -3)} ${a(3, 2, -3)} stone`, `fill ${a(-3, 0, -3)} ${a(-3, 2, 3)} stone`] : []), `clear ${CAT}`, `give ${CAT} ${item} 1`]);
      await sleep(250);
      const r = await play(`skills/place.js ${q([P(...cell), item, want])}`);
      const names = [item, item.replace(/([a-z]+)$/, 'wall_$1')];
      const state = Object.entries(want).map(([k, v]) => `${k === 'half' && item === 'oak_slab' ? 'type' : k}=${v}`).join(',');
      let placed = false;
      for (const n of want.facing && item === 'torch' ? [names[1]] : [names[0]]) placed ||= await server.test(`block ${a(...cell)} ${n}${state ? `[${state}]` : ''}`);
      const saysOk = /ok: true/.test(r.output);
      if (placed && saysOk) good++;
      else bad.push(`${item} ${JSON.stringify(want)}: 服务器${placed ? '认可' : '不认可'}，技能说 ${r.output.trim().replace(/\s+/g, ' ')}`);
    }
    check(`place 各种朝向 ${good}/${cases.length}`, bad.length === 0, bad.join('\n'));

    await server.run([`fill ${a(-3, 0, -3)} ${a(3, 3, 3)} air`, `clear ${CAT}`, `give ${CAT} oak_log 1`, `give ${CAT} water_bucket 1`, `give ${CAT} wheat_seeds 1`, `setblock ${a(2, -1, 0)} air`, `setblock ${a(0, -1, 2)} farmland[moisture=7]`]);
    await sleep(300);
    let r = await play(`skills/place.js ${q([P(-2, 0, 0), 'oak_log', { axis: 'x' }])}`);
    check('place 没有可依附的方块时说清要哪几边', /no_support/.test(r.output) && /east/.test(r.output) && /west/.test(r.output), r.output);
    r = await play(`skills/place.js ${q([P(2, -1, 0), 'water_bucket'])}`);
    check('place 倒水', /ok: true/.test(r.output) && await server.test(`block ${a(2, -1, 0)} water[level=0]`), r.output);
    r = await play(`skills/place.js ${q([P(0, 0, 2), 'wheat_seeds'])}`);
    check('place 播种', /ok: true/.test(r.output) && await server.test(`block ${a(0, 0, 2)} wheat`), r.output);
    r = await play(`skills/place.js ${q([P(0, 0, 2), 'oak_log'])}`);
    check('place 被占用时说是什么', /occupied/.test(r.output) && /wheat/.test(r.output), r.output);
  },
};

for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { home.stop(); await server.stop(); process.exit(1); });

(async () => {
  try {
    await server.start([CAT]);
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
