// Puts a fresh exam cat into the arena, wired to the same controller and sandbox the real cat uses.
const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const pvp = require('mineflayer-pvp').plugin;
const minecraftData = require('minecraft-data');
const { BotController } = require('../src/controller');
const { CodeSandbox } = require('../src/sandbox');
const { PROXY_PORT, sleep } = require('./server');

const CAT = 'ExamCat';
const OWNER = process.env.OWNER_NAME || 'YourUsername';
const GROUND_FEET_Y = -60; // default superflat surface

const at = (ox) => (x, y, z) => `${ox + x} ${GROUND_FEET_Y + y} ${z}`;

function connectCat() {
  return new Promise((resolve, reject) => {
    const bot = mineflayer.createBot({
      host: '127.0.0.1', port: PROXY_PORT, username: CAT, auth: 'offline',
      version: process.env.MC_CLIENT_VERSION || '26.1', hideErrors: true,
    });
    bot.loadPlugin(pathfinder);
    bot.loadPlugin(pvp);
    const fail = (why) => { clearTimeout(timer); try { bot.end(); } catch {} reject(new Error(why)); };
    const timer = setTimeout(() => fail('考生 20 秒内没能进入考场'), 20000);
    const onEarlyFail = (r) => fail(`考生连接失败: ${typeof r === 'string' ? r : r?.message || JSON.stringify(r)}`);
    bot.once('error', onEarlyFail);
    bot.once('kicked', onEarlyFail);
    bot.once('spawn', () => {
      clearTimeout(timer);
      bot.on('error', (e) => console.error('[考生]', e?.message || e));
      resolve(bot);
    });
  });
}

// Seat the cat for one exam on the plot at ox. The caller must bot.quit() afterwards.
async function seatCat(server, exam, ox) {
  const bot = await connectCat().catch(async (e) => {
    console.warn(`[考场] ${e.message}，重试一次`); // logging in isn't what the exams measure
    await sleep(2000);
    return connectCat();
  });
  const controller = new BotController(bot, minecraftData(bot.version), OWNER);
  const sandbox = new CodeSandbox();
  await server.run([
    `clear ${CAT}`, ...(exam.give || []).map((item) => `give ${CAT} ${item}`), `gamemode survival ${CAT}`,
    `tp ${CAT} ${ox + exam.start[0] + 0.5} ${GROUND_FEET_Y + exam.start[1]} ${exam.start[2] + 0.5}`,
  ]);
  await sleep(1000);
  await bot.waitForChunksToLoad();

  const timed = async (fn) => {
    const t0 = Date.now();
    const receipt = await fn();
    return { ...receipt, seconds: Number(((Date.now() - t0) / 1000).toFixed(1)) };
  };
  const ctx = {
    at: at(ox),
    cat: CAT,
    pos: (x, y, z) => ({ x: ox + x, y: GROUND_FEET_Y + y, z }),
    box: ([x1, y1, z1], [x2, y2, z2]) => `@a[name=${CAT},x=${ox + x1},y=${GROUND_FEET_Y + y1},z=${z1},dx=${x2 - x1},dy=${y2 - y1},dz=${z2 - z1}]`,
    test: (c) => server.test(c),
    code: (src, args) => timed(() => sandbox.executeCode(controller, src, { args })),
    skill: (name, args) => timed(() => sandbox.runSkill(controller, name, () => {}, args)),
  };
  return { bot, controller, sandbox, ctx };
}

const WORLD_SETUP = [
  'gamerule advance_time false', 'gamerule advance_weather false', 'gamerule spawn_mobs false',
  'gamerule random_tick_speed 0', 'time set noon', 'weather clear',
];

module.exports = { CAT, OWNER, GROUND_FEET_Y, WORLD_SETUP, at, seatCat };
