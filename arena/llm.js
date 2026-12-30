// Lets the real model solve tasks with two different instruction sets and compares them. COSTS MONEY (small, capped).
// Usage: node arena/llm.js --reps 5 --out result.jsonl [--only chest,wall] [--modes old,new,raw,mix] [--max-usd 0.25]
//   old = our api.*        new = crosshair + left/right click prototype
//   raw = plain Mineflayer  mix = plain Mineflayer plus our goto/place/dig/pickup
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const { SANDBOX_API_DOCS } = require('../src/sandbox');
const { TOOL_DEFINITIONS } = require('../src/agent');
const { ArenaServer, sleep } = require('./server');
const { CAT, OWNER, WORLD_SETUP, at, seatCat } = require('./student');
const { Vec3 } = require('vec3');
const { goals, Movements } = require('mineflayer-pathfinder');
const EXAMS = require('./exams');

const opt = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const REPS = Number(opt('reps', 1));
const MAX_USD = Number(opt('max-usd', 0.25));
const MAX_TURNS = 12;
const OUT = opt('out', '/dev/stdout');
const MODEL = process.env.OPENROUTER_MODEL;
const BASE_URL = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');

const exam = (id) => EXAMS.find((e) => e.id === id);
const TASKS = {
  chest: {
    ...exam('hands-chest'),
    ask: ({ pos }) => `背包里有 2 个箱子。请放在 ${JSON.stringify(pos(0, 0, 0))} 和 ${JSON.stringify(pos(1, 0, 0))} 这两格，要并成一个大箱子，正面朝南。`,
  },
  wall: {
    start: [-6, 0, 2],
    give: ['oak_planks 16'],
    build: () => [],
    ask: ({ pos }) => `背包里有橡木木板。请砌一面墙：3 格宽、2 格高，x 从 ${pos(0, 0, 0).x} 到 ${pos(2, 0, 0).x}，y 从 ${pos(0, 0, 0).y} 到 ${pos(0, 1, 0).y}，z=${pos(0, 0, 0).z}。`,
    checks: async ({ test, at: a }) => {
      let n = 0;
      for (const x of [0, 1, 2]) for (const y of [0, 1]) if (await test(`block ${a(x, y, 0)} oak_planks`)) n++;
      return [[`6 格墙都砌好了（${n}/6）`, n === 6]];
    },
  },
  hut: {
    start: [-5, 0, 7],
    give: ['oak_planks 128', 'oak_door 1'],
    turns: 20,
    build: () => [],
    ask: ({ pos }) => {
      const a = pos(0, 0, 0);
      const b = pos(4, 0, 4);
      return `背包里有橡木木板和一扇橡木门。请盖一间小屋：占地 x ${a.x}~${b.x}、z ${a.z}~${b.z}（5x5），四周墙高 3 格（y ${a.y}~${a.y + 2}），屋顶是 y=${a.y + 3} 的 5x5 木板，屋内 3x3 要空着。南墙正中 x=${a.x + 2}, z=${b.z} 装门（占 y ${a.y}~${a.y + 1}）。不需要地板。`;
    },
    checks: async ({ test, at: a }) => {
      let [walls, roof, inside] = [0, 0, 0];
      for (let x = 0; x < 5; x++) {
        for (let z = 0; z < 5; z++) {
          if (await test(`block ${a(x, 3, z)} oak_planks`)) roof++;
          const edge = x === 0 || x === 4 || z === 0 || z === 4;
          for (let y = 0; y < 3; y++) {
            if (x === 2 && z === 4 && y < 2) continue;
            if (edge) walls += Number(await test(`block ${a(x, y, z)} oak_planks`));
            else inside += Number(await test(`block ${a(x, y, z)} air`));
          }
        }
      }
      return [
        [`墙完整（${walls}/46）`, walls === 46],
        [`屋顶完整（${roof}/25）`, roof === 25],
        [`屋内是空的（${inside}/27）`, inside === 27],
        ['门装好了', await test(`block ${a(2, 0, 4)} oak_door[half=lower]`) && await test(`block ${a(2, 1, 4)} oak_door[half=upper]`)],
      ];
    },
  },
  harvest: {
    ...exam('hands-harvest'),
    ask: ({ pos }) => `${JSON.stringify(pos(0, 0, 0))} 附近的篱笆里有一小块成熟小麦。请全部收掉、把小麦捡进背包，并在原来的格子补种，最后保证栅栏门是关着的。`,
  },
};

const OLD_ONLY = ['lookAt', 'dig', 'place', 'useBlock', 'useItem', 'useEntity', 'equip', 'eat'];
const NEW_ONLY = ['look', 'leftClick', 'rightClick', 'hold'];
const NEW_DOCS = `
- 像玩家一样动手（async；只会点到准星上的东西，不会自动走近，方块距离上限 4.5 格）:
  await api.look(target, {face?}?) -> {ok, hit:{name,x,y,z}|{entity,id}|null, face, dist, placeAt, facing}（转头看方块或实体；face 可选 'up'|'down'|'north'|'south'|'east'|'west' 指定看哪一面；hit 是准星实际落在什么上，ok:false 表示被别的东西挡住或太远；placeAt 是此刻右键放方块会落在的格子；facing 是你面朝的方向）
  await api.leftClick() -> {ok, hit, after}（左键：打一下实体，或按住直到挖掉准星上的方块）
  await api.rightClick({sneak=false}?) -> {ok, hit, placeAt, changed?, opened?}（右键：放方块/用工具/开关门/播种/吃东西；changed 列出实际发生变化的方块及其状态）
  await api.hold(item) -> {ok, item}（把物品拿到手上）`;

const MIX_API = ['goto', 'place', 'dig', 'pickup'];
const RAW_DOCS = `代码里可直接使用（不要 require）：
- bot：真正的 Mineflayer 4.39 bot（版本 26.1），已加载 mineflayer-pathfinder（bot.pathfinder.goto 等可用，已设好默认 Movements：不挖方块、不搭方块）
- Vec3、goals、Movements、mcData（minecraft-data）、sleep(ms)
代码在 async 函数体里运行，单次最多 60 秒，最后 return 简洁 JSON。方块/物品用标准英文 ID。`;

function docsFor(mode) {
  if (mode === 'old') return SANDBOX_API_DOCS;
  if (mode === 'raw') return RAW_DOCS;
  if (mode === 'mix') {
    const lines = SANDBOX_API_DOCS.split('\n').filter((l) => MIX_API.some((n) => l.startsWith(`  await api.${n}(`)));
    return `${RAW_DOCS}\n另外有几个可靠的辅助函数（async，返回 {ok, reason?, ...}，pos 是方块整数坐标 {x,y,z}，会自动走近）：\n${lines.join('\n')}`;
  }
  const lines = SANDBOX_API_DOCS.split('\n').filter((l) => !OLD_ONLY.some((n) => l.startsWith(`  await api.${n}(`)));
  const i = lines.findIndex((l) => l.startsWith('- 方块/物品/实体/容器'));
  lines.splice(i, 0, ...NEW_DOCS.trim().split('\n'));
  return lines.join('\n');
}

const RUN_CODE = TOOL_DEFINITIONS.find((t) => t.function.name === 'run_code');
const RUN_BOT_CODE = {
  type: 'function',
  function: {
    name: 'run_code',
    description: '运行一段 JS 代码操控 Minecraft 里的 bot，返回执行收据 {status, result, error?, inv(背包变化), pos}。',
    parameters: { type: 'object', properties: { code: { type: 'string', description: 'async 函数体，最后 return 简洁 JSON' } }, required: ['code'] },
  },
};
const usesBot = (mode) => mode === 'raw' || mode === 'mix';
let spent = 0;

async function askModel(messages, mode) {
  if (spent >= MAX_USD) throw Object.assign(new Error('达到费用上限'), { fatal: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL, messages, temperature: 0.5, tools: [usesBot(mode) ? RUN_BOT_CODE : RUN_CODE],
          ...(process.env.OPENROUTER_REASONING_EFFORT ? { reasoning: { effort: process.env.OPENROUTER_REASONING_EFFORT } } : {}),
        }),
        signal: AbortSignal.timeout(90000),
      });
      const data = await res.json();
      if (!res.ok || !data.choices?.[0]?.message) throw new Error(`HTTP ${res.status} ${JSON.stringify(data.error || data).slice(0, 200)}`);
      spent += Number(data.usage?.cost) || 0;
      return data.choices[0].message;
    } catch (e) {
      if (attempt >= 2) throw e;
      await sleep(3000 * (attempt + 1));
    }
  }
}

async function attempt(server, taskId, mode, ox) {
  const task = TASKS[taskId];
  await server.run([`forceload add ${ox - 16} -16 ${ox + 16} 16`]);
  await sleep(800);
  await server.run(task.build(at(ox)));
  const { bot, controller, sandbox, ctx } = await seatCat(server, task, ox);
  // Each side only gets its own instruction set
  const createApi = sandbox.createSafeApi.bind(sandbox);
  const banned = {
    has: (prop) => {
      if (mode === 'old') return NEW_ONLY.includes(prop);
      if (mode === 'new') return OLD_ONLY.includes(prop);
      return typeof prop === 'string' && !(mode === 'mix' && MIX_API.includes(prop));
    },
  };
  let prelude = '';
  if (usesBot(mode)) {
    sandbox.createFakeBotProxy = () => bot; // arena only: no strangers, no chat, nothing but this task in the prompt
    bot.arenaLib = { Vec3, goals, Movements, mcData: controller.mcData, sleep, setTimeout, clearTimeout };
    prelude = 'const { Vec3, goals, Movements, mcData, sleep, setTimeout, clearTimeout } = bot.arenaLib;\n';
  }
  sandbox.createSafeApi = (...a) => new Proxy(createApi(...a), {
    get(t, prop) {
      if (banned.has(prop)) throw new Error(`不存在 api.${String(prop)}，请只用说明书里列出的指令`);
      return t[prop];
    },
  });

  const me = ctx.pos(...task.start);
  const messages = [
    { role: 'system', content: `你是 Minecraft 里的 AI 玩家，通过 run_code 工具写 JS 操作世界。本次没有技能库，不要 require，也不要保存技能。每次执行后核对收据；没做好就继续修正。确认完成或确定做不到时，不再调用工具，直接回复一句话，以【成功】或【失败】开头。\n${docsFor(mode)}` },
    { role: 'user', content: `你在 (${me.x},${me.y},${me.z})，周围是平地。${task.ask(ctx)}` },
  ];
  const t0 = Date.now();
  let calls = 0;
  let scripts = 0;
  let codeChars = 0;
  let final = '';
  try {
    while (calls < (task.turns || MAX_TURNS)) {
      const msg = await askModel(messages, mode);
      calls++;
      messages.push({ role: 'assistant', content: msg.content || '', ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
      if (!msg.tool_calls?.length) { final = msg.content || ''; break; }
      for (const call of msg.tool_calls) {
        let args = {};
        try { args = JSON.parse(call.function.arguments); } catch {}
        scripts++;
        codeChars += (args.code || '').length;
        const receipt = await sandbox.executeCode(controller, args.code ? prelude + args.code : '', { args: args.args || {} });
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(receipt).slice(0, 4000) });
      }
    }
    await sleep(500);
    const checks = await task.checks(ctx);
    const passed = checks.every(([, ok]) => ok);
    const claimed = final.includes('【成功】') ? 'success' : final.includes('【失败】') ? 'failure' : 'none';
    return { task: taskId, mode, passed, claimed, calls, scripts, codeChars, seconds: Math.round((Date.now() - t0) / 1000), failedChecks: checks.filter(([, ok]) => !ok).map(([t]) => t), messages: messages.slice(1) };
  } finally {
    bot.quit();
  }
}

(async () => {
  const server = new ArenaServer();
  const stop = async (code) => { await server.stop(); process.exit(code); };
  process.on('SIGINT', () => stop(130));
  process.on('SIGTERM', () => stop(143));
  try {
    await server.start([CAT, OWNER]);
    await server.run(WORLD_SETUP);
    const ids = opt('only', Object.keys(TASKS).join(',')).split(',');
    const modes = opt('modes', 'old,new').split(',');
    let plot = 0;
    for (let rep = 0; rep < REPS; rep++) {
      for (const id of ids) {
        for (const mode of modes.map((_, i) => modes[(i + rep) % modes.length])) {
          let r;
          try {
            r = await attempt(server, id, mode, 48 * plot++);
          } catch (e) {
            if (e.fatal) throw e;
            r = { task: id, mode, invalid: true, error: String(e?.message || e) };
          }
          fs.appendFileSync(OUT, `${JSON.stringify({ rep, ...r })}\n`);
          console.log(`[对比] ${id}/${mode} #${rep + 1}: ${r.invalid ? `无效 ${r.error}` : `${r.passed ? '通过' : '没通过'} 自称=${r.claimed} 调用=${r.calls} ${r.seconds}秒 ${r.failedChecks.join('；')}`} 累计$${spent.toFixed(4)}`);
        }
      }
    }
    await stop(0);
  } catch (e) {
    console.error('[对比] 中止:', e?.message || e);
    await stop(1);
  }
})();
