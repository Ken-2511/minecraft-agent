// Keeps one bot logged in and runs the cat's scripts on it, one at a time. Lives inside the sandbox.
const fs = require('fs');
const net = require('net');
const path = require('path');
const util = require('util');
const { Worker } = require('worker_threads');
const mineflayer = require('mineflayer');
const { toNotchianYaw, toNotchianPitch } = require('mineflayer/lib/conversions');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const { createLease, brief, Interrupted } = require('./lease');
const { createLoader } = require('./loader');
const trackChanges = require('./changes');

const SOCKET = '/run/maomao/play.sock';
const HOME = process.env.HOME;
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

// Half the body's width. With the library's 0.3, touching a wall at 2 puts the body at 2.3, and 2.3 - 0.3 is
// 1.9999999999999998: inside the wall, so it can neither jump up nor fall. A value that is exact in binary never rounds.
bot.once('inject_allowed', () => { bot.physics.playerHalfWidth = Math.round(0.3 * 2 ** 20) / 2 ** 20; });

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

// A player has to leave the bed before moving. The library walks off without, and the server goes on taking the body for
// asleep: it can't lie down again, whatever it does
bot.once('inject_allowed', () => {
  const press = bot.setControlState;
  bot.setControlState = (control, state) => {
    if (state && bot.isSleeping) bot.wake();
    press(control, state);
  };
});

let current = null; // the running script: { name, startedAt, lease, fail }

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
  return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map((k) => [k, (after[k] || 0) - (before[k] || 0)]).filter(([, d]) => d));
}

// The prompt: how the body is doing and, if anything, what happened to it since the previous command
let sinceLast = null;
function watchBody() {
  let hp = bot.health;
  bot.on('health', () => {
    if (bot.health < hp) {
      sinceLast.lost += hp - bot.health;
      tellHarm({ lost: hp - bot.health });
    }
    hp = bot.health;
  });
  bot.on('death', () => {
    sinceLast.deaths++;
    tellHarm({ died: true });
  });
  sinceLast = { inventory: inventory(), changes: trackChanges(bot), lost: 0, deaths: 0 };
  // A new day: the clock starts over, by itself or because everybody slept
  let before = bot.time.timeOfDay;
  bot.on('time', () => {
    const now = bot.time.timeOfDay;
    if (before - now > 6000) for (const send of ears) send({ dawn: clock() });
    before = now;
  });
}
const round = (n) => Math.round(n * 10) / 10;
function clock() {
  const minutes = Math.floor(((bot.time.timeOfDay / 1000 + 6) % 24) * 60);
  return [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
function status() {
  const { x, y, z } = bot.entity.position;
  const now = inventory();
  const items = inventoryChange(sinceLast.inventory, now);
  const { lost, deaths } = sinceLast;
  const changed = sinceLast.changes();
  Object.assign(sinceLast, { inventory: now, lost: 0, deaths: 0 });
  return `${JSON.stringify({
    位置: [x, y, z].map(round), 血: Math.round(bot.health), 饱食: bot.food, 手持: bot.heldItem?.name || null, 时间: clock(), 在睡觉: bot.isSleeping,
    ...(Object.keys(items).length && { 背包变化: items }),
    ...(lost && { 掉血: round(lost) }),
    ...(deaths && { 死亡: deaths }),
    ...(current && { 正在跑: `${current.name}，已 ${secs(Date.now() - current.startedAt)} 秒` }),
    ...(changed.length && { 身边方块变化: changed }),
  })}\n`;
}

// Put the body at rest, whatever the script left running
function relax() {
  try { bot.pathfinder.setMovements(new Movements(bot)); } catch {}
  try { bot.pathfinder.setGoal(null); } catch {}
  try { bot.stopDigging(); } catch {}
  try { bot.clearControlStates(); } catch {}
  try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
}

// While a script has the body, others may still look: they get a lease that cannot move it
// look: the script only wants to look, so it leaves the body to others
async function play({ file, source, code, args, cwd, pid, look }, send, onStart) {
  const busy = look ? '--look' : current?.name;
  let over = false;
  const print = (to, data, enc) => { if (!over) send({ to, data, enc }); };
  const complain = (text) => print('err', `${text}\n`);

  let fail;
  let exit;
  const ended = new Promise((resolve, reject) => { fail = reject; exit = (c) => resolve({ exit: c }); });
  ended.catch(() => {});
  const lease = createLease(bot, { onCrash: (e) => fail(e), readOnly: busy });
  const run = { name: file ? path.basename(file) : 'play', startedAt: Date.now(), lease, fail };
  if (!busy) current = run;
  onStart(run);

  let result = 0;
  let loader;
  try {
    if (!busy) process.chdir(cwd);
    loader = createLoader({
      args, cwd, pid, mainFile: file || (source !== undefined ? '-' : undefined), print, crash: (e) => { if (e?.name !== 'Interrupted') fail(e); },
      exit(c) { exit(Number(c) || 0); throw new Interrupted('process.exit'); },
    });
    // Started from its own callback, after an await: node survives the watchdog terminating a microtask, and then only
    // the script dies, not us. A freeze inside an event handler still takes the process down; the supervisor covers that.
    const finished = new Promise((resolve, reject) => {
      setImmediate(async () => {
        await null;
        try {
          const value = await (file ? loader.runFile(lease.bot, file) : source !== undefined ? loader.runSource(lease.bot, source) : loader.runInline(lease.bot, code));
          // Like node, wait for what the script left running without awaiting it
          for (let quiet = 0; quiet < 3 && !over; quiet++) {
            await new Promise((r) => setTimeout(r, 15));
            if (lease.pending.size || loader.timers.size) quiet = -1;
          }
          resolve({ value });
        } catch (e) {
          reject(e);
        }
      });
    });
    const outcome = await Promise.race([finished, ended]);
    if (outcome.value !== undefined) print('out', `${typeof outcome.value === 'string' ? outcome.value : util.inspect(outcome.value, { depth: 5, breakLength: 120, maxArrayLength: 40 })}\n`);
    result = outcome.exit ?? (Number(loader.exitCode()) || 0);
  } catch (e) {
    result = 1;
    if (e?.interrupted) {
      complain(`中断: ${e.message}`);
      if (e.frozenAt) complain(cleanStack(e.frozenAt));
      const now = Date.now();
      const waiting = [...lease.pending];
      for (const c of waiting) complain(`正在等 ${describeCall(c)}，已等 ${secs(now - c.startedAt)} 秒\n${frames(c)}`);
      if (!waiting.length && lease.last && !e.frozenAt) complain(`没有在等 bot 的动作。最后一次调用是 ${secs(now - lease.last.startedAt)} 秒前的 ${describeCall(lease.last)}\n${frames(lease.last)}`);
    } else {
      complain(cleanStack(e?.stack || util.inspect(e)));
    }
  } finally {
    over = true;
    lease.revoke('脚本已经结束');
    loader?.dispose();
    if (!busy) {
      relax();
      process.chdir(HOME);
      await new Promise((r) => setTimeout(r, 60)); // let the last inventory and block packets arrive
      current = null;
    }
  }
  return result;
}

// What is said, by this cat too, what hurts and daybreak goes to whoever listens
const ears = new Set();
function tellHarm({ lost = 0, died = false }) {
  const near = Object.values(bot.entities).filter((e) => e.type === 'hostile')
    .map((e) => ({ name: e.name, distance: Math.round(e.position.distanceTo(bot.entity.position)) }))
    .filter((e) => e.distance <= 16).sort((a, b) => a.distance - b.distance).slice(0, 3);
  for (const send of ears) send({ lost, died, hp: bot.health, near });
}
for (const [event, isPrivate] of [['chat', false], ['whisper', true]]) {
  bot.on(event, (from, text) => { for (const send of ears) send({ from, text, private: isPrivate }); });
}

// The one way to speak, always in public. Whatever one companion says wakes the others, so an hourly allowance keeps them
// from chatting with each other forever; it survives a restart of this process
const HOURLY = 120;
const HOUR = 3600 * 1000;
const TOLD = '/run/maomao/told.json';
const MAX_LENGTH = 200;
let told = [];
try { told = JSON.parse(fs.readFileSync(TOLD, 'utf8')); } catch {}
let nextAt = 0; // the server kicks whoever sends messages in a burst, so they go out a second apart
async function say(message) {
  const text = String(message).replace(/\s+/g, ' ').trim();
  const no = (why) => ({ ok: false, said: `没有发出去：${why}` });
  if (!text) return no('没有内容');
  if (text.length > MAX_LENGTH) return no(`这条有 ${text.length} 字，一条最多 ${MAX_LENGTH} 字`);
  told = told.filter((t) => Date.now() - t < HOUR);
  if (told.length >= HOURLY) return no(`一小时最多说 ${HOURLY} 句，用完了，${Math.ceil((told[0] + HOUR - Date.now()) / 60000)} 分钟后恢复 1 句`);
  told.push(Date.now());
  fs.writeFileSync(TOLD, JSON.stringify(told));
  const left = HOURLY - told.length;
  const wait = nextAt - Date.now();
  nextAt = Math.max(nextAt, Date.now()) + 1000;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  bot.chat(text.replace(/^\//, './'));
  return { ok: true, said: left <= 20 ? `已发出。这一小时还能说 ${left} 句` : '已发出' };
}
bot.once('inject_allowed', () => {
  bot.say = async (text) => { const r = await say(text); if (!r.ok) throw new Error(r.said); return r.said; };
});

function interrupt(run, why) {
  run?.fail(Object.assign(new Error(why), { interrupted: true }));
}

function serve() {
  fs.rmSync(SOCKET, { force: true });
  net.createServer((socket) => {
    const send = (m) => { if (socket.writable) socket.write(`${JSON.stringify(m)}\n`); };
    let buf = '';
    let mine = null;
    socket.on('error', () => {});
    socket.on('close', () => { ears.delete(send); interrupt(mine, 'play 命令被终止'); });
    socket.on('data', async (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const request = JSON.parse(buf.slice(0, buf.indexOf('\n')));
      buf = '';
      if (request.stop) {
        interrupt(mine, 'play 命令被终止');
        return;
      }
      if (request.listen) return ears.add(send);
      if (request.say) {
        send(await say(request.say));
        return socket.end();
      }
      if (request.status) {
        send({ to: 'out', data: status() });
        send({ exit: 0 });
        return socket.end();
      }
      send({ exit: await play(request, send, (run) => { mine = run; }) });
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
  watchBody();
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
