const { goals } = require('mineflayer-pathfinder');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOSTILE_MOBS = new Set([
  'zombie', 'husk', 'drowned', 'zombie_villager', 'skeleton', 'stray', 'bogged', 'wither_skeleton',
  'spider', 'cave_spider', 'creeper', 'witch', 'slime', 'phantom', 'pillager', 'vindicator',
  'evoker', 'ravager', 'blaze', 'ghast', 'magma_cube', 'hoglin', 'piglin_brute', 'silverfish', 'endermite',
]);
const toIds = (q) => (Array.isArray(q) ? q : String(q || '').split(','))
  .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
  .filter(Boolean);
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

  async attackEntity(entity, timeoutMs = 15000) {
    if (!entity || !entity.isValid) return { ok: false, error: '目标不存在' };
    await this.equipBestWeapon();
    this.bot.pvp.attack(entity);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !this.cancelled && this.bot.pvp.target && entity.isValid) {
      await sleep(250);
    }
    try { this.bot.pvp.stop(); } catch {}
    return { ok: true, defeated: !entity.isValid, target: entity.name };
  },

  async attackMob(mobQuery = '') {
    const ids = toIds(mobQuery);
    const targetNames = ids.length ? new Set(ids) : HOSTILE_MOBS;

    const target = this.bot.nearestEntity((e) => {
      if (!e || !e.position || e.type === 'player' || e.name === 'item') return false;
      return e.position.distanceTo(this.bot.entity.position) <= 24 && targetNames.has(e.name);
    });
    if (!target) return { ok: false, error: `No target found within 24 blocks: ${mobQuery || 'hostile'}` };

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';
    try {
      return await this.attackEntity(target, 15000);
    } finally {
      this.mode = 'idle';
    }
  },

  setGuardMode(enable = true) {
    if (!enable) {
      this.cancelCurrentTask();
      return { ok: true, guard: false };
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

    return { ok: true, guard: true, owner: this.ownerName };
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
    const gainedTotals = {};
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
              const diff = v - (before[k] || 0);
              gainedTotals[k] = (gainedTotals[k] || 0) + diff;
              gained.push(`${k}x${diff}`);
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
    return { ok: true, caught, loot: gainedTotals };
  },
};
