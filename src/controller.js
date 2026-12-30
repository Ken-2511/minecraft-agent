const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const { Movements } = require('mineflayer-pathfinder');
const { HOSTILE_MOBS, PASSIVE_MOBS, isOpenPortalBlock, isClosedHandDoor, isIrrigationWater } = require('./utils');
const navigation = require('./modules/navigation');
const interaction = require('./modules/interaction');
const storage = require('./modules/storage');
const combat = require('./modules/combat');
const hands = require('./modules/hands');

function computeOpenPortalCenter(block, bx, by, bz) {
  let ox = 0.5;
  let oz = 0.5;
  if (isClosedHandDoor(block)) return { x: bx + ox, y: by, z: bz + oz };
  const shapes = Array.isArray(block?.shapes) ? block.shapes : [];
  if (shapes.length > 0) {
    const s = shapes[0]; // [minX, minY, minZ, maxX, maxY, maxZ]
    const spanX = s[3] - s[0];
    const spanZ = s[5] - s[2];
    if (spanX < 0.5 && spanZ > 0.5) {
      ox = s[0] < 0.5 ? (s[3] + 1) / 2 : s[0] / 2;
    } else if (spanZ < 0.5 && spanX > 0.5) {
      oz = s[2] < 0.5 ? (s[5] + 1) / 2 : s[2] / 2;
    }
  }
  return { x: bx + ox, y: by, z: bz + oz };
}

const NOTES_FILE = path.join(__dirname, '..', 'notes.json');

function chatSafe(bot, text) {
  if (!text) return;
  const cleaned = String(text).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return;
  const maxLen = 180;
  for (let i = 0; i < cleaned.length; i += maxLen) {
    bot.chat(cleaned.slice(i, i + maxLen));
  }
}

class BotController {
  constructor(bot, mcData, ownerName) {
    this.bot = bot;
    this.mcData = mcData;
    this.ownerName = ownerName;
    this.cancelled = false;
    this.taskToken = 0;
    this.bgTask = null;
    this.mode = 'idle';
    this.eatBusy = false;
    this._actionLock = null; // { name, token, promise }
    this._eventSink = null;
    this._lastHealth = typeof bot.health === 'number' ? bot.health : 20;

    const defaultMove = new Movements(bot, mcData);
    defaultMove.canDig = false;
    defaultMove.allow1by1towers = false;
    defaultMove.scafoldingBlocks = [];
    if (mcData.blocksByName.lily_pad) {
      defaultMove.blocksToAvoid.add(mcData.blocksByName.lily_pad.id);
    }

    // Open doors and gates are passable; closed ones too while gotoGoal is walking, because it opens them on the way
    this.walkThroughDoors = false;
    this.stuckDoors = new Set(); // doors that refused to open during the current walk
    const isPassableDoor = (b) => isOpenPortalBlock(b)
      || (this.walkThroughDoors && isClosedHandDoor(b) && !this.stuckDoors.has(`${b.position.x},${b.position.y},${b.position.z}`));
    defaultMove.exclusionAreasStep.push((b) => (isClosedHandDoor(b) ? 2 : 0)); // slight detour beats opening a door
    const origGetBlock = defaultMove.getBlock.bind(defaultMove);
    defaultMove.getBlock = (pos, dx, dy, dz) => {
      const b = origGetBlock(pos, dx, dy, dz);
      if (isPassableDoor(b)) {
        b.safe = !defaultMove.blocksToAvoid.has(b.type);
        b.physical = false;
        b.height = (pos ? pos.y : 0) + dy;
      }
      return b;
    };

    // Landing from a jump turns farmland back into dirt: never leap onto or off it, and stay out of irrigation holes
    // (the only way out of one is to jump)
    const isFarmland = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false)?.name === 'farmland';
    const origParkour = defaultMove.getMoveParkourForward.bind(defaultMove);
    defaultMove.getMoveParkourForward = (node, dir, neighbors) => {
      if (isFarmland(node.x, node.y - 1, node.z)) return;
      const found = [];
      origParkour(node, dir, found);
      neighbors.push(...found.filter((n) => !isFarmland(n.x, n.y - 1, n.z)));
    };
    defaultMove.exclusionAreasStep.push((b) => (b.name === 'water' && isIrrigationWater(bot, b.position) ? 30 : 0));

    // Fix mineflayer-pathfinder postProcessPath() shifting open-door waypoints +1 onto y+1
    const fixOpenDoorWaypoints = (nodes) => {
      if (!Array.isArray(nodes)) return;
      for (const node of nodes) {
        if (!node || (node.toBreak && node.toBreak.length > 0) || (node.toPlace && node.toPlace.length > 0)) continue;
        const bx = Math.floor(node.x);
        const by = Math.floor(node.y);
        const bz = Math.floor(node.z);
        const atCur = bot.blockAt(new Vec3(bx, by, bz));
        const below = bot.blockAt(new Vec3(bx, by - 1, bz));
        if (isPassableDoor(below)) {
          const center = computeOpenPortalCenter(below, bx, by - 1, bz);
          node.x = center.x;
          node.y = center.y;
          node.z = center.z;
        } else if (isPassableDoor(atCur)) {
          const center = computeOpenPortalCenter(atCur, bx, by, bz);
          node.x = center.x;
          node.y = center.y;
          node.z = center.z;
        }
      }
    };

    if (typeof bot.pathfinder.getPathFromTo === 'function' && !bot.pathfinder._openDoorPatched) {
      bot.pathfinder._openDoorPatched = true;
      const origGetPathFromTo = bot.pathfinder.getPathFromTo.bind(bot.pathfinder);
      bot.pathfinder.getPathFromTo = function* (movements, startPos, goal, options) {
        const gen = origGetPathFromTo(movements, startPos, goal, options);
        for (const step of gen) {
          if (step?.result?.path) fixOpenDoorWaypoints(step.result.path);
          yield step;
        }
      };
    }
    if (typeof bot.on === 'function') {
      bot.on('path_update', (results) => {
        if (results?.path) fixOpenDoorWaypoints(results.path);
      });
      bot.on('health', () => {
        const cur = Number(bot.health ?? 20);
        const delta = cur - this._lastHealth;
        this._lastHealth = cur;
        if (delta <= -1 && this._eventSink) {
          this._eventSink({
            type: 'hurt',
            hp: Math.round(cur),
            delta: Math.round(delta),
            text: `受伤 ${Math.round(delta)}hp (剩余 ${Math.round(cur)}/20)`,
          });
        }
      });
      bot.on('death', () => {
        const p = bot.entity?.position;
        const at = p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null;
        if (this._eventSink) {
          this._eventSink({
            type: 'death',
            at,
            text: at ? `角色死亡于 (${at.x},${at.y},${at.z})` : '角色死亡',
          });
        }
      });
    }

    this.movements = defaultMove;
    // Cap per-tick A* CPU slice to 10ms so concurrent swarm bots don't stall the 50ms Node physics tick
    bot.pathfinder.tickTimeout = 10;
    bot.pathfinder.setMovements(defaultMove);
  }

  get actionBusy() {
    return Boolean(this._actionLock);
  }

  get _activeAction() {
    return this._actionLock?.name || null;
  }

  isCancelled(token) {
    if (token !== undefined && token !== null) {
      return Boolean(this.cancelled || this.taskToken !== token);
    }
    return Boolean(this.cancelled);
  }

  async runExclusive(actionName, token, fn) {
    if (this._actionLock) {
      if (this._actionLock.token === token) {
        throw new Error(`上一个动作 ${this._actionLock.name} 尚未完成（是不是漏写了 await？禁止并发调用世界动作）`);
      }
      // Lock belongs to a stale/cancelled previous task: wait briefly for it to wind down cleanly
      await Promise.race([
        this._actionLock.promise.catch(() => {}),
        new Promise((r) => setTimeout(r, 2500)),
      ]);
      if (this._actionLock && this._actionLock.token !== token) {
        this._actionLock = null;
      }
    }
    let release;
    const done = new Promise((r) => { release = r; });
    const lock = { name: actionName, token, promise: done };
    this._actionLock = lock;
    try {
      return await fn();
    } finally {
      if (this._actionLock === lock) this._actionLock = null;
      release();
    }
  }

  cancelCurrentTask() {
    this.taskToken++;
    this.bgTask = null;
    this.cancelled = true;
    this.mode = 'idle';
    try { this.bot.pathfinder.setGoal(null); } catch {}
    try { this.bot.pvp.stop(); } catch {}
    try { this.bot.stopDigging(); } catch {}
    try { this.bot.clearControlStates(); } catch {}
  }

  stopAll() {
    const hadBg = this.bgTask?.name;
    this.cancelCurrentTask();
    return {
      ok: true,
      message: hadBg ? `已停止后台任务「${hadBg}」及当前所有动作。` : '已停止当前所有动作。',
    };
  }

  getFlooredPos() {
    const p = this.bot.entity?.position;
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null;
  }

  loadNotes() {
    try {
      if (fs.existsSync(NOTES_FILE)) {
        const arr = JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8'));
        if (Array.isArray(arr)) return arr.filter((x) => typeof x === 'string' && x.trim());
      }
    } catch {}
    return [];
  }

  saveNotes(notes) {
    fs.writeFileSync(NOTES_FILE, JSON.stringify(notes.slice(-30), null, 2));
  }

  addNote(text) {
    const clean = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
    if (!clean) return { ok: false, error: '笔记内容不能为空。' };
    const notes = this.loadNotes();
    if (!notes.includes(clean)) {
      notes.push(clean);
      this.saveNotes(notes);
    }
    return { ok: true, notes, message: `记在小本本上啦：「${clean}」` };
  }

  removeNote(query) {
    const q = String(query || '').trim();
    if (!q) return { ok: false, error: '请说明要删哪条笔记（序号或关键词）。' };
    const notes = this.loadNotes();
    let idx = -1;
    if (/^\d+$/.test(q)) {
      const n = Number(q) - 1;
      if (n >= 0 && n < notes.length) idx = n;
    } else {
      idx = notes.findIndex((n) => n === q);
      if (idx === -1) idx = notes.findIndex((n) => n.includes(q));
    }
    if (idx === -1) return { ok: false, error: `小本本里没找到匹配“${q}”的笔记。` };
    const [removed] = notes.splice(idx, 1);
    this.saveNotes(notes);
    return { ok: true, notes, message: `已划掉笔记：「${removed}」` };
  }

  listNotes() {
    const notes = this.loadNotes();
    if (!notes.length) return { ok: true, notes: [], message: '小本本目前是空的。' };
    return {
      ok: true,
      notes,
      message: `小本本(${notes.length}条)：${notes.map((n, i) => `${i + 1}.${n}`).join('；')}`,
    };
  }

  getSurroundingsSummary() {
    const pos = this.bot.entity?.position;
    if (!pos) return '';
    const parts = [this.bot.time?.isDay === false ? '黑夜' : '白天'];
    if (this.bot.isRaining) parts.push('下雨');

    const checkBlock = (label, names) => {
      const ids = names.map((n) => this.mcData.blocksByName[n]?.id).filter((id) => id !== undefined);
      if (!ids.length) return;
      const found = this.bot.findBlock({ matching: ids, maxDistance: 14 });
      if (found) parts.push(label);
    };
    checkBlock('箱子', ['chest', 'trapped_chest', 'barrel']);
    checkBlock('熔炉', ['furnace', 'blast_furnace', 'smoker']);
    checkBlock('工作台', ['crafting_table']);
    checkBlock('农田', ['farmland']);
    checkBlock('床', Object.keys(this.mcData.blocksByName).filter((n) => n.endsWith('_bed')));

    const mobCounts = {};
    for (const e of Object.values(this.bot.entities)) {
      if (!e || !e.position || e === this.bot.entity) continue;
      if (e.position.distanceTo(pos) > 16) continue;
      if (PASSIVE_MOBS.has(e.name)) mobCounts[e.name] = (mobCounts[e.name] || 0) + 1;
    }
    const animals = Object.entries(mobCounts).slice(0, 4).map(([k, v]) => `${k}x${v}`);
    if (animals.length) parts.push(`动物:${animals.join(',')}`);
    return parts.join(' ');
  }

  getBgTaskSummary() {
    if (!this.bgTask) return null;
    const mins = Math.max(0, Math.round((Date.now() - this.bgTask.startedAt) / 60000));
    return {
      name: this.bgTask.name,
      description: this.bgTask.description,
      status: this.bgTask.status || '运行中',
      minutes: mins,
    };
  }

  getStatus() {
    const pos = this.bot.entity?.position;
    const invSummary = {};
    for (const item of this.bot.inventory.items()) {
      invSummary[item.name] = (invSummary[item.name] || 0) + item.count;
    }
    const nearbyPlayers = Object.values(this.bot.players)
      .filter((p) => p.username !== this.bot.username && p.entity && pos)
      .map((p) => ({ name: p.username, distance: Number(p.entity.position.distanceTo(pos).toFixed(1)) }));
    const nearbyHostiles = Object.values(this.bot.entities)
      .filter((e) => e && e.position && pos && HOSTILE_MOBS.has(e.name) && e.position.distanceTo(pos) <= 20)
      .map((e) => ({ name: e.name, distance: Number(e.position.distanceTo(pos).toFixed(1)) }))
      .slice(0, 8);

    return {
      ok: true,
      name: this.bot.username,
      owner: this.ownerName,
      mode: this.bgTask ? `bg:${this.bgTask.name}` : this.mode,
      bgTask: this.getBgTaskSummary(),
      health: Math.round(this.bot.health ?? 20),
      food: Math.round(this.bot.food ?? 20),
      position: this.getFlooredPos(),
      isDay: this.bot.time?.isDay ?? true,
      surroundings: this.getSurroundingsSummary(),
      inventory: invSummary,
      landmarks: Object.keys(this.loadLandmarks()),
      notes: this.loadNotes(),
      nearbyPlayers,
      nearbyHostiles,
    };
  }
}

Object.assign(BotController.prototype, navigation, interaction, storage, combat, hands);

module.exports = { BotController, chatSafe, HOSTILE_MOBS };
