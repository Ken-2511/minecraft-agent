const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const { Movements } = require('mineflayer-pathfinder');
const navigation = require('./modules/navigation');
const interaction = require('./modules/interaction');
const storage = require('./modules/storage');
const combat = require('./modules/combat');

function isOpenPortalBlock(b) {
  if (!b || !b.name) return false;
  const isDoorOrGate = (b.name.endsWith('_door') && !b.name.endsWith('trapdoor')) || b.name.endsWith('_fence_gate');
  if (!isDoorOrGate) return false;
  try {
    const props = typeof b.getProperties === 'function' ? b.getProperties() : b.properties;
    return props?.open === true || props?.open === 'true';
  } catch {
    return false;
  }
}

function computeOpenPortalCenter(block, bx, by, bz) {
  let ox = 0.5;
  let oz = 0.5;
  const shapes = Array.isArray(block?.shapes) ? block.shapes : [];
  if (shapes.length > 0) {
    const s = shapes[0]; // [minX, minY, minZ, maxX, maxY, maxZ]
    const spanX = s[3] - s[0];
    const spanZ = s[5] - s[2];
    if (spanX < 0.5 && spanZ > 0.5) {
      // Door leaf hugs west or east edge -> center in the remaining open X gap
      ox = s[0] < 0.5 ? (s[3] + 1) / 2 : s[0] / 2;
    } else if (spanZ < 0.5 && spanX > 0.5) {
      // Door leaf hugs north or south edge -> center in the remaining open Z gap
      oz = s[2] < 0.5 ? (s[5] + 1) / 2 : s[2] / 2;
    }
  }
  return { x: bx + ox, y: by, z: bz + oz };
}

const NOTES_FILE = path.join(__dirname, '..', 'notes.json');
const PASSIVE_MOBS = new Set(['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'horse', 'villager', 'llama', 'trader_llama', 'wandering_trader', 'wolf', 'cat']);
const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'wither_skeleton',
  'spider', 'cave_spider', 'creeper', 'witch', 'slime', 'phantom', 'pillager', 'vindicator',
  'evoker', 'ravager', 'blaze', 'ghast', 'magma_cube', 'hoglin', 'piglin_brute', 'silverfish', 'endermite',
]);

function normalizeIds(input) {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : String(input).split(',');
  return raw
    .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
    .filter(Boolean);
}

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
    this._preserveTask = false;
    this.mode = 'idle';
    this.guardInterval = null;
    this.eatBusy = false;

    const defaultMove = new Movements(bot, mcData);
    // Walk safely without breaking farms/walls, stacking random pillars, or stepping on lily pads
    defaultMove.canDig = false;
    defaultMove.allow1by1towers = false;
    defaultMove.scafoldingBlocks = [];
    if (mcData.blocksByName.lily_pad) {
      defaultMove.blocksToAvoid.add(mcData.blocksByName.lily_pad.id);
    }

    // Treat already-open doors and fence gates as passable (prismarine-block keeps boundingBox='block' even when open=true)
    const origGetBlock = defaultMove.getBlock.bind(defaultMove);
    defaultMove.getBlock = (pos, dx, dy, dz) => {
      const b = origGetBlock(pos, dx, dy, dz);
      if (isOpenPortalBlock(b)) {
        b.safe = !defaultMove.blocksToAvoid.has(b.type);
        b.physical = false;
        b.height = (pos ? pos.y : 0) + dy;
      }
      return b;
    };

    // Fix mineflayer-pathfinder postProcessPath(), which calls getPositionOnTopOf(openDoor) and shifts
    // waypoints +1 block upward onto the top edge of the open door leaf (e.g. y=65 instead of y=64).
    const fixOpenDoorWaypoints = (nodes) => {
      if (!Array.isArray(nodes)) return;
      for (const node of nodes) {
        if (!node || (node.toBreak && node.toBreak.length > 0) || (node.toPlace && node.toPlace.length > 0)) continue;
        const bx = Math.floor(node.x);
        const by = Math.floor(node.y);
        const bz = Math.floor(node.z);
        const atCur = bot.blockAt(new Vec3(bx, by, bz));
        const below = bot.blockAt(new Vec3(bx, by - 1, bz));
        if (isOpenPortalBlock(below)) {
          const center = computeOpenPortalCenter(below, bx, by - 1, bz);
          node.x = center.x;
          node.y = center.y;
          node.z = center.z;
        } else if (isOpenPortalBlock(atCur)) {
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
    }

    this.movements = defaultMove;
    bot.pathfinder.setMovements(defaultMove);
  }

  cancelCurrentTask() {
    if (!this._preserveTask) {
      this.taskToken++;
      this.bgTask = null;
    }
    this.cancelled = true;
    this.mode = 'idle';
    if (this.guardInterval) {
      clearInterval(this.guardInterval);
      this.guardInterval = null;
    }
    try { this.bot.pathfinder.setGoal(null); } catch {}
    try { this.bot.pvp.stop(); } catch {}
    try { this.bot.stopDigging(); } catch {}
  }

  stopAll() {
    const hadBg = this.bgTask?.name;
    this.cancelCurrentTask();
    return {
      ok: true,
      message: hadBg ? `已停止后台任务「${hadBg}」及当前所有动作。` : '已停止当前所有动作。',
    };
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
      idx = notes.findIndex((n) => n.includes(q));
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
      .filter((p) => p.username !== this.bot.username && p.entity)
      .map((p) => ({ name: p.username, distance: Math.round(p.entity.position.distanceTo(pos)) }));
    const nearbyHostiles = Object.values(this.bot.entities)
      .filter((e) => e && e.position && HOSTILE_MOBS.has(e.name) && e.position.distanceTo(pos) <= 20)
      .map((e) => ({ name: e.name, distance: Math.round(e.position.distanceTo(pos)) }))
      .slice(0, 8);

    return {
      ok: true,
      name: this.bot.username,
      owner: this.ownerName,
      mode: this.bgTask ? `bg:${this.bgTask.name}` : this.mode,
      bgTask: this.getBgTaskSummary(),
      health: Math.round(this.bot.health),
      food: Math.round(this.bot.food),
      position: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null,
      isDay: this.bot.time?.isDay ?? true,
      surroundings: this.getSurroundingsSummary(),
      inventory: invSummary,
      savedPlaces: Object.keys(this.loadWaypoints()),
      notes: this.loadNotes(),
      nearbyPlayers,
      nearbyHostiles,
    };
  }
}

Object.assign(BotController.prototype, navigation, interaction, storage, combat);

module.exports = { BotController, chatSafe, HOSTILE_MOBS, normalizeIds };
