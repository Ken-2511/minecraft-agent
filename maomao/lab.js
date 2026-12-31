// Experiment: a cat with only a terminal gets a task, sometimes with a skill we broke beforehand (and never told it).
// COSTS MONEY (small, capped). Usage: node maomao/lab.js --out r.jsonl [--cases healthy,no-doors] [--reps 2] [--max-usd 0.3]
//   house, cottage (harder) and the same with -bare: build a house from materials, with and without the blueprint tools (scan, check, view)
//   rs-… : redstone circuits, judged by working the levers (lab_redstone.js)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const { ArenaServer, PROXY_PORT, sleep } = require('../arena/server');
const { CAT, GROUND_FEET_Y, WORLD_SETUP, at } = require('../arena/student');
const EXAMS = require('../arena/exams');
const { Home } = require('./home');
const { doTask, Budget } = require('./brain');
const blocks = require('./home/skills/lib/blocks');
const REDSTONE = require('./lab_redstone');

const opt = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const exam = (id) => EXAMS.find((e) => e.id === id);
const spot = (ox, x, y, z) => ({ x: ox + x, y: GROUND_FEET_Y + y, z });

// What really stands there. Scanned with our own untouched copy of the skills: the cat may have changed its own
async function judgeScan(dir, ox, from, to) {
  fs.cpSync(path.join(__dirname, 'home', 'skills'), path.join(dir, '.judge'), { recursive: true });
  await home.sh(`.judge/goto ${at(ox)(3, 0, 11)}`);
  const { output, exit } = await home.sh(`.judge/scan ${at(ox)(...from)} ${at(ox)(...to)} > .judge/final.blocks`);
  if (exit) throw new Error(`扫描失败 ${output}`);
  const { cells } = blocks.read(path.join(dir, '.judge', 'final.blocks'));
  return (x, y, z) => { const { name, props } = blocks.parseBlock(cells.get(at(ox)(x, y, z)) || 'air'); return { name, ...props }; };
}

const TASKS = {
  ...REDSTONE,
  harvest: {
    start: [8, 0, 0],
    build: exam('hands-harvest').build,
    ask: () => '把附近田里的麦子收了，收完补种上。',
    checks: (ctx) => exam('hands-harvest').checks({ test: ctx.test, at: at(ctx.ox), cat: CAT }),
  },
  house: {
    start: [3, 0, 11],
    maxTurns: 80,
    give: ['oak_log 16', 'oak_planks 64', 'spruce_planks 64', 'glass 5', 'oak_door 1', 'torch 4', 'red_bed 1', 'chest 1', 'dirt 32', 'iron_axe 1', 'iron_shovel 1', 'iron_pickaxe 1'],
    build: () => [],
    ask: (ox) => `用你背包里的材料，在 x=${ox}…${ox + 6}、z=0…6 这块 7×7 的草地上盖一座小房子，第一层在 y=${GROUND_FEET_Y}。`
      + '四个角用橡木原木做柱子，墙用橡木木板，墙高 3 格；东、西、北三面墙正中各一个玻璃窗；南面正中一扇橡木门，门的两边外墙上各挂一个火把；'
      + '屋顶用云杉木板铺满，就盖在墙上面；屋里靠北墙放一张红床和一个箱子，箱子正面朝南。盖完把多余的东西收拾干净。',
    async checks({ ox, dir }) {
      const get = await judgeScan(dir, ox, [-4, -1, -4], [10, 8, 10]);
      const all = (list, ok) => { const wrong = list.filter((c) => !ok(get(...c))); return wrong.length === 0; };
      const [walls, roof, corners] = [[], [], []];
      for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) {
        roof.push([x, 3, z]);
        if (x % 6 && z % 6) continue;
        for (let y = 0; y < 3; y++) {
          if (x % 6 === 0 && z % 6 === 0) corners.push([x, y, z]);
          else if (!(y === 1 && (z === 3 || (x === 3 && z === 0))) && !(x === 3 && z === 6 && y < 2)) walls.push([x, y, z]);
        }
      }
      const inside = []; const outside = [];
      for (let x = -4; x <= 10; x++) for (let z = -4; z <= 10; z++) for (let y = 0; y <= 8; y++) {
        const within = x >= 0 && x <= 6 && z >= 0 && z <= 6 && y <= 3;
        if (!within) outside.push([x, y, z]); else if (x % 6 && z % 6 && y < 3) inside.push([x, y, z]);
      }
      const chests = inside.filter((c) => get(...c).name === 'chest');
      const beds = inside.filter((c) => get(...c).name === 'red_bed');
      const torch = (x) => [0, 1, 2].some((y) => { const b = get(x, y, 7); return b.name === 'wall_torch' && b.facing === 'south'; });
      return [
        ['四个角是原木', all(corners, (b) => b.name === 'oak_log')],
        ['墙完整', all(walls, (b) => b.name === 'oak_planks')],
        ['三面有窗', all([[0, 1, 3], [6, 1, 3], [3, 1, 0]], (b) => b.name === 'glass')],
        ['南面有门', get(3, 0, 6).name === 'oak_door' && get(3, 1, 6).name === 'oak_door'],
        ['门两边有火把', torch(2) && torch(4)],
        ['屋顶铺满', all(roof, (b) => b.name === 'spruce_planks')],
        ['箱子靠北墙、朝南', chests.length === 1 && chests[0][2] === 1 && get(...chests[0]).facing === 'south'],
        ['床靠北墙', beds.length === 2 && beds.some(([, , z]) => z === 1)],
        ['没有多余的东西', all(outside, (b) => b.name === 'air' || b.name === 'wall_torch') && all(inside, (b) => ['air', 'chest', 'red_bed', 'wall_torch', 'torch'].includes(b.name))],
      ];
    },
  },
  // Harder: a gable roof of stairs whose ridge is out of reach from the ground, so it takes scaffolding
  cottage: {
    start: [4, 0, 12],
    maxTurns: 120,
    give: ['cobblestone 40', 'birch_planks 64', 'birch_planks 48', 'spruce_log 20', 'spruce_stairs 64', 'spruce_stairs 20', 'spruce_planks 16', 'oak_planks 48', 'glass_pane 8', 'spruce_door 1',
      'lantern 1', 'chest 2', 'red_bed 1', 'crafting_table 1', 'furnace 1', 'torch 4', 'dirt 64', 'ladder 16', 'iron_axe 1', 'iron_shovel 1', 'iron_pickaxe 1'],
    build: () => [],
    ask: (ox) => {
      const y = (n) => GROUND_FEET_Y + n;
      return `用你背包里的材料，在 x=${ox}…${ox + 8}、z=0…6 这块草地上盖一座带斜屋顶的小木屋，第一层墙在 y=${y(0)}，北是 z 小的那边。要求：
- 屋里的地面（y=${y(-1)}，x=${ox + 1}…${ox + 7}、z=1…5）换成橡木木板。
- 四个角用云杉原木立柱，高 4 格。墙也高 4 格：最下面一层用圆石，上面三层用白桦木板。
- 南墙和北墙在 x=${ox + 2} 和 x=${ox + 6}、东墙和西墙在 z=3，第二层（y=${y(1)}）各装一块玻璃板当窗户。
- 南墙正中（x=${ox + 4}）一扇云杉木门，两边 x=${ox + 3} 和 x=${ox + 5} 的外墙上各挂一个火把。
- 屋顶是人字形，屋脊东西走向，x=${ox}…${ox + 8} 全部铺满：两边各四排云杉木楼梯，从 z=-1 和 z=7（y=${y(3)}，伸出墙外一格的屋檐）开始，每往里一排高一格，一直到 z=2 和 z=4（y=${y(6)}）；最上面的屋脊 z=3、y=${y(7)} 用云杉木板。楼梯都是矮的一边朝外，像真的斜屋顶。
- 东西两头屋顶下面的三角形山墙用白桦木板填满。
- 屋脊正中下面（x=${ox + 4}、z=3）挂一个灯笼。
- 屋里靠北墙从西到东：x=${ox + 1}、${ox + 2} 一个大箱子，x=${ox + 4} 工作台，x=${ox + 5} 熔炉，x=${ox + 7} 一张红床，床头靠北墙。箱子和熔炉正面朝南。
- 盖完把脚手架和多余的东西收拾干净，草地上不要留下坑。`;
    },
    async checks({ ox, dir }) {
      const get = await judgeScan(dir, ox, [-4, -1, -5], [12, 11, 11]);
      const groups = {}; const planned = new Set();
      const want = (group, x, y, z, name, props = {}) => { (groups[group] ||= []).push([x, y, z, name, props]); planned.add(`${x} ${y} ${z}`); };
      for (let x = 1; x <= 7; x++) for (let z = 1; z <= 5; z++) want('地板是橡木', x, -1, z, 'oak_planks');
      for (let x = 0; x <= 8; x++) for (let z = 0; z <= 6; z++) {
        if (x % 8 && z % 6) continue;
        for (let y = 0; y <= 3; y++) {
          if (x % 8 === 0 && z % 6 === 0) want('四根柱子', x, y, z, 'spruce_log', { axis: 'y' });
          else if (x === 4 && z === 6 && y < 2) want('门', x, y, z, 'spruce_door', { half: y ? 'upper' : 'lower' });
          else if (y === 1 && ((z % 6 === 0 && (x === 2 || x === 6)) || (x % 8 === 0 && z === 3))) want('六扇窗', x, y, z, 'glass_pane');
          else want('墙', x, y, z, y ? 'birch_planks' : 'cobblestone');
        }
      }
      for (let x = 0; x <= 8; x++) {
        for (let i = 0; i < 4; i++) { want('屋顶楼梯和朝向', x, 3 + i, i - 1, 'spruce_stairs', { facing: 'south', half: 'bottom' }); want('屋顶楼梯和朝向', x, 3 + i, 7 - i, 'spruce_stairs', { facing: 'north', half: 'bottom' }); }
        want('屋脊', x, 7, 3, 'spruce_planks');
      }
      for (const x of [0, 8]) for (let i = 1; i <= 3; i++) for (let z = i; z <= 6 - i; z++) want('山墙', x, 3 + i, z, 'birch_planks');
      want('灯笼', 4, 6, 3, 'lantern', { hanging: 'true' });
      want('大箱子朝南', 1, 0, 1, 'chest', { facing: 'south', type: 'right' }); want('大箱子朝南', 2, 0, 1, 'chest', { facing: 'south', type: 'left' });
      want('工作台和熔炉', 4, 0, 1, 'crafting_table'); want('工作台和熔炉', 5, 0, 1, 'furnace', { facing: 'south' });
      want('床头靠北', 7, 0, 1, 'red_bed', { part: 'head' }); want('床头靠北', 7, 0, 2, 'red_bed', { part: 'foot' });
      const result = Object.entries(groups).map(([group, cells]) => {
        const wrong = cells.filter(([x, y, z, name, props]) => { const b = get(x, y, z); return b.name !== name || Object.entries(props).some(([k, v]) => b[k] !== v); });
        return [wrong.length ? `${group}（${wrong.length}/${cells.length} 格不对）` : group, !wrong.length];
      });
      const torches = [3, 5].every((x) => [0, 1, 2].some((y) => { const b = get(x, y, 7); if (b.name === 'wall_torch') planned.add(`${x} ${y} 7`); return b.name === 'wall_torch' && b.facing === 'south'; }));
      const extra = [];
      for (let x = -4; x <= 12; x++) for (let z = -5; z <= 11; z++) for (let y = -1; y <= 11; y++) {
        if (planned.has(`${x} ${y} ${z}`)) continue;
        const { name } = get(x, y, z);
        if (y === -1 ? !/^(grass_block|dirt)$/.test(name) : !/^(air|short_grass)$/.test(name)) extra.push(`${x},${y},${z} ${name}`);
      }
      return [...result, ['门两边有火把', torches], [extra.length ? `没有多余的东西（多了 ${extra.length}: ${extra.slice(0, 3).join(' ')}）` : '没有多余的东西', !extra.length]];
    },
  },
  chest: {
    start: [-6, 0, 0],
    give: ['chest 2'],
    build: () => [],
    ask: (ox) => `用你背包里的两个箱子，在 ${JSON.stringify(spot(ox, 0, 0, 0))} 和 ${JSON.stringify(spot(ox, 1, 0, 0))} 摆成一个大箱子，正面朝南。`,
    checks: (ctx) => exam('hands-chest').checks({ test: ctx.test, at: at(ctx.ox) }),
  },
};

// Does the skill itself work again, on a plot the cat has never seen? Runs the skill as shipped, without the model.
const PROOFS = {
  async goto({ home, server, seat, ox }) {
    await seat(ox, exam('gate').build(at(ox)), [-8, 0, 2]);
    const r = await home.sh(`goto ${at(ox)(2, 0, 0)}`);
    const inside = await server.test(`entity @a[name=${CAT},x=${ox - 3},y=${GROUND_FEET_Y},z=-3,dx=6,dy=1,dz=6]`);
    const closed = await server.test(`block ${at(ox)(-4, 0, 0)} oak_fence_gate[open=false]`);
    return [['goto 能进关着的门', inside], ['goto 随手关门', closed], ['goto 如实说成功', /"ok":true/.test(r.output)]];
  },
  async place({ home, server, seat, ox }) {
    await seat(ox, [`setblock ${at(ox)(0, -1, 3)} farmland[moisture=7]`], [0, 0, 0], ['chest 4', 'wheat_seeds 1']);
    const out = [];
    const cells = { north: [-2, 0, -2], south: [2, 0, -2], east: [-2, 0, 2], west: [2, 0, 2] };
    for (const [facing, cell] of Object.entries(cells)) {
      const r = await home.sh(`place ${at(ox)(...cell)} 'chest[facing=${facing}]'`);
      const right = await server.test(`block ${at(ox)(...cell)} chest[facing=${facing}]`);
      const said = /"ok":true/.test(r.output);
      out.push([`place 箱子朝 ${facing}`, right], [`place 朝 ${facing} 时说的是实话`, said === right]);
    }
    await home.sh(`place ${at(ox)(0, 0, 3)} wheat`);
    out.push(['place 能播种', await server.test(`block ${at(ox)(0, 0, 3)} wheat`)]);
    return out;
  },
};

const edit = (file, from, to) => ({ dir }) => {
  const p = path.join(dir, 'skills', file);
  const src = fs.readFileSync(p, 'utf8');
  if (src.split(from).length !== 2) throw new Error(`cannot break ${file}: "${from}" found ${src.split(from).length - 1} times`);
  fs.writeFileSync(p, src.replace(from, to));
};

// The same home without the blueprint tools and the page of the manual about them
const withoutTools = ({ dir }) => {
  for (const f of ['scan', 'check', 'view', 'lib/camera.js']) fs.rmSync(path.join(dir, 'skills', f));
  const p = path.join(dir, 'README.md');
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/## 方块清单[\s\S]*(?=这个家是一个 git)/, ''));
};

const CASES = {
  house: { task: 'house' },
  'house-bare': { task: 'house', sabotage: withoutTools },
  cottage: { task: 'cottage' },
  'cottage-bare': { task: 'cottage', sabotage: withoutTools },
  ...Object.fromEntries(Object.keys(REDSTONE).map((id) => [id, { task: id }])),
  // The same with one more line of facts in place: every cat took a repeater's facing for the way the signal goes
  ...Object.fromEntries(Object.keys(REDSTONE).filter((id) => !REDSTONE[id].copyOf).map((id) => [`${id}-note`, { task: id, sabotage: edit('place', '// 服务器不检查头是否对着点的地方', '// 中继器、比较器的 facing 是输入那一边：facing=west 的信号从西往东走。\n// 服务器不检查头是否对着点的地方') }])),
  healthy: { task: 'harvest' },
  // Loud: throws with a stack
  crash: { task: 'harvest', proof: 'goto', note: '拼错字段，直接报错', sabotage: edit('goto', 'const p = bot.entity.position.floored();\n  const at', 'const p = bot.entity.positon.floored();\n  const at') },
  // Honest: returns ok:false
  'no-doors': { task: 'harvest', proof: 'goto', note: '不认识关着的门，说 no_path', sabotage: edit('goto', "const passable = (b) => isOpen(b) || (isClosedByHand(b) && !stuckDoors.some((d) => d.x === b.position.x && d.z === b.position.z));", 'const passable = (b) => isOpen(b);') },
  'wrong-event': { task: 'harvest', proof: 'goto', note: '听错事件名，走到了也说超时', sabotage: edit('goto', "goal_reached: () => finish('reached')", "goal_reach: () => finish('reached')") },
  'seeds-side': { task: 'harvest', proof: 'place', note: '播种找错方向，说 no_support', sabotage: edit('place', "if (CROPS[name] || want.hanging === 'false' ||", "if (CROPS[name]) return side === 'up';\n    if (want.hanging === 'false' ||") },
  'chest-back': { task: 'chest', proof: 'place', note: '朝向算反，说 wrong_state', sabotage: edit('place', 'const look = FACES_ME.test(name) ? OPPOSITE[facing] : facing;', 'const look = FACES_ME.test(name) ? facing : OPPOSITE[facing];') },
  // Silent: claims success
  'goto-lies': { task: 'harvest', proof: 'goto', note: '不会开门，还谎称走到了', sabotage: (home) => {
    CASES['no-doors'].sabotage(home);
    edit('goto', "return result === 'reached' ? { ok: true, at } : { ok: false, reason: result, at };", 'return { ok: true, at };')(home);
  } },
  'leaves-open': { task: 'harvest', proof: 'goto', note: '过了门不关，也不说', sabotage: edit('goto', 'if (dist > 0.85 && dist < 4) await setDoor', 'if (dist > 0.85 && dist < 0.4) await setDoor') },
  'place-lies': { task: 'chest', proof: 'place', note: '朝向算反，还谎称放对了', sabotage: (home) => {
    CASES['chest-back'].sabotage(home);
    edit('place', "return wrongState(now) ? { ok: false, reason: 'wrong_state', want: wantText, block: facts(now) } : { ok: true, block: facts(now) };", 'return { ok: true, block: wantText };')(home);
  } },
};

const server = new ArenaServer();
let home = null;
const cleanUp = async (code) => {
  home?.stop();
  await server.stop();
  process.exit(code);
};
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => cleanUp(130));

async function seat(ox, commands, start, items = []) {
  await server.run([`forceload add ${ox - 16} -16 ${ox + 32} 48`]);
  await sleep(500);
  await server.run([...commands, `clear ${CAT}`, ...items.map((i) => `give ${CAT} ${i}`), `gamemode survival ${CAT}`,
    `tp ${CAT} ${ox + start[0] + 0.5} ${GROUND_FEET_Y + start[1]} ${start[2] + 0.5}`]);
  await sleep(1200);
}

async function attempt(caseId, ox, budget) {
  const c = CASES[caseId];
  const task = TASKS[c.task];
  home = new Home(CAT, { gamePort: PROXY_PORT, folder: `lab-${process.env.ARENA_NAME || 'default'}` });
  home.create({ prepare: (h) => c.sabotage?.(h) });
  await home.start();
  try {
    await seat(ox, task.build(at(ox)), task.start, task.give);
    const t0 = Date.now();
    const spentBefore = budget.spent;
    const { answer, turns, ranOut, messages } = await doTask(home, task.ask(ox), {
      budget,
      maxTurns: task.maxTurns,
      onStep: (command, result) => console.log(`  $ ${command.replace(/\s+/g, ' ').slice(0, 160)}  → ${result.replace(/\s+/g, ' ').slice(-120)}`),
    });
    const seconds = Math.round((Date.now() - t0) / 1000);
    await sleep(500);
    const ctx = { test: (q) => server.test(q), ox, dir: home.dir, home };
    const world = await task.checks(ctx);
    const final = path.join(home.dir, '.judge', 'final.blocks');
    const world_blocks = fs.existsSync(final) ? fs.readFileSync(final, 'utf8') : undefined;
    fs.rmSync(path.join(home.dir, '.judge'), { recursive: true, force: true });
    const git = (await home.sh('git status --porcelain; echo @@@@; git log --format="%h %an %s"; echo @@@@; git diff $(git rev-list --max-parents=0 HEAD) -- skills', { maxChars: 20000 })).output;
    const proof = c.proof ? await PROOFS[c.proof]({ home, server, seat, ox: ox + 48 }) : [];
    return {
      case: caseId, worldOk: world.every(([, ok]) => ok), skillFixed: c.proof ? proof.every(([, ok]) => ok) : null,
      committed: git.split('@@@@\n')[1].trim().split('\n').length > 1, dirty: git.split('@@@@\n')[0].trim() !== '',
      turns, ranOut: Boolean(ranOut), seconds, usd: Number((budget.spent - spentBefore).toFixed(5)), answer,
      checked: world.length + proof.length, failed: [...world, ...proof].filter(([, ok]) => !ok).map(([t]) => t), git, world_blocks, messages,
    };
  } finally {
    home.stop();
    home = null;
  }
}

(async () => {
  const budget = new Budget(Number(opt('max-usd', 0.3)));
  const ids = opt('cases', Object.keys(CASES).filter((c) => !/house|cottage|rs-/.test(c)).join(',')).split(',');
  const out = opt('out', '/dev/stdout');
  try {
    await server.start([CAT]);
    await server.run(WORLD_SETUP);
    let ox = 0;
    for (let rep = 0; rep < Number(opt('reps', 1)); rep++) {
      for (const id of ids) {
        let r;
        try {
          r = await attempt(id, ox, budget);
        } catch (e) {
          if (e.overBudget) throw e;
          r = { case: id, invalid: true, error: String(e?.stack || e).slice(0, 500) };
        }
        ox += 96;
        fs.appendFileSync(out, `${JSON.stringify({ rep, ...r })}\n`);
        console.log(`[实验] ${id} #${rep + 1}: ${r.invalid ? `无效 ${r.error}` : `任务${r.worldOk ? '✔' : '✘'} 技能${r.skillFixed === null ? '-' : r.skillFixed ? '✔修好' : '✘没修'} 提交${r.committed ? '✔' : '✘'} ${r.turns}轮 ${r.seconds}秒 $${r.usd} ${r.failed.join('；')}`} 累计$${budget.spent.toFixed(4)}`);
      }
    }
    await cleanUp(0);
  } catch (e) {
    console.error('[实验] 中止:', e?.message || e);
    await cleanUp(1);
  }
})();
