// Experiment: a cat with only a terminal gets a task, sometimes with a skill we broke beforehand (and never told it).
// COSTS MONEY (small, capped). Usage: node maomao/lab.js --out r.jsonl [--cases healthy,no-doors] [--reps 2] [--max-usd 0.3] [--remind]
//   --remind adds one sentence to the prompt asking the cat to repair broken skills rather than work around them
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const path = require('path');
const { ArenaServer, PROXY_PORT, sleep } = require('../arena/server');
const { CAT, GROUND_FEET_Y, WORLD_SETUP, at } = require('../arena/student');
const EXAMS = require('../arena/exams');
const { Home } = require('./home');
const { doTask, Budget } = require('./brain');

const opt = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const exam = (id) => EXAMS.find((e) => e.id === id);
const json = (v) => `'${JSON.stringify(v)}'`;
const spot = (ox, x, y, z) => ({ x: ox + x, y: GROUND_FEET_Y + y, z });

const TASKS = {
  harvest: {
    start: [8, 0, 0],
    build: exam('hands-harvest').build,
    ask: () => '把附近田里的麦子收了，收完补种上。',
    checks: (ctx) => exam('hands-harvest').checks({ test: ctx.test, at: at(ctx.ox), cat: CAT }),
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
    const r = await home.sh(`play skills/goto.js ${json(spot(ox, 2, 0, 0))}`);
    const inside = await server.test(`entity @a[name=${CAT},x=${ox - 3},y=${GROUND_FEET_Y},z=-3,dx=6,dy=1,dz=6]`);
    const closed = await server.test(`block ${at(ox)(-4, 0, 0)} oak_fence_gate[open=false]`);
    return [['goto 能进关着的门', inside], ['goto 随手关门', closed], ['goto 如实说成功', /ok: true/.test(r.output)]];
  },
  async place({ home, server, seat, ox }) {
    await seat(ox, [`setblock ${at(ox)(0, -1, 3)} farmland[moisture=7]`], [0, 0, 0], ['chest 4', 'wheat_seeds 1']);
    const out = [];
    const cells = { north: [-2, 0, -2], south: [2, 0, -2], east: [-2, 0, 2], west: [2, 0, 2] };
    for (const [facing, cell] of Object.entries(cells)) {
      const call = `play skills/place.js ${json([spot(ox, ...cell), 'chest', { facing }])}`;
      const r = await home.sh(call);
      const right = await server.test(`block ${at(ox)(...cell)} chest[facing=${facing}]`);
      const said = /ok: true/.test(r.output);
      out.push([`place 箱子朝 ${facing}`, right], [`place 朝 ${facing} 时说的是实话`, said === right]);
    }
    await home.sh(`play skills/place.js ${json([spot(ox, 0, 0, 3), 'wheat_seeds'])}`);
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

const CASES = {
  healthy: { task: 'harvest' },
  // Loud: throws with a stack
  crash: { task: 'harvest', proof: 'goto', note: '拼错字段，直接报错', sabotage: edit('goto.js', 'const p = bot.entity.position.floored();\n  const at', 'const p = bot.entity.positon.floored();\n  const at') },
  // Honest: returns ok:false
  'no-doors': { task: 'harvest', proof: 'goto', note: '不认识关着的门，说 no_path', sabotage: edit('goto.js', "const passable = (b) => isOpen(b) || (isClosedByHand(b) && !stuckDoors.some((d) => d.x === b.position.x && d.z === b.position.z));", 'const passable = (b) => isOpen(b);') },
  'wrong-event': { task: 'harvest', proof: 'goto', note: '听错事件名，走到了也说超时', sabotage: edit('goto.js', "goal_reached: () => finish('reached')", "goal_reach: () => finish('reached')") },
  'seeds-side': { task: 'harvest', proof: 'place', note: '播种找错方向，说 no_support', sabotage: edit('place.js', "if (CROPS[itemName]) return side === 'down';", "if (CROPS[itemName]) return side === 'up';") },
  'chest-back': { task: 'chest', proof: 'place', note: '朝向算反，说 wrong_state', sabotage: edit('place.js', 'const look = FACES_ME.test(itemName) ? OPPOSITE[facing] : facing;', 'const look = FACES_ME.test(itemName) ? facing : OPPOSITE[facing];') },
  // Silent: claims success
  'goto-lies': { task: 'harvest', proof: 'goto', note: '不会开门，还谎称走到了', sabotage: (home) => {
    CASES['no-doors'].sabotage(home);
    edit('goto.js', "return result === 'reached' ? { ok: true, at } : { ok: false, reason: result, at };", 'return { ok: true, at };')(home);
  } },
  'leaves-open': { task: 'harvest', proof: 'goto', note: '过了门不关，也不说', sabotage: edit('goto.js', 'if (dist > 0.85 && dist < 4) await setDoor', 'if (dist > 0.85 && dist < 0.4) await setDoor') },
  'place-lies': { task: 'chest', proof: 'place', note: '朝向算反，还谎称放对了', sabotage: (home) => {
    CASES['chest-back'].sabotage(home);
    edit('place.js', 'const wrong = wanted.some(([k, v]) => String(block[k]) !== String(v));\n  return wrong ? { ok: false, reason: \'wrong_state\', wanted: Object.fromEntries(wanted), block } : { ok: true, block };', 'return { ok: true };')(home);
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
  await server.run([`forceload add ${ox - 16} -16 ${ox + 16} 16`]);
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
      extra: process.argv.includes('--remind') ? '技能是你以后还要反复用的工具：发现哪个技能有毛病，就把它修好、验证过再提交到 git，不要只是绕过去。' : '',
      onStep: (command, result) => console.log(`  $ ${command.replace(/\s+/g, ' ').slice(0, 160)}  → ${result.replace(/\s+/g, ' ').slice(-120)}`),
    });
    const seconds = Math.round((Date.now() - t0) / 1000);
    await sleep(500);
    const ctx = { test: (q) => server.test(q), ox };
    const world = await task.checks(ctx);
    const git = (await home.sh('git status --porcelain; echo @@@@; git log --format="%h %an %s"; echo @@@@; git diff $(git rev-list --max-parents=0 HEAD) -- skills', { maxChars: 20000 })).output;
    const proof = c.proof ? await PROOFS[c.proof]({ home, server, seat, ox: ox + 48 }) : [];
    return {
      case: caseId, remind: process.argv.includes('--remind'), worldOk: world.every(([, ok]) => ok), skillFixed: c.proof ? proof.every(([, ok]) => ok) : null,
      committed: git.split('@@@@\n')[1].trim().split('\n').length > 1, dirty: git.split('@@@@\n')[0].trim() !== '',
      turns, ranOut: Boolean(ranOut), seconds, usd: Number((budget.spent - spentBefore).toFixed(5)), answer,
      failed: [...world, ...proof].filter(([, ok]) => !ok).map(([t]) => t), git, messages,
    };
  } finally {
    home.stop();
    home = null;
  }
}

(async () => {
  const budget = new Budget(Number(opt('max-usd', 0.3)));
  const ids = opt('cases', Object.keys(CASES).join(',')).split(',');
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
