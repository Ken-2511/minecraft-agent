// Keeps one bot logged in and runs the cat's scripts on it, one at a time. Lives inside the sandbox.
const fs = require('fs');
const net = require('net');
const util = require('util');
const { Worker } = require('worker_threads');
const mineflayer = require('mineflayer');
const { toNotchianYaw, toNotchianPitch } = require('mineflayer/lib/conversions');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const { createLease, brief } = require('./lease');
const { createLoader } = require('./loader');
const trackChanges = require('./changes');

const SOCKET = '/run/maomao/play.sock';
const HOME = '/home/maomao';
const FROZEN_MS = 5000;
Error.stackTraceLimit = 30;

const bot = mineflayer.createBot({
  stream: net.connect('/run/maomao/game.sock'),
  username: process.env.CAT_NAME,
  version: process.env.MC_CLIENT_VERSION || '26.1',
  auth: 'offline',
  hideErrors: true,
});
bot.loadPlugin(pathfinder);

// After every teleport (login and respawn included) Paper silently drops one head turn: the first one of over 10 degrees
// that follows a smaller one. Use that up here with a nod, a turn and back, all within one tick, so no script ever loses
// a turn. Pitch does the small step because yaw may wrap around at 180. Details: arena/repro/rotation.js
bot.on('forcedMove', () => {
  const yaw = Math.fround(toNotchianYaw(bot.entity.yaw));
  const pitch = Math.fround(toNotchianPitch(bot.entity.pitch));
  const nod = pitch > 0 ? pitch - 8 : pitch + 8;
  for (const [y, p] of [[yaw, nod], [yaw + 90, nod], [yaw, pitch]]) {
    bot._client.write('look', { yaw: y, pitch: p, onGround: false, flags: { onGround: false, hasHorizontalCollision: false } });
  }
});

let current = null; // { name, startedAt, lease, fail }

function cleanStack(stack) {
  const lines = String(stack || '').split('\n');
  const kept = lines.filter((l) => !/^\s+at .*(\/opt\/play\/|node:)/.test(l)).map((l) => l.replaceAll(`${HOME}/`, '').replaceAll('/opt/node_modules/', 'node_modules/'));
  return kept.length > 24 ? [...kept.slice(0, 24), `    … 还有 ${kept.length - 24} 行`].join('\n') : kept.join('\n');
}
const frames = (call) => cleanStack(call.stack.split('\n').slice(1).join('\n'));
const describeCall = (c) => `${c.label}(${c.args.map((a) => brief(a)).join(', ')})`;
const secs = (ms) => (ms / 1000).toFixed(1);

function inventory() {
  const m = {};
  for (const i of bot.inventory.items()) m[i.name] = (m[i.name] || 0) + i.count;
  return m;
}
function inventoryChange(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map((k) => [k, (after[k] || 0) - (before[k] || 0)]).filter(([, d]) => d)
    .map(([k, d]) => `${k} ${d > 0 ? '+' : ''}${d}`).join(', ');
}

// Put the body at rest, whatever the script left running
function relax() {
  try { bot.pathfinder.setMovements(new Movements(bot)); } catch {}
  try { bot.pathfinder.setGoal(null); } catch {}
  try { bot.stopDigging(); } catch {}
  try { bot.clearControlStates(); } catch {}
  try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
}

async function play({ file, code, args, timeoutSec, cwd }, print) {
  const startedAt = Date.now();
  const invBefore = inventory();
  const changes = trackChanges(bot);
  const events = [];
  let hp = bot.health;
  const onHealth = () => {
    if (bot.health < hp) events.push(`受伤 ${(bot.health - hp).toFixed(1)}`);
    hp = bot.health;
  };
  const onDeath = () => events.push('死亡');
  bot.on('health', onHealth);
  bot.on('death', onDeath);

  let fail;
  const failed = new Promise((_, reject) => { fail = reject; });
  failed.catch(() => {});
  const lease = createLease(bot, { onCrash: (e) => fail(e) });
  const say = (...a) => print(`${util.format(...a)}\n`);
  const console = { log: say, info: say, warn: say, error: say, debug: say };
  current = { name: file || '-e', startedAt, lease, fail };

  let exit = 0;
  let timer;
  try {
    timer = setTimeout(() => fail(Object.assign(new Error(`超过 ${timeoutSec} 秒`), { interrupted: true })), timeoutSec * 1000);
    // Started from its own callback, after an await: node survives the watchdog terminating a microtask, and then only
    // the script dies, not us. A freeze inside an event handler still takes the process down; the supervisor covers that.
    const finished = new Promise((resolve, reject) => {
      setImmediate(async () => {
        await null;
        try {
          const loader = createLoader(console);
          const main = code !== undefined ? loader.compileInline(code, cwd) : loader.load(loader.resolve(file, cwd));
          if (typeof main !== 'function') throw new Error(`${file} 没有导出函数（module.exports = async (bot, args) => {…}）`);
          resolve(await main(lease.bot, ...(Array.isArray(args) ? args : [args])));
        } catch (e) {
          reject(e);
        }
      });
    });
    const result = await Promise.race([finished, failed]);
    if (result !== undefined) print(`${typeof result === 'string' ? result : util.inspect(result, { depth: 5, breakLength: 120, maxArrayLength: 40 })}\n`);
  } catch (e) {
    exit = 1;
    if (e?.interrupted) {
      print(`中断: ${e.message}\n`);
      if (e.frozenAt) print(`${cleanStack(e.frozenAt)}\n`);
      const now = Date.now();
      const waiting = [...lease.pending];
      for (const c of waiting) print(`正在等 ${describeCall(c)}，已等 ${secs(now - c.startedAt)} 秒\n${frames(c)}\n`);
      if (!waiting.length && lease.last && !e.frozenAt) print(`没有在等 bot 的动作。最后一次调用是 ${secs(now - lease.last.startedAt)} 秒前的 ${describeCall(lease.last)}\n${frames(lease.last)}\n`);
    } else {
      print(`${cleanStack(e?.stack || util.inspect(e))}\n`);
    }
  } finally {
    clearTimeout(timer);
    lease.revoke('脚本已经结束');
    relax();
    bot.removeListener('health', onHealth);
    bot.removeListener('death', onDeath);
    await new Promise((r) => setTimeout(r, 100)); // let the last inventory and block packets arrive
    const p = bot.entity.position;
    const change = inventoryChange(invBefore, inventory());
    print(`[${secs(Date.now() - startedAt)} 秒] 位置 (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})  血 ${Math.round(bot.health)} 饱食 ${bot.food}  手持 ${bot.heldItem?.name || '空'}${change ? `  背包 ${change}` : ''}${events.length ? `  期间 ${events.join('、')}` : ''}\n`);
    const changed = changes();
    if (changed.length) print(`身边方块的变化:\n${changed.map((l) => `  ${l}\n`).join('')}`);
    current = null;
  }
  return exit;
}

function interruptCurrent(why) {
  current?.fail(Object.assign(new Error(why), { interrupted: true }));
}

function serve() {
  fs.rmSync(SOCKET, { force: true });
  net.createServer((socket) => {
    const send = (m) => { if (socket.writable) socket.write(`${JSON.stringify(m)}\n`); };
    let buf = '';
    let mine = null;
    socket.on('error', () => {});
    socket.on('close', () => { if (mine && current === mine) interruptCurrent('play 命令被终止'); });
    socket.on('data', async (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const request = JSON.parse(buf.slice(0, buf.indexOf('\n')));
      buf = '';
      if (request.stop) {
        if (mine && current === mine) interruptCurrent('play 命令被终止');
        return;
      }
      if (current) {
        send({ out: `bot 正在跑 ${current.name}（已 ${secs(Date.now() - current.startedAt)} 秒），一次只能跑一个\n` });
        send({ exit: 2 });
        return socket.end();
      }
      const running = play(request, (out) => send({ out }));
      mine = current;
      send({ exit: await running });
      socket.end();
    });
  }).listen(SOCKET);
}

// Errors that escape a script's promise chain (missing await, timers) belong to that script, not to us
process.on('unhandledRejection', (e) => { if (e?.name !== 'Interrupted') current?.fail(e); });
process.on('uncaughtException', (e) => {
  if (e?.name === 'Interrupted') return; // a timer left over from a script that already ended
  if (current) return current.fail(e);
  console.error('[playd]', e);
});

bot.once('spawn', async () => {
  await bot.waitForChunksToLoad();
  serve();

  const beat = new Int32Array(new SharedArrayBuffer(4));
  setInterval(() => Atomics.add(beat, 0, 1), 200);
  new Worker(require.resolve('./watchdog.js'), { workerData: { beat, frozenMs: FROZEN_MS } })
    .on('message', (frozenAt) => {
      fs.rmSync('/run/maomao/frozen', { force: true });
      current?.fail(Object.assign(new Error(`脚本连续 ${FROZEN_MS / 1000} 秒占着 CPU 没有 await，已强行停掉。当时在`), { interrupted: true, frozenAt }));
    })
    .on('error', (e) => console.error('[watchdog]', e));
});
for (const event of ['kicked', 'error']) bot.on(event, (r) => console.error(`[playd] ${event}`, r?.message || r));
bot.on('end', (r) => {
  console.error('[playd] disconnected', r);
  process.exit(3);
});
