const { goals } = require('mineflayer-pathfinder');
const {
  sleep,
  toIds,
  HOSTILE_MOBS,
  WEAPON_PRIORITY,
  checkUnknownOpts,
  snapshotInventory,
  diffInventory,
} = require('../utils');

function itemRemainingDura(item) {
  if (!item || !item.maxDurability) return Infinity;
  return item.maxDurability - (item.durabilityUsed || 0);
}

module.exports = {
  async equipBestWeapon() {
    for (const name of WEAPON_PRIORITY) {
      const items = this.bot.inventory.items().filter((i) => i.name === name);
      if (items.length === 0) continue;
      const item = items.find((i) => itemRemainingDura(i) > 2) || items[0];
      await this.bot.equip(item, 'hand').catch(() => {});
      return item.name;
    }
    return null;
  },

  resolveEntity(target) {
    if (target == null) return null;
    if (typeof target === 'number') return this.bot.entities[target] || null;
    if (typeof target === 'object' && target.id !== undefined) {
      return this.bot.entities[target.id] || null;
    }
    if (typeof target === 'string') {
      const ids = toIds(target);
      const wanted = ids.length ? new Set(ids) : HOSTILE_MOBS;
      return this.bot.nearestEntity((e) => {
        if (!e || !e.position || e === this.bot.entity || e.type === 'player' || e.name === 'item') return false;
        return e.position.distanceTo(this.bot.entity.position) <= 24 && wanted.has(e.name);
      });
    }
    return null;
  },

  async attackTarget(target, opts = {}, token = undefined) {
    checkUnknownOpts(opts, ['once', 'timeoutMs'], 'api.attack');
    const entity = this.resolveEntity(target);
    if (!entity || !entity.isValid) {
      return { ok: false, reason: 'not_found', killed: false, hint: `附近找不到可攻击目标: ${typeof target === 'string' ? target : target?.id || target}` };
    }
    if (entity.type === 'player') {
      return { ok: false, reason: 'forbidden_target', killed: false, target: entity.username || entity.name, hint: '禁止攻击玩家或主人' };
    }
    const targetName = entity.name || entity.username || 'unknown';
    const once = Boolean(opts?.once);
    const timeoutMs = Math.max(2000, Math.min(30000, Number(opts?.timeoutMs) || 15000));

    await this.equipBestWeapon();

    if (once) {
      if (entity.position.distanceTo(this.bot.entity.position) > 3.2) {
        try {
          await this.gotoGoal(new goals.GoalNear(entity.position.x, entity.position.y, entity.position.z, 2.5), Math.min(8000, timeoutMs), token);
        } catch {}
      }
      if (!entity.isValid) return { ok: true, target: targetName, killed: true };
      if (entity.position.distanceTo(this.bot.entity.position) > 3.6) {
        return { ok: false, reason: 'out_of_reach', target: targetName, killed: false, hint: '目标太远够不到' };
      }
      await this.bot.lookAt(entity.position.offset(0, (entity.height || 1.2) * 0.6, 0), true);
      this.bot.attack(entity);
      await sleep(220);
      return { ok: true, target: targetName, hit: true, killed: !entity.isValid };
    }

    this.bot.pvp.attack(entity);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !this.isCancelled(token) && this.bot.pvp.target && entity.isValid) {
      await sleep(200);
    }
    try { this.bot.pvp.stop(); } catch {}
    const killed = !entity.isValid;
    if (this.isCancelled(token)) return { ok: false, reason: 'cancelled', target: targetName, killed };
    return killed
      ? { ok: true, target: targetName, killed: true }
      : { ok: false, reason: 'timeout', target: targetName, killed: false, hint: `超时未击杀 ${targetName}（目标仍存活）` };
  },

  async useEntityTarget(target, itemId = '', token = undefined) {
    const entity = this.resolveEntity(target);
    if (!entity || !entity.isValid) {
      return { ok: false, reason: 'not_found', hint: '目标实体不存在或已离开' };
    }
    const targetName = entity.name || entity.username || 'unknown';

    if (itemId) {
      const eq = await this.equipItem(itemId, 'hand');
      if (!eq.ok) return eq;
    }

    if (entity.position.distanceTo(this.bot.entity.position) > 3.4) {
      try {
        await this.gotoGoal(new goals.GoalNear(entity.position.x, entity.position.y, entity.position.z, 2.2), 10000, token);
      } catch {}
    }
    if (!entity.isValid) return { ok: false, reason: 'not_found', target: targetName, hint: '走近时目标已消失' };
    if (entity.position.distanceTo(this.bot.entity.position) > 4.2) {
      return { ok: false, reason: 'out_of_reach', target: targetName, hint: '距离实体太远够不到' };
    }

    const beforeInv = snapshotInventory(this.bot);
    const beforeVehicle = this.bot.vehicle?.name || null;
    await this.bot.lookAt(entity.position.offset(0, (entity.height || 1.0) * 0.6, 0), true);
    await sleep(80);

    let openedWin = null;
    const onWin = (w) => { openedWin = w; };
    this.bot.once('windowOpen', onWin);
    try {
      if (itemId && typeof this.bot.useOn === 'function') {
        await this.bot.useOn(entity);
      } else {
        await this.bot.activateEntity(entity);
      }
      await sleep(240);
    } catch (e) {
      return { ok: false, reason: 'interact_failed', target: targetName, hint: String(e?.message || e) };
    } finally {
      this.bot.removeListener('windowOpen', onWin);
      if (openedWin) {
        try { await this.bot.closeWindow(openedWin); } catch {}
      }
    }

    const { produced, consumed } = diffInventory(beforeInv, snapshotInventory(this.bot));
    const afterVehicle = this.bot.vehicle?.name || null;
    const vehicleChanged = afterVehicle !== beforeVehicle;
    const invChanged = Object.keys(produced).length > 0 || Object.keys(consumed).length > 0;
    const ok = invChanged || vehicleChanged || !itemId;

    return {
      ok,
      ...(ok ? {} : { reason: 'no_effect', hint: `对 ${targetName} 使用 ${itemId} 未检测到物品消耗或产出（可能处于冷却/幼年/已剪毛）` }),
      target: targetName,
      ...(Object.keys(consumed).length ? { used: consumed } : {}),
      ...(Object.keys(produced).length ? { got: produced } : {}),
      ...(vehicleChanged ? { vehicle: afterVehicle } : {}),
    };
  },
};
