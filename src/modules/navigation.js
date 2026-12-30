const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { sleep, normPos, checkUnknownOpts, isOpenPortalBlock, isClosedHandDoor } = require('../utils');
const { isSealedOff } = require('./reachability');

const WAYPOINTS_FILE = path.join(__dirname, '..', '..', 'waypoints.json');

module.exports = {
  getPlayerEntity(name) {
    const target = name || this.ownerName;
    return this.bot.players[target]?.entity || null;
  },

  isOnLilyPad() {
    const pos = this.bot.entity?.position;
    if (!pos) return false;
    const atFeet = this.bot.blockAt(pos.floored());
    const justBelow = this.bot.blockAt(pos.offset(0, -0.25, 0).floored());
    return atFeet?.name === 'lily_pad' || justBelow?.name === 'lily_pad';
  },

  async escapeLilyPad() {
    if (!this.isOnLilyPad()) return false;
    try {
      this.bot.pathfinder.setGoal(null);
      this.bot.setControlState('forward', true);
      this.bot.setControlState('jump', true);
      await new Promise((r) => setTimeout(r, 450));
      this.bot.setControlState('jump', false);
      await new Promise((r) => setTimeout(r, 250));
    } finally {
      this.bot.setControlState('forward', false);
      this.bot.setControlState('jump', false);
    }
    return true;
  },

  // One stretch of walking. Resolves 'reached', { door } when a closed door is right ahead, or 'passed' once the
  // door we opened is behind us; rejects when the goal can't be reached.
  walkLeg(goal, timeoutMs, token, openedDoor) {
    if (this.isCancelled(token)) return Promise.reject(new Error('任务已取消'));
    const bot = this.bot;
    bot.pathfinder.setMovements(this.movements);
    return new Promise((resolve, reject) => {
      let finished = false;
      let probing = false;
      let path = []; // same array the pathfinder consumes, so path[0] is always the next step
      const finish = (settle, value, stopWalking = true) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        for (const [event, fn] of listeners) bot.removeListener(event, fn);
        if (stopWalking) bot.pathfinder.setGoal(null);
        settle(value);
      };
      const cancelled = () => finish(reject, new Error('任务已取消'));
      const timer = setTimeout(() => finish(reject, new Error('寻路超时')), timeoutMs);
      const horizontalDist = (p) => Math.hypot(bot.entity.position.x - p.x - 0.5, bot.entity.position.z - p.z - 0.5);

      const listeners = [
        ['goal_reached', () => finish(resolve, 'reached', false)],
        ['path_update', (r) => {
          if (this.isCancelled(token)) return cancelled();
          path = r.path || [];
          if (r.status === 'noPath') return finish(reject, new Error('找不到可行路线'));
          if (r.status !== 'success' && !probing) {
            probing = true;
            isSealedOff(bot, this.movements, goal, () => finished).then((sealed) => {
              if (sealed) finish(reject, new Error('找不到可行路线'));
            }, (e) => console.warn('[Nav] reachability probe failed:', e?.message || e));
          }
        }],
        ['path_reset', () => {
          path = [];
          if (this.isCancelled(token)) cancelled();
        }],
        ['goal_updated', (newGoal) => {
          if (newGoal === null && this.isCancelled(token)) cancelled();
        }],
        ['physicsTick', () => {
          if (path.length === 0) return;
          if (openedDoor && horizontalDist(openedDoor) > 1.2
            && !path.some((n) => Math.floor(n.x) === openedDoor.x && Math.floor(n.z) === openedDoor.z)) {
            return finish(resolve, 'passed');
          }
          for (const n of path.slice(0, 2)) {
            const cell = new Vec3(Math.floor(n.x), Math.floor(n.y), Math.floor(n.z));
            if (isClosedHandDoor(bot.blockAt(cell)) && horizontalDist(cell) <= 2.2) return finish(resolve, { door: cell });
          }
        }],
      ];
      for (const [event, fn] of listeners) bot.on(event, fn);
      bot.pathfinder.setGoal(goal);
    });
  },

  // Right-click a door until the world shows the wanted state
  async setDoorOpen(pos, open) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const block = this.bot.blockAt(pos);
      if (!block || (!isOpenPortalBlock(block) && !isClosedHandDoor(block))) return false; // door is gone
      if (isOpenPortalBlock(block) === open) return true;
      await this.bot.lookAt(pos.offset(0.5, 0.5, 0.5), true);
      await this.bot.activateBlock(block).catch(() => {});
      for (let i = 0; i < 12; i++) {
        await sleep(50);
        if (isOpenPortalBlock(this.bot.blockAt(pos)) === open) return true;
      }
    }
    return false;
  },

  // Walk to a goal, opening closed doors/gates on the way and closing the ones we opened behind us
  async gotoGoalOnce(goal, timeoutMs = 20000, token = undefined) {
    const deadline = Date.now() + timeoutMs;
    let openedDoor = null;
    const closeBehind = async () => {
      const door = openedDoor;
      openedDoor = null;
      const p = this.bot.entity?.position;
      const dist = p ? Math.hypot(p.x - door.x - 0.5, p.z - door.z - 0.5) : Infinity;
      if (dist < 0.85 || dist > 4) return; // standing in the doorway, or no longer near it
      if (!(await this.setDoorOpen(door, false))) console.warn(`[Nav] 门 (${door.x},${door.y},${door.z}) 没能关上`);
    };

    this.walkThroughDoors = true;
    this.stuckDoors.clear();
    try {
      while (true) {
        const leg = await this.walkLeg(goal, Math.max(500, deadline - Date.now()), token, openedDoor);
        if (leg === 'reached') return;
        if (leg === 'passed') {
          await closeBehind();
          continue;
        }
        if (openedDoor && !openedDoor.equals(leg.door)) await closeBehind();
        if (await this.setDoorOpen(leg.door, true)) {
          openedDoor = leg.door;
        } else {
          // Both halves, so the pathfinder treats it as a wall from now on
          for (const dy of [-1, 0, 1]) this.stuckDoors.add(`${leg.door.x},${leg.door.y + dy},${leg.door.z}`);
        }
      }
    } finally {
      this.walkThroughDoors = false;
      if (openedDoor) await closeBehind();
    }
  },

  async gotoGoal(goal, timeoutMs = 20000, token = undefined) {
    if (this.isOnLilyPad()) await this.escapeLilyPad();
    try {
      return await this.gotoGoalOnce(goal, timeoutMs, token);
    } catch (err) {
      if (!this.isCancelled(token) && this.isOnLilyPad()) {
        await this.escapeLilyPad();
        return await this.gotoGoalOnce(goal, timeoutMs, token);
      }
      throw err;
    }
  },

  explainWalkError(err, token = undefined) {
    const msg = String(err?.message || err);
    if (this.isCancelled(token)) return { reason: 'cancelled', hint: msg };
    if (msg.includes('路线')) return { reason: 'no_path', hint: '没有能走过去的路：目标被墙/围栏/沟壑隔开，且没有能用手打开的门（关着的木门和栅栏门会自动开）' };
    if (msg.includes('超时')) return { reason: 'timeout', hint: '走过去时超时了，还没走到' };
    return { reason: 'move_failed', hint: msg };
  },

  // Try to get close before an action. Returns null, or why walking failed so the caller can report the real cause.
  async approach(goal, timeoutMs, token = undefined) {
    try {
      await this.gotoGoal(goal, timeoutMs, token);
      return null;
    } catch (e) {
      return this.explainWalkError(e, token);
    }
  },

  // Unified v2 goto: accepts {x,y,z}, {x,z}, [x,y,z], [x,z], entity obj, or 'owner'
  async gotoTarget(target, opts = {}, token = undefined) {
    checkUnknownOpts(opts, ['range', 'exact', 'timeoutMs'], 'api.goto');
    const from = this.getFlooredPos();
    if (this.isCancelled(token)) return { ok: false, reason: 'cancelled', from, to: from, dist: null };

    let dest;
    if (target === 'owner') {
      const ownerEnt = this.getPlayerEntity(this.ownerName);
      if (!ownerEnt) {
        return {
          ok: false,
          reason: 'not_found',
          hint: `附近找不到主人 ${this.ownerName}（太远或未加载）`,
          from,
          to: from,
          dist: null,
        };
      }
      dest = {
        x: Math.floor(ownerEnt.position.x),
        y: Math.floor(ownerEnt.position.y),
        z: Math.floor(ownerEnt.position.z),
      };
    } else if (typeof target === 'string') {
      throw new Error(`api.goto 不接受地标名字符串 "${target}"，请先用 const p = api.landmark("${target}") 再传 p（或传 'owner'）`);
    } else if (target && typeof target === 'object' && target.id !== undefined && this.bot.entities[target.id]) {
      const ep = this.bot.entities[target.id].position;
      dest = { x: Math.floor(ep.x), y: Math.floor(ep.y), z: Math.floor(ep.z) };
    } else {
      dest = normPos(target, { allowXZ: true, label: 'target' });
    }

    const exact = Boolean(opts?.exact);
    let range = 2;
    if (exact) {
      range = 0.8;
    } else if (opts?.range !== undefined) {
      const r = Number(opts.range);
      if (!Number.isFinite(r) || r <= 0) {
        throw new Error(`api.goto 的 range 必须是正数，收到: ${JSON.stringify(opts.range)}`);
      }
      range = Math.max(0.5, r);
    }
    const timeoutMs = Math.max(2000, Math.min(45000, Number(opts?.timeoutMs) || 20000));
    const distOf = (p) => {
      if (!p) return null;
      return dest.xzOnly
        ? Number(Math.hypot(p.x - dest.x, p.z - dest.z).toFixed(1))
        : Number(Math.hypot(p.x - dest.x, p.y - dest.y, p.z - dest.z).toFixed(1));
    };

    // Standability precheck for tight / exact goals
    if (!dest.xzOnly && (exact || range <= 1.2)) {
      const feetBlk = this.bot.blockAt(new Vec3(dest.x, dest.y, dest.z));
      const headBlk = this.bot.blockAt(new Vec3(dest.x, dest.y + 1, dest.z));
      const floorBlk = this.bot.blockAt(new Vec3(dest.x, dest.y - 1, dest.z));
      if (feetBlk && feetBlk.boundingBox === 'block' && !isOpenPortalBlock(feetBlk)) {
        return { ok: false, reason: 'occupied', block: feetBlk.name, hint: `目标格被 ${feetBlk.name} 占用`, from, to: from, dist: distOf(from) };
      }
      if (headBlk && headBlk.boundingBox === 'block' && !isOpenPortalBlock(headBlk)) {
        return { ok: false, reason: 'occupied', block: headBlk.name, hint: `目标格头顶被 ${headBlk.name} 挡住`, from, to: from, dist: distOf(from) };
      }
      if (exact && floorBlk && floorBlk.boundingBox !== 'block' && floorBlk.name !== 'water') {
        return { ok: false, reason: 'no_support', below: floorBlk.name, hint: `目标格脚下是 ${floorBlk.name}，无法落脚`, from, to: from, dist: distOf(from) };
      }
    }

    const deadline = Date.now() + timeoutMs;
    try {
      // Segmented approach for long-distance travel (> 60 blocks) to avoid unloaded-chunk path stalls
      while (!this.isCancelled(token) && Date.now() < deadline) {
        const cur = this.getFlooredPos();
        if (!cur) break;
        const horiz = Math.hypot(dest.x - cur.x, dest.z - cur.z);
        const leftMs = Math.max(2000, deadline - Date.now());
        if (horiz > 60) {
          const step = 45 / horiz;
          const midX = Math.floor(cur.x + (dest.x - cur.x) * step);
          const midZ = Math.floor(cur.z + (dest.z - cur.z) * step);
          await this.gotoGoal(new goals.GoalXZ(midX, midZ), Math.min(12000, leftMs), token);
          continue;
        }
        const goal = dest.xzOnly
          ? new goals.GoalXZ(dest.x, dest.z)
          : new goals.GoalNear(dest.x, dest.y, dest.z, range);
        await this.gotoGoal(goal, leftMs, token);
        break;
      }

      const to = this.getFlooredPos();
      const d = distOf(to);
      if (this.isCancelled(token)) return { ok: false, reason: 'cancelled', from, to, dist: d };
      const maxDist = exact ? 1.0 : (dest.xzOnly ? 2.5 : range + 1.1);
      const ok = d !== null && d <= maxDist;
      return ok
        ? { ok: true, from, to, dist: d }
        : { ok: false, reason: 'timeout', hint: `未能到达目标（当前距离 ${d} 格）`, from, to, dist: d };
    } catch (e) {
      const to = this.getFlooredPos();
      return {
        ok: false,
        ...this.explainWalkError(e, token),
        from,
        to,
        dist: distOf(to),
      };
    }
  },

  // Top-level quick tool helpers (only these manage top-level cancelCurrentTask)
  async comeToPlayer(playerName) {
    const targetName = playerName || this.ownerName;
    const entity = this.getPlayerEntity(targetName);
    if (!entity) {
      return { ok: false, reason: 'not_found', error: `附近找不到玩家 ${targetName}（可能距离太远或未加载）。` };
    }
    this.cancelCurrentTask();
    const myToken = this.taskToken;
    this.cancelled = false;
    this.mode = 'busy';
    try {
      const res = await this.gotoTarget(entity, { range: 2, timeoutMs: 30000 }, myToken);
      return res.ok
        ? { ok: true, to: res.to, message: `已经跑到 ${targetName} 身边了。` }
        : { ok: false, reason: res.reason, error: `跑向 ${targetName} 失败：${res.hint || res.reason}` };
    } finally {
      if (this.taskToken === myToken) this.mode = 'idle';
    }
  },

  followPlayer(playerName, distance = 3) {
    const targetName = playerName || this.ownerName;
    const entity = this.getPlayerEntity(targetName);
    if (!entity) {
      return { ok: false, reason: 'not_found', error: `附近看不到玩家 ${targetName}。` };
    }
    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'follow';
    this.bot.pathfinder.setMovements(this.movements);
    this.bot.pathfinder.setGoal(new goals.GoalFollow(entity, Math.max(2, Math.min(8, Number(distance) || 3))), true);
    return { ok: true, message: `开始跟随 ${targetName}（保持约 ${distance} 格距离）。` };
  },

  // Exact-match Landmarks (formerly Places — renamed to avoid clashing with api.place)
  loadLandmarks() {
    try {
      if (fs.existsSync(WAYPOINTS_FILE)) {
        return JSON.parse(fs.readFileSync(WAYPOINTS_FILE, 'utf8'));
      }
    } catch {}
    return {};
  },

  saveLandmarks(wps) {
    fs.writeFileSync(WAYPOINTS_FILE, JSON.stringify(wps, null, 2));
  },

  getLandmark(name) {
    const label = String(name || '').trim();
    if (!label) return null;
    const wps = this.loadLandmarks();
    if (!wps[label]) return null;
    return { name: label, x: Math.floor(wps[label].x), y: Math.floor(wps[label].y), z: Math.floor(wps[label].z) };
  },

  rememberLandmark(name, useOwnerPos = true) {
    const label = String(name || '').trim();
    if (!label) return { ok: false, error: '请提供地标名称，比如“家里”或“矿洞”。' };
    const ownerEnt = useOwnerPos ? this.getPlayerEntity(this.ownerName) : null;
    const pos = ownerEnt ? ownerEnt.position : this.bot.entity.position;
    const coord = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    const wps = this.loadLandmarks();
    wps[label] = coord;
    this.saveLandmarks(wps);
    return { ok: true, landmark: { name: label, ...coord }, message: `记住地标「${label}」(${coord.x}, ${coord.y}, ${coord.z})。` };
  },

  listLandmarks() {
    const wps = this.loadLandmarks();
    const entries = Object.entries(wps);
    if (entries.length === 0) return { ok: true, landmarks: {}, message: '目前还没有保存任何地标。' };
    const pos = this.getFlooredPos();
    const desc = entries.map(([k, v]) => {
      const dist = pos ? Math.round(Math.hypot(pos.x - v.x, pos.y - v.y, pos.z - v.z)) : '?';
      return `${k}(${v.x},${v.y},${v.z}, 约${dist}格)`;
    }).join('、');
    return { ok: true, landmarks: wps, message: `已保存地标：${desc}` };
  },

  deleteLandmark(name) {
    const label = String(name || '').trim();
    if (!label) return { ok: false, error: '请指定要删除的精确地标名称。' };
    const wps = this.loadLandmarks();
    if (!wps[label]) {
      const all = Object.keys(wps);
      return {
        ok: false,
        reason: 'not_found',
        candidates: all,
        error: `未找到名为「${label}」的地标（精确匹配；现有地标：${all.join('、') || '无'}）。`,
      };
    }
    delete wps[label];
    this.saveLandmarks(wps);
    return {
      ok: true,
      deleted: label,
      landmarks: wps,
      message: `已删除地标「${label}」（剩余：${Object.keys(wps).join('、') || '无'}）。`,
    };
  },

  async goToLandmark(name) {
    const label = String(name || '').trim();
    const lm = this.getLandmark(label);
    if (!lm) {
      const all = Object.keys(this.loadLandmarks());
      return {
        ok: false,
        reason: 'not_found',
        candidates: all,
        error: `找不到地标「${label}」（现有地标：${all.join('、') || '无'}）。`,
      };
    }
    this.cancelCurrentTask();
    const myToken = this.taskToken;
    this.cancelled = false;
    this.mode = 'busy';
    try {
      const res = await this.gotoTarget(lm, { range: 2, timeoutMs: 45000 }, myToken);
      return res.ok
        ? { ok: true, to: res.to, message: `已经到达地标「${lm.name}」(${lm.x}, ${lm.y}, ${lm.z})！` }
        : { ok: false, reason: res.reason, error: `前往地标「${lm.name}」受阻：${res.hint || res.reason}` };
    } finally {
      if (this.taskToken === myToken) this.mode = 'idle';
    }
  },
};
