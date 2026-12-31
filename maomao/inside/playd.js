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
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map((k) => [k, (after[k] || 0) - (before[k] || 0)]).filter(([, d]) => d)
    .map(([k, d]) => `${k} ${d > 0 ? '+' : ''}${d}`).join(', ');
}

// The prompt: how the body is doing and what happened to it since the previous command
let sinceLast = null;
function watchBody() {
  const events = [];
  let hp = bot.health;
  bot.on('health', () => {
    if (bot.health < hp) events.push(`受伤 ${(bot.health - hp).toFixed(1)}`);
    hp = bot.health;
  });
  bot.on('death', () => events.push('死亡'));
  sinceLast = { inventory: inventory(), changes: trackChanges(bot), events };
}
function status() {
  const p = bot.entity.position;
  const lines = [`位置 (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})  血 ${Math.round(bot.health)} 饱食 ${bot.food}  手持 ${bot.heldItem?.name || '空'}`];
  const now = inventory();
  const items = inventoryChange(sinceLast.inventory, now);
  sinceLast.inventory = now;
  if (items) lines[0] += `  背包 ${items}`;
  const events = sinceLast.events.splice(0);
  if (events.length) lines[0] += `  期间 ${events.join('、')}`;
  if (current) lines[0] += `  正在跑 ${current.name}（已 ${secs(Date.now() - current.startedAt)} 秒）`;
  const changed = sinceLast.changes();
  if (changed.length) lines.push('身边方块的变化:', ...changed.map((l) => `  ${l}`));
  return `${lines.join('\n')}\n`;
}

// Put the body at rest, whatever the script left running
function relax() {
  try { bot.pathfinder.setMovements(new Movements(bot)); } catch {}
  try { bot.pathfinder.setGoal(null); } catch {}
  try { bot.stopDigging(); } catch {}
  try { bot.clearControlStates(); } catch {}
  try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch {}
}

async function play({ file, source, code, args, cwd, pid }, send) {
  let over = false;
  const print = (to, data, enc) => { if (!over) send({ to, data, enc }); };
  const complain = (text) => print('err', `${text}\n`);

  let fail;
  let exit;
  const ended = new Promise((resolve, reject) => { fail = reject; exit = (c) => resolve({ exit: c }); });
  ended.catch(() => {});
  const lease = createLease(bot, { onCrash: (e) => fail(e) });
  current = { name: file ? path.basename(file) : 'play', startedAt: Date.now(), lease, fail };

  let result = 0;
  let loader;
  try {
    process.chdir(cwd);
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
    relax();
    process.chdir(HOME);
    await new Promise((r) => setTimeout(r, 60)); // let the last inventory and block packets arrive
    current = null;
  }
  return result;
}

// What others say goes to whoever listens
const ears = new Set();
for (const [event, isPrivate] of [['chat', false], ['whisper', true]]) {
  bot.on(event, (from, text) => { if (from !== bot.username) for (const send of ears) send({ from, text, private: isPrivate }); });
}

// The one way to speak: who should hear it is always said. An hourly allowance for everyone but the owner keeps cats
// from chatting with each other forever; it survives a restart of this process
const HOURLY = 60;
const HOUR = 3600 * 1000;
const TOLD = '/run/maomao/told.json';
const MAX_LENGTH = 200;
const OWNER = process.env.OWNER_NAME;
const NICKNAMES = JSON.parse(process.env.CATS || '{}'); // login name → nickname
let told = [];
try { told = JSON.parse(fs.readFileSync(TOLD, 'utf8')); } catch {}
let nextAt = 0; // the server kicks whoever sends messages in a burst, so they go out a second apart
async function tell(to, message) {
  const wait = nextAt - Date.now();
  nextAt = Math.max(nextAt, Date.now()) + 1000;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));

  const text = String(message).replace(/\s+/g, ' ').trim();
  const no = (why) => ({ ok: false, said: `没有送达：${why}` });
  const online = Object.keys(bot.players).filter((n) => n !== bot.username);
  const login = Object.keys(NICKNAMES).find((n) => NICKNAMES[n] === to) || to;
  const name = online.find((n) => n.toLowerCase() === String(login).toLowerCase());
  if (!text) return no('没有内容');
  if (text.length > MAX_LENGTH) return no(`这条有 ${text.length} 字，一条最多 ${MAX_LENGTH} 字`);
  if (to !== 'all' && !name) return no(`${to} 不在线。在线的有 ${online.join('、') || '（没有别人）'}`);
  told = told.filter((t) => Date.now() - t < HOUR);
  const free = to !== 'all' && name === OWNER;
  if (!free) {
    if (told.length >= HOURLY) return no(`一小时最多给 ${OWNER} 以外发 ${HOURLY} 条，用完了，${Math.ceil((told[0] + HOUR - Date.now()) / 60000)} 分钟后恢复 1 条。私聊 ${OWNER} 不受限制`);
    told.push(Date.now());
    fs.writeFileSync(TOLD, JSON.stringify(told));
  }
  bot.chat(to === 'all' ? text.replace(/^\//, './') : `/msg ${name} ${text}`);
  return { ok: true, said: free ? '已送达' : `已送达。这一小时还能给 ${OWNER} 以外发 ${HOURLY - told.length} 条` };
}
bot.once('inject_allowed', () => {
  bot.tell = async (to, text) => { const r = await tell(to, text); if (!r.ok) throw new Error(r.said); return r.said; };
});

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
    socket.on('close', () => { ears.delete(send); if (mine && current === mine) interruptCurrent('play 命令被终止'); });
    socket.on('data', async (d) => {
      buf += d;
      if (!buf.includes('\n')) return;
      const request = JSON.parse(buf.slice(0, buf.indexOf('\n')));
      buf = '';
      if (request.stop) {
        if (mine && current === mine) interruptCurrent('play 命令被终止');
        return;
      }
      if (request.listen) return ears.add(send);
      if (request.tell) {
        send(await tell(request.tell.to, request.tell.text));
        return socket.end();
      }
      if (request.status) {
        send({ to: 'out', data: status() });
        send({ exit: 0 });
        return socket.end();
      }
      if (current) {
        send({ to: 'err', data: `bot 正在跑 ${current.name}（已 ${secs(Date.now() - current.startedAt)} 秒），一次只能跑一个\n` });
        send({ exit: 75 });
        return socket.end();
      }
      const running = play(request, send);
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
