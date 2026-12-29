const fs = require('fs');
const path = require('path');
const { goals } = require('mineflayer-pathfinder');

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

  async gotoGoalOnce(goal, timeoutMs = 25000) {
    this.bot.pathfinder.setMovements(this.movements);
    return new Promise((resolve, reject) => {
      let finished = false;
      const timer = setTimeout(() => {
        if (!finished) {
          finished = true;
          this.bot.pathfinder.setGoal(null);
          cleanup();
          reject(new Error('寻路超时'));
        }
      }, timeoutMs);

      const onReached = () => {
        if (!finished) {
          finished = true;
          cleanup();
          resolve();
        }
      };
      const onPathUpdate = (r) => {
        if (r.status === 'noPath' && !finished) {
          finished = true;
          this.bot.pathfinder.setGoal(null);
          cleanup();
          reject(new Error('找不到可行路线'));
        }
      };
      const onStop = () => {
        if (!finished && this.cancelled) {
          finished = true;
          cleanup();
          reject(new Error('任务已取消'));
        }
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.bot.removeListener('goal_reached', onReached);
        this.bot.removeListener('path_update', onPathUpdate);
        this.bot.removeListener('path_reset', onStop);
      };

      this.bot.on('goal_reached', onReached);
      this.bot.on('path_update', onPathUpdate);
      this.bot.on('path_reset', onStop);
      this.bot.pathfinder.setGoal(goal);
    });
  },

  async gotoGoal(goal, timeoutMs = 25000) {
    if (this.isOnLilyPad()) await this.escapeLilyPad();
    try {
      return await this.gotoGoalOnce(goal, timeoutMs);
    } catch (err) {
      if (!this.cancelled && this.isOnLilyPad()) {
        await this.escapeLilyPad();
        return await this.gotoGoalOnce(goal, timeoutMs);
      }
      throw err;
    }
  },

  async comeToPlayer(playerName) {
    const targetName = playerName || this.ownerName;
    const entity = this.getPlayerEntity(targetName);
    if (!entity) {
      return { ok: false, error: `附近找不到玩家 ${targetName}（可能距离太远或未加载）。` };
    }
    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';
    try {
      await this.gotoGoal(new goals.GoalNear(entity.position.x, entity.position.y, entity.position.z, 2), 30000);
      return { ok: true, message: `已经跑到 ${targetName} 身边了。` };
    } catch (e) {
      return { ok: false, error: `跑向 ${targetName} 失败：${e.message}` };
    } finally {
      this.mode = 'idle';
    }
  },

  followPlayer(playerName, distance = 3) {
    const targetName = playerName || this.ownerName;
    const entity = this.getPlayerEntity(targetName);
    if (!entity) {
      return { ok: false, error: `附近看不到玩家 ${targetName}。` };
    }
    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'follow';
    this.bot.pathfinder.setMovements(this.movements);
    this.bot.pathfinder.setGoal(new goals.GoalFollow(entity, Math.max(2, Math.min(8, Number(distance) || 3))), true);
    return { ok: true, message: `开始跟随 ${targetName}（保持约 ${distance} 格距离）。` };
  },

  loadWaypoints() {
    try {
      if (fs.existsSync(WAYPOINTS_FILE)) {
        return JSON.parse(fs.readFileSync(WAYPOINTS_FILE, 'utf8'));
      }
    } catch {}
    return {};
  },

  saveWaypoints(wps) {
    fs.writeFileSync(WAYPOINTS_FILE, JSON.stringify(wps, null, 2));
  },

  rememberPlace(name, useOwnerPos = true) {
    const label = String(name || '').trim();
    if (!label) return { ok: false, error: '请告诉我这个地点的名字，比如“家里”或“矿洞”。' };
    const ownerEnt = useOwnerPos ? this.getPlayerEntity(this.ownerName) : null;
    const pos = ownerEnt ? ownerEnt.position : this.bot.entity.position;
    const coord = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) };
    const wps = this.loadWaypoints();
    wps[label] = coord;
    this.saveWaypoints(wps);
    return { ok: true, message: `记住啦！“${label}”的坐标是 (${coord.x}, ${coord.y}, ${coord.z})。` };
  },

  listPlaces() {
    const wps = this.loadWaypoints();
    const entries = Object.entries(wps);
    if (entries.length === 0) return { ok: true, places: {}, message: '猫猫还没记住任何地点呢。' };
    const pos = this.bot.entity?.position;
    const desc = entries.map(([k, v]) => {
      const dist = pos ? Math.round(Math.hypot(pos.x - v.x, pos.y - v.y, pos.z - v.z)) : '?';
      return `${k}(${v.x},${v.y},${v.z}, 约${dist}格)`;
    }).join('、');
    return { ok: true, places: wps, message: `已记住地点：${desc}` };
  },

  deletePlace(name) {
    const label = String(name || '').trim();
    if (!label) return { ok: false, error: '请指定要删除的地标名称。' };
    const wps = this.loadWaypoints();
    const matchedKey = wps[label] ? label : Object.keys(wps).find((k) => k === label || k.includes(label) || label.includes(k));
    if (!matchedKey) {
      return { ok: false, error: `没有找到名叫“${label}”的地点（当前已记：${Object.keys(wps).join('、') || '无'}）。`, places: wps };
    }
    delete wps[matchedKey];
    this.saveWaypoints(wps);
    return {
      ok: true,
      deleted: matchedKey,
      places: wps,
      message: `已忘掉地点“${matchedKey}”（剩余：${Object.keys(wps).join('、') || '无'}）。`,
    };
  },

  async goToPlace(name) {
    const label = String(name || '').trim();
    const wps = this.loadWaypoints();
    const matchedKey = wps[label] ? label : Object.keys(wps).find((k) => k.includes(label) || label.includes(k));
    if (!matchedKey) {
      return { ok: false, error: `不记得“${label}”在哪，已记地点：${Object.keys(wps).join('、') || '无'}。` };
    }
    const target = wps[matchedKey];
    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';
    try {
      await this.gotoGoal(new goals.GoalNear(target.x, target.y, target.z, 2), 45000);
      return { ok: true, message: `已经到达“${matchedKey}” (${target.x}, ${target.y}, ${target.z})！` };
    } catch (e) {
      return { ok: false, error: `跑去“${matchedKey}”途中受阻：${e.message}` };
    } finally {
      this.mode = 'idle';
    }
  },
};
