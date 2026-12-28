const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { MOB_ALIASES, HOSTILE_MOBS, HUNTABLE_ANIMALS, LURE_ITEMS_BY_ANIMAL, resolveNames } = require('../aliases');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WEAPON_PRIORITY = [
  'netherite_sword', 'diamond_sword', 'iron_sword', 'stone_sword', 'golden_sword', 'wooden_sword',
  'netherite_axe', 'diamond_axe', 'iron_axe', 'stone_axe', 'wooden_axe',
];

module.exports = {
  async equipBestWeapon() {
    for (const name of WEAPON_PRIORITY) {
      const item = this.bot.inventory.items().find((i) => i.name === name);
      if (item) {
        await this.bot.equip(item, 'hand').catch(() => {});
        return item.name;
      }
    }
    return null;
  },

  async attackMob(mobQuery = '') {
    const q = String(mobQuery || '').trim();
    const targetNames = q ? new Set(resolveNames(q, MOB_ALIASES, null)) : HOSTILE_MOBS;

    const target = this.bot.nearestEntity((e) => {
      if (!e || !e.position || e.type === 'player' || e.name === 'item') return false;
      return e.position.distanceTo(this.bot.entity.position) <= 24 && targetNames.has(e.name);
    });
    if (!target) return { ok: false, error: `周围 24 格内没有发现${q || '敌对怪物'}。` };

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';
    await this.equipBestWeapon();
    this.bot.pvp.attack(target);

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !this.cancelled && this.bot.pvp.target) await sleep(300);
    this.bot.pvp.stop();
    this.mode = 'idle';
    return { ok: true, message: `已完成对 ${target.name} 的战斗。` };
  },

  setGuardMode(enable = true) {
    if (!enable) {
      this.cancelCurrentTask();
      return { ok: true, message: '已关闭护卫模式。' };
    }
    const owner = this.getPlayerEntity(this.ownerName);
    if (!owner) return { ok: false, error: `附近看不到 ${this.ownerName}，暂时没法开启贴身护卫。` };

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'guard';

    this.guardInterval = setInterval(async () => {
      if (this.mode !== 'guard' || this.cancelled) return;
      const ownerEnt = this.getPlayerEntity(this.ownerName);
      const hostile = this.bot.nearestEntity((e) => {
        if (!e || !e.position || !HOSTILE_MOBS.has(e.name)) return false;
        const ref = ownerEnt ? ownerEnt.position : this.bot.entity.position;
        return e.position.distanceTo(ref) <= 10;
      });
      if (hostile) {
        if (this.bot.pvp.target !== hostile) {
          await this.equipBestWeapon();
          this.bot.pvp.attack(hostile);
        }
      } else {
        if (this.bot.pvp.target) this.bot.pvp.stop();
        if (ownerEnt && ownerEnt.position.distanceTo(this.bot.entity.position) > 4) {
          this.bot.pathfinder.setMovements(this.movements);
          this.bot.pathfinder.setGoal(new goals.GoalFollow(ownerEnt, 3), true);
        }
      }
    }, 800);

    return { ok: true, message: `已开启护卫模式！我会跟着 ${this.ownerName} 自动清怪。` };
  },

  async startFishing(count = 3, onCatch = null) {
    const rod = this.bot.inventory.items().find((i) => i.name === 'fishing_rod');
    if (!rod) return { ok: false, error: '背包里没有钓鱼竿（fishing_rod）呢！' };

    const waterBlock = this.bot.findBlock({ matching: this.mcData.blocksByName.water?.id, maxDistance: 36 });
    if (!waterBlock) return { ok: false, error: '周围 36 格内没有找到水面，带我去水边吧！' };

    const targetCatches = Math.max(1, Math.min(20, Number(count) || 3));
    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';

    let caught = 0;
    const newItems = [];
    try {
      await this.gotoGoal(new goals.GoalNear(waterBlock.position.x, waterBlock.position.y, waterBlock.position.z, 3), 18000);
      for (let i = 0; i < targetCatches && !this.cancelled; i++) {
        const curRod = this.bot.inventory.items().find((it) => it.name === 'fishing_rod');
        if (!curRod) break;
        await this.bot.equip(curRod, 'hand');
        await this.bot.lookAt(waterBlock.position.offset(0.5, 0.5, 0.5), true);
        await sleep(200);

        const before = {};
        for (const it of this.bot.inventory.items()) before[it.name] = (before[it.name] || 0) + it.count;

        try {
          await Promise.race([
            this.bot.fish(),
            new Promise((_, rej) => setTimeout(() => {
              try { this.bot.activateItem(); } catch {}
              rej(new Error('等鱼上钩超时'));
            }, 45000)),
          ]);
          await sleep(500);
          caught++;

          const after = {};
          for (const it of this.bot.inventory.items()) after[it.name] = (after[it.name] || 0) + it.count;
          const gained = [];
          for (const [k, v] of Object.entries(after)) {
            if (v > (before[k] || 0)) {
              gained.push(`${k}x${v - (before[k] || 0)}`);
              newItems.push(`${k}x${v - (before[k] || 0)}`);
            }
          }
          if (onCatch && gained.length) onCatch(caught, targetCatches, gained.join('、'));
        } catch {
          if (this.cancelled) break;
        }
      }
    } finally {
      this.mode = 'idle';
    }

    if (caught === 0) return { ok: false, error: '水边没钓到鱼，换个开阔一点的水面试试！' };
    return { ok: true, caught, message: `钓鱼收工！钓了 ${caught} 次${newItems.length ? `，收获：${newItems.join('、')}` : ''}！` };
  },

  async findAnimalWithRoam(allowedNames, maxRoamPoints = 4, extraFilter = null) {
    const findNearest = () => this.bot.nearestEntity((e) => {
      if (!e || !e.position || !allowedNames.has(e.name)) return false;
      if (extraFilter && !extraFilter(e)) return false;
      return e.position.distanceTo(this.bot.entity.position) <= 56;
    });

    let found = findNearest();
    if (found) return found;

    const origin = this.bot.entity.position.clone();
    const roamOffsets = [[32, 0], [0, 32], [-32, 0], [0, -32], [25, 25], [-25, -25]];
    for (let i = 0; i < Math.min(maxRoamPoints, roamOffsets.length) && !this.cancelled; i++) {
      const [dx, dz] = roamOffsets[i];
      try { await this.gotoGoal(new goals.GoalXZ(Math.round(origin.x + dx), Math.round(origin.z + dz)), 15000); } catch {}
      found = findNearest();
      if (found) return found;
    }
    return null;
  },

  async huntAnimals(animalQuery = '', count = 2) {
    const targetCount = Math.max(1, Math.min(10, Number(count) || 2));
    const q = String(animalQuery || '').trim();
    const allowedNames = q ? new Set(resolveNames(q, MOB_ALIASES, null)) : HUNTABLE_ANIMALS;

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';

    let hunted = 0;
    const beforeInv = {};
    for (const it of this.bot.inventory.items()) beforeInv[it.name] = (beforeInv[it.name] || 0) + it.count;

    try {
      for (let attempt = 0; attempt < targetCount + 2 && hunted < targetCount && !this.cancelled; attempt++) {
        const prey = await this.findAnimalWithRoam(allowedNames, hunted === 0 ? 4 : 2);
        if (!prey) break;
        await this.equipBestWeapon();
        this.bot.pvp.attack(prey);
        const deadline = Date.now() + 18000;
        while (Date.now() < deadline && !this.cancelled && this.bot.pvp.target && prey.isValid) await sleep(250);
        this.bot.pvp.stop();
        if (!prey.isValid) {
          hunted++;
          await sleep(400);
          await this.collectNearbyDrops(7);
        }
      }
    } finally {
      try { this.bot.pvp.stop(); } catch {}
      this.mode = 'idle';
    }

    const afterInv = {};
    for (const it of this.bot.inventory.items()) afterInv[it.name] = (afterInv[it.name] || 0) + it.count;
    const loot = Object.entries(afterInv).filter(([k, v]) => v > (beforeInv[k] || 0)).map(([k, v]) => `${k}x${v - (beforeInv[k] || 0)}`);
    if (hunted === 0) return { ok: false, error: `巡逻了一圈没找到${q || '可狩猎的动物'}。` };
    return { ok: true, hunted, message: `打猎归来！狩猎了 ${hunted} 只${q || '动物'}${loot.length ? `，收获：${loot.join('、')}` : ''}！` };
  },

  async lureAnimals(animalQuery = '', destination = '', count = 1) {
    const q = String(animalQuery || '').trim();
    const targetCount = Math.max(1, Math.min(5, Number(count) || 1));
    const invItems = this.bot.inventory.items();

    const candidateAnimals = q
      ? resolveNames(q, MOB_ALIASES, null).filter((n) => LURE_ITEMS_BY_ANIMAL[n])
      : ['cow', 'sheep', 'pig', 'chicken'];

    let chosenBait = null;
    const lureableAnimals = [];
    for (const a of candidateAnimals) {
      const foundBait = invItems.find((it) => (LURE_ITEMS_BY_ANIMAL[a] || []).includes(it.name));
      if (foundBait) {
        lureableAnimals.push(a);
        if (!chosenBait) chosenBait = foundBait;
      }
    }
    if (lureableAnimals.length === 0) {
      return { ok: false, error: '背包里没有对应诱饵（牛/羊需小麦，猪需胡萝卜/土豆，鸡需种子）！' };
    }

    let destPos = null;
    let destLabel = this.ownerName;
    if (destination && destination.trim()) {
      const wps = this.loadWaypoints();
      const key = wps[destination.trim()] ? destination.trim() : Object.keys(wps).find((k) => k.includes(destination.trim()) || destination.trim().includes(k));
      if (key) {
        destPos = new Vec3(wps[key].x, wps[key].y, wps[key].z);
        destLabel = key;
      }
    }
    if (!destPos) {
      const ownerEnt = this.getPlayerEntity(this.ownerName);
      if (!ownerEnt) return { ok: false, error: `找不到目的地（${destination || this.ownerName}）！` };
      destPos = ownerEnt.position.clone();
    }

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';

    const allBaits = new Set(Object.values(LURE_ITEMS_BY_ANIMAL).flat());
    const unequipBait = async () => {
      if (this.bot.heldItem && allBaits.has(this.bot.heldItem.name)) {
        const nonBait = this.bot.inventory.items().find((it) => !allBaits.has(it.name));
        if (nonBait) await this.bot.equip(nonBait, 'hand').catch(() => {});
        else await this.bot.unequip('hand').catch(() => {});
      }
    };

    const broughtIds = new Set();
    let broughtCount = 0;
    const broughtNames = [];

    try {
      for (let n = 0; n < targetCount && !this.cancelled; n++) {
        await unequipBait();
        if (destLabel === this.ownerName) {
          const ownerNow = this.getPlayerEntity(this.ownerName);
          if (ownerNow) destPos = ownerNow.position.clone();
        }

        const animal = await this.findAnimalWithRoam(
          new Set(lureableAnimals),
          6,
          (e) => !broughtIds.has(e.id) && e.position.distanceTo(destPos) > 7.5
        );
        if (!animal) break;

        await this.gotoGoal(new goals.GoalNear(animal.position.x, animal.position.y, animal.position.z, 3.5), 15000);
        if (this.cancelled) break;

        const exactBaits = LURE_ITEMS_BY_ANIMAL[animal.name] || [];
        const baitItem = this.bot.inventory.items().find((it) => exactBaits.includes(it.name)) || chosenBait;
        await this.bot.equip(baitItem, 'hand');
        await this.bot.lookAt(animal.position.offset(0, 1, 0), true);
        await sleep(1000);

        const deadline = Date.now() + 90000;
        let lostTicks = 0;
        let arrived = false;

        while (Date.now() < deadline && !this.cancelled && animal.isValid) {
          if (!this.bot.heldItem || this.bot.heldItem.name !== baitItem.name) {
            const b = this.bot.inventory.items().find((it) => it.name === baitItem.name);
            if (b) await this.bot.equip(b, 'hand').catch(() => {});
          }
          if (destLabel === this.ownerName) {
            const ownerNow = this.getPlayerEntity(this.ownerName);
            if (ownerNow) destPos = ownerNow.position.clone();
          }
          if (animal.position.distanceTo(destPos) <= 5.5) {
            arrived = true;
            break;
          }
          if (this.bot.entity.position.distanceTo(animal.position) > 6.5) {
            lostTicks++;
            if (lostTicks > 8) break;
            try {
              await this.gotoGoal(new goals.GoalNear(animal.position.x, animal.position.y, animal.position.z, 3), 8000);
              await sleep(800);
            } catch {}
            continue;
          }
          lostTicks = 0;

          const bp = this.bot.entity.position;
          const dx = destPos.x - bp.x;
          const dz = destPos.z - bp.z;
          const horiz = Math.hypot(dx, dz);
          const stepLen = Math.min(5.0, horiz);
          const nx = bp.x + (horiz > 0.1 ? (dx / horiz) * stepLen : 0);
          const nz = bp.z + (horiz > 0.1 ? (dz / horiz) * stepLen : 0);
          try { await this.gotoGoal(new goals.GoalNear(nx, destPos.y, nz, 1.5), 8000); }
          catch { try { await this.gotoGoal(new goals.GoalXZ(Math.round(nx), Math.round(nz)), 8000); } catch {} }
          await sleep(700);
        }

        if (arrived) {
          broughtIds.add(animal.id);
          broughtCount++;
          broughtNames.push(animal.name);
        }
      }
    } catch (e) {
      return { ok: false, error: `吸引动物出错：${e.message}` };
    } finally {
      await unequipBait();
      this.mode = 'idle';
    }

    if (this.cancelled) return { ok: true, message: `已停止引动物（之前引回了 ${broughtCount} 只）。` };
    if (broughtCount === 0) return { ok: false, error: `往外巡逻了一圈没找到新的${q || lureableAnimals.join('/')}。` };
    return { ok: true, brought: broughtCount, message: `成功新引回 ${broughtCount} 只动物（${broughtNames.join('、')}）到「${destLabel}」身边，已收起诱饵！` };
  },
};
