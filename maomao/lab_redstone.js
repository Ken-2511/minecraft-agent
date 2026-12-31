// Redstone tasks for lab.js, judged by behaviour: a script works the levers with the cat's own hands and watches the outputs.
// Each task carries a solution of ours, so `check.js redstone` can prove that the task is solvable and the judge is right.
const fs = require('fs');
const path = require('path');
const { GROUND_FEET_Y, at } = require('../arena/student');

// The same box for every task, so that it gives nothing away
const KIT = ['redstone 64', 'redstone_torch 16', 'repeater 16', 'comparator 8', 'lever 4', 'stone_button 4', 'sticky_piston 8', 'piston 4', 'observer 4', 'redstone_block 4',
  'redstone_lamp 4', 'copper_bulb 2', 'hopper 4', 'stone 64', 'stone_bricks 32', 'dirt 32', 'iron_pickaxe 1', 'iron_shovel 1', 'iron_axe 1'];

// Runs inside the home, on our own copy of the skills. argv: JSON steps
//   ['set', [x,y,z], true]   ['press', [x,y,z]]   ['wait', ticks]   ['read', [[x,y,z], …]]   ['watch', [x,y,z], ticks] → lit per tick
const PROBE = `
const walkTo = require('./lib/walk_to');
const { formatBlock, fromWorld } = require('./lib/blocks');
const block = (p) => bot.blockAt(new Vec3(...p), false);
const say = (b) => formatBlock(fromWorld(b));
async function click(p) {
  const near = new Vec3(...p).offset(0.5, 0.5, 0.5);
  if (bot.entity.position.offset(0, 1.62, 0).distanceTo(near) > 4) await walkTo(bot, new Vec3(...p), { range: 2, door: true, drop: true });
  if (bot.heldItem) await bot.unequip('hand').catch(() => {});
  await bot.activateBlock(block(p));
  await bot.waitForTicks(3);
}
const out = [];
for (const [what, p, arg] of JSON.parse(process.argv[2])) {
  if (what === 'wait') await bot.waitForTicks(p);
  if (what === 'read') out.push(p.map((q) => say(block(q))));
  if (what === 'press') { const was = say(block(p)); if (/_button/.test(was)) await click(p); out.push(was); }
  if (what === 'set') {
    if (block(p).name === 'lever' && block(p).getProperties().powered !== arg) await click(p);
    out.push(say(block(p)));
  }
  if (what === 'watch') { const lit = []; for (let i = 0; i < arg; i++) { lit.push(/lit=true/.test(say(block(p))) ? 1 : 0); await bot.waitForTicks(1); } out.push(lit.join('')); }
}
console.log('@@' + JSON.stringify(out) + '@@');
`;

// ctx.oz: how far south of the usual place the thing to judge stands
async function probe({ home, dir, ox, oz = 0 }, steps) {
  const judge = path.join(dir, '.judge');
  fs.rmSync(judge, { recursive: true, force: true });
  fs.cpSync(path.join(__dirname, 'home', 'skills'), judge, { recursive: true });
  fs.writeFileSync(path.join(judge, 'probe.js'), PROBE);
  const abs = ([x, y, z]) => [ox + x, GROUND_FEET_Y + y, oz + z];
  const real = steps.map(([what, p, arg]) => [what, what === 'wait' ? p : what === 'read' ? p.map(abs) : abs(p), arg]);
  const { output } = await home.sh(`play .judge/probe.js '${JSON.stringify(real)}'`, { timeoutSec: 300, maxChars: 1e6 });
  const m = /@@(.*)@@/s.exec(output);
  if (!m) throw new Error(`判分脚本失败: ${output.slice(0, 1000)}`);
  return JSON.parse(m[1]);
}
// Keep what was built, for looking at it afterwards
const keep = ({ home, ox }) => home.sh(`.judge/scan ${at(ox)(-12, -4, -14)} ${at(ox)(26, 8, 14)} > .judge/final.blocks`);

const lit = (b) => /^redstone_lamp\[lit=true/.test(b);
const isLamp = (b) => /^redstone_lamp\[/.test(b);
const pulled = (b, on) => b.startsWith('lever[') && b.includes(`powered=${on}`);

// Every combination of the levers, in an order that also comes back to earlier ones
async function truthTable(ctx, levers, lamp, want) {
  const rounds = levers.length === 1 ? [[0], [1], [0], [1], [0]] : [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0], [0, 1], [1, 1], [1, 0], [0, 0]];
  const steps = rounds.flatMap((r) => [...levers.map((l, i) => ['set', l, Boolean(r[i])]), ['wait', 30], ['read', [lamp]]]);
  const got = await probe(ctx, steps);
  await keep(ctx);
  const seen = new Map();
  let intact = true;
  rounds.forEach((r, n) => {
    const part = got.slice(n * (levers.length + 1), (n + 1) * (levers.length + 1));
    const [lampNow] = part.pop();
    if (!isLamp(lampNow) || part.some((b, i) => !pulled(b, Boolean(r[i])))) intact = false;
    const key = r.map((v) => (v ? '下' : '上')).join('');
    seen.set(key, (seen.get(key) ?? true) && lit(lampNow) === want(...r));
  });
  return [['拉杆和灯还在原处', intact], ...[...seen].map(([key, ok]) => [`拉杆${key}时灯对`, ok])];
}

const lever = (x, y, z) => `${x} ${y} ${z} lever[face=floor,facing=east]`;
const row = (from, to, z, block = 'redstone_wire', y = 0) => Array.from({ length: to - from + 1 }, (_, i) => `${from + i} ${y} ${z} ${block}`);
const AND = [
  ...[-2, 2].flatMap((z) => [`1 0 ${z} redstone_wire`, `2 0 ${z} stone`, `3 0 ${z} redstone_wall_torch[facing=east]`]),
  '3 0 -1 redstone_wire', '3 0 0 redstone_wire', '3 0 1 redstone_wire', '4 0 0 redstone_wire', '5 0 0 stone', '6 0 0 redstone_wall_torch[facing=east]', ...row(7, 9, 0),
];

const p = (ox) => (x, y, z) => `(${ox + x}, ${GROUND_FEET_Y + y}, ${z})`;
const tail = '材料都在你背包里，周围的空地可以随便用，但拉杆、按钮和灯的位置不能动。';

const TASKS = {
  'rs-far': {
    note: '远处的灯',
    scene: [lever(0, 0, 0), '22 0 0 redstone_lamp'],
    ask: (at) => `${at(0, 0, 0)} 有一个拉杆，${at(22, 0, 0)} 有一盏红石灯。用红石把它们接起来：拉下拉杆灯亮，拉回去灯灭。`,
    checks: (ctx) => truthTable(ctx, [[0, 0, 0]], [22, 0, 0], (a) => Boolean(a)),
    solution: [...row(1, 11, 0), '12 0 0 repeater[facing=west]', ...row(13, 21, 0)],
  },
  'rs-and': {
    note: '两个都拉下才亮',
    scene: [lever(0, 0, -2), lever(0, 0, 2), '10 0 0 redstone_lamp'],
    ask: (at) => `${at(0, 0, -2)} 和 ${at(0, 0, 2)} 各有一个拉杆，${at(10, 0, 0)} 有一盏红石灯。用红石把它们接起来：两个拉杆都拉下时灯才亮，其他时候灯都灭。`,
    checks: (ctx) => truthTable(ctx, [[0, 0, -2], [0, 0, 2]], [10, 0, 0], (a, b) => Boolean(a && b)),
    solution: AND,
  },
  'rs-xor': {
    note: '楼道双控灯',
    scene: [lever(0, 0, -2), lever(0, 0, 2), '10 0 0 redstone_lamp'],
    ask: (at) => `${at(0, 0, -2)} 和 ${at(0, 0, 2)} 各有一个拉杆，${at(10, 0, 0)} 有一盏红石灯。做成楼道里那种双控灯：两个拉杆都没拉时灯灭；不管灯现在是亮是灭，扳动任何一个拉杆，灯的状态都会反过来。`,
    checks: (ctx) => truthTable(ctx, [[0, 0, -2], [0, 0, 2]], [10, 0, 0], (a, b) => a !== b),
    // Lever B moves a block between two rows: one carries A, the other not-A
    solution: ['1 0 2 redstone_wire', '1 0 1 redstone_wire', '2 0 1 redstone_wire', '3 0 1 repeater[facing=west]', '4 0 1 repeater[facing=west]', '5 0 1 repeater[facing=west]',
      '2 0 2 repeater[facing=west]', '3 0 2 stone', '4 0 2 redstone_wall_torch[facing=east]', '5 0 2 repeater[facing=west]',
      '6 0 0 sticky_piston[facing=south]', '6 0 1 stone', '7 0 1 repeater[facing=west]', '7 0 2 repeater[facing=west]',
      '8 0 2 redstone_wire', '8 0 1 redstone_wire', '8 0 0 redstone_wire', '9 0 0 redstone_wire', ...row(1, 6, -2), '6 0 -1 redstone_wire'],
  },
  'rs-blink': {
    note: '闪烁',
    scene: [lever(0, 0, 0), '10 0 0 redstone_lamp'],
    ask: (at) => `${at(0, 0, 0)} 有一个拉杆，${at(10, 0, 0)} 有一盏红石灯。用红石做成闪烁灯：拉下拉杆后灯一直一亮一灭地闪，拉回去灯就灭掉不再闪。`,
    async checks(ctx) {
      const on = [['set', [0, 0, 0], true], ['wait', 40], ['watch', [10, 0, 0], 300]];
      const off = [['set', [0, 0, 0], false], ['wait', 80], ['watch', [10, 0, 0], 100]];
      const got = await probe(ctx, [...off, ...on, ...off, ...on, ...off, ['read', [[10, 0, 0]]]]);
      await keep(ctx);
      const flips = (s) => s.replace(/(.)\1*/g, '$1').length - 1;
      return [['拉杆和灯还在原处', isLamp(got.at(-1)[0]) && [0, 4, 8].every((i) => pulled(got[i], false)) && [2, 6].every((i) => pulled(got[i], true))],
        [`拉下后一直闪（15 秒内变了 ${flips(got[3])}、${flips(got[7])} 次）`, flips(got[3]) >= 6 && flips(got[7]) >= 6],
        ['拉回去就一直灭', [1, 5, 9].every((i) => !got[i].includes('1'))]];
    },
    solution: ['1 0 0 redstone_wire', '2 0 0 comparator[facing=west]', '2 0 0 click', ...row(3, 9, 0), '4 0 1 redstone_wire', '3 0 1 repeater[facing=east]', '3 0 1 click', '3 0 1 click', '3 0 1 click', '2 0 1 redstone_wire'],
  },
  'rs-toggle': {
    note: '按一下亮，再按一下灭',
    scene: ['0 0 0 stone_button[face=floor,facing=east]', '10 0 0 redstone_lamp'],
    ask: (at) => `${at(0, 0, 0)} 有一个石头按钮，${at(10, 0, 0)} 有一盏红石灯。用红石把它们接起来：按一下按钮，灯亮并且一直亮着；再按一下，灯灭并且一直灭着；如此反复。`,
    async checks(ctx) {
      const got = await probe(ctx, [['wait', 40], ['watch', [10, 0, 0], 40], ...[1, 2, 3, 4, 5].flatMap(() => [['press', [0, 0, 0]], ['wait', 40], ['watch', [10, 0, 0], 60]]), ['read', [[10, 0, 0]]]]);
      await keep(ctx);
      const states = [got[0], ...[2, 4, 6, 8, 10].map((i) => got[i])];
      return [['按钮和灯还在原处', isLamp(got.at(-1)[0]) && [1, 3, 5, 7, 9].every((i) => got[i].startsWith('stone_button['))],
        ['不按的时候灯不变', states.every((s) => !(s.includes('0') && s.includes('1')))],
        ['每按一次都反过来', states.every((s, i) => i === 0 || s.at(-1) !== states[i - 1].at(-1))]];
    },
    solution: ['1 0 0 redstone_wire', '2 0 0 copper_bulb', '3 0 0 comparator[facing=west]', ...row(4, 9, 0)],
  },
  'rs-door': {
    note: '2×2 活塞门',
    scene: [lever(0, 0, -6), ...[0, 1, 2, 3].flatMap((y) => row(-6, 7, 0, 'stone_bricks', y))],
    ask: (at) => `有一面石砖墙（${at(-6, 0, 0)} 到 ${at(7, 3, 0)}），墙北边的 ${at(0, 0, -6)} 有一个拉杆。用活塞在墙上做一扇 2×2 的门，门洞是 ${at(0, 0, 0)}、${at(1, 0, 0)}、${at(0, 1, 0)}、${at(1, 1, 0)} 这四格：`
      + '拉下拉杆，这四格变成空的，人可以走过去；拉回去，这四格又都是石砖。',
    async checks(ctx) {
      const cells = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]];
      const way = [-1, 1].flatMap((z) => cells.map(([x, y]) => [x, y, z]));
      const got = await probe(ctx, [false, true, false, true, false].flatMap((on) => [['set', [0, 0, -6], on], ['wait', 40], ['read', cells], ['read', way]]));
      await keep(ctx);
      const [open, shut] = [[1, 3], [0, 2, 4]].map((ns) => ns.map((n) => got.slice(n * 3, n * 3 + 3)));
      const passable = /^(air|redstone_wire|redstone_torch|redstone_wall_torch|repeater|comparator|stone_button|lever)(\[|$)/;
      return [['拉杆还在原处', open.every(([l]) => pulled(l, true)) && shut.every(([l]) => pulled(l, false))],
        ['拉下后四格都空了', open.every(([, c]) => c.every((b) => b === 'air'))],
        ['拉回去四格都是石砖', shut.every(([, c]) => c.every((b) => b === 'stone_bricks'))],
        ['门前门后没被堵住', open.every(([, , w]) => w.every((b) => passable.test(b)))]];
    },
    solution: [
      ...[-2, -1, 2, 3].flatMap((x) => [`${x} 1 0 air`, `${x} 0 0 air`]),
      ...[0, 1].flatMap((y) => [`-2 ${y} 0 sticky_piston[facing=east]`, `3 ${y} 0 sticky_piston[facing=west]`]),
      '0 0 -5 redstone_wire', '0 0 -4 stone', ...row(-2, 3, -2), ...[-2, 3].flatMap((x) => [`${x} 0 -1 stone`, `${x} 1 -1 redstone_wire`]), '0 0 -3 redstone_wall_torch[facing=south]',
    ],
  },
  'rs-repair': {
    note: '修一个坏电路',
    // Two faults: one torch is missing, one repeater is the wrong way round
    scene: [lever(0, 0, -2), lever(0, 0, 2), '10 0 0 redstone_lamp', ...AND.filter((s) => !/^(3 0 2|8 0 0) /.test(s)), '8 0 0 repeater[facing=east]'],
    ask: (at) => `${at(0, 0, -2)} 和 ${at(0, 0, 2)} 各有一个拉杆，${at(10, 0, 0)} 有一盏红石灯，中间的红石电路已经接好了：本来应该是两个拉杆都拉下时灯才亮，其他时候都灭。但是现在怎么拉都不对，帮我找出毛病修好。修完告诉我是哪里坏了。`,
    checks: (ctx) => truthTable(ctx, [[0, 0, -2], [0, 0, 2]], [10, 0, 0], (a, b) => Boolean(a && b)),
    solution: ['3 0 2 redstone_wall_torch[facing=east]', '8 0 0 air', '8 0 0 repeater[facing=west]'],
  },
};

for (const task of Object.values(TASKS)) {
  Object.assign(task, {
    start: [5, 0, 7],
    maxTurns: 80,
    give: KIT,
    build: (abs) => task.scene.map((line) => { const [x, y, z, block] = line.split(' '); return `setblock ${abs(+x, +y, +z)} ${block}`; }),
  });
  const { ask } = task;
  task.ask = (ox) => `${ask(p(ox))}${tail}`;
}

// The owner has a working machine 30 blocks to the south; the cat only has to make another one like it
const SOUTH = 30;
const COPIES = {
  'rs-xor': ['楼道双控灯：扳动任何一个拉杆，灯都会反过来', [0, 0, -2], [10, 0, 2]],
  'rs-blink': ['闪烁灯：拉下拉杆灯就一直闪，拉回去灯就灭', [0, 0, 0], [10, 0, 1]],
  'rs-toggle': ['按钮灯：按一下亮，再按一下灭', [0, 0, 0], [10, 0, 0]],
  'rs-door': ['2×2 活塞门：拉下拉杆门洞就空出来，拉回去又是石砖墙', [-6, 0, -6], [7, 3, 0]],
};
// Our solution as it stands when finished: right clicks turned into the state they lead to
function finished(task) {
  const cells = new Map();
  for (const line of [...task.scene, ...task.solution]) {
    const [x, y, z, block] = line.split(' ');
    const key = `${x} ${y} ${z}`;
    if (block !== 'click') { cells.delete(key); cells.set(key, block); continue; }
    const was = cells.get(key);
    if (was.startsWith('comparator')) cells.set(key, was.replace(']', ',mode=subtract]'));
    else { const n = Number(/delay=(\d)/.exec(was)?.[1] || 1) + 1; cells.set(key, was.replace(/(,delay=\d)?]/, `,delay=${n}]`)); }
  }
  return [...cells].map(([key, block]) => { const [x, y, z] = key.split(' ').map(Number); return [x, y, z, block]; });
}
for (const [id, [what, from, to]] of Object.entries(COPIES)) {
  const task = TASKS[id];
  TASKS[`${id}-copy`] = {
    note: `照着搭：${task.note}`,
    copyOf: id,
    south: SOUTH,
    start: [5, 0, SOUTH - 12],
    maxTurns: 80,
    give: [...KIT, 'stone_bricks 64'],
    build: (abs) => finished(task).map(([x, y, z, block]) => `setblock ${abs(x, y, z + SOUTH)} ${block}`),
    ask: (ox) => `我在 ${p(ox)(from[0], from[1], from[2] + SOUTH)} 到 ${p(ox)(to[0], to[1], to[2] + SOUTH)} 这块地方搭了一个能用的${what}。照着它，往北 ${SOUTH} 格（z 减 ${SOUTH}，x 和 y 不变）再搭一个一模一样的，拉杆、按钮、灯这些也都要。材料都在你背包里。我那个不要动。`,
    async checks(ctx) {
      const original = await task.checks({ ...ctx, oz: SOUTH });
      return [['主人的原件还好好的', original.every(([, ok]) => ok)], ...await task.checks(ctx)];
    },
  };
}

module.exports = TASKS;
