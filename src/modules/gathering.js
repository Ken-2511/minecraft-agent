const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { BLOCK_ALIASES, ITEM_ALIASES, resolveNames } = require('../aliases');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = {
  async collectNearbyDrops(radius = 6) {
    for (let i = 0; i < 4; i++) {
      if (this.cancelled) return;
      const drop = this.bot.nearestEntity(
        (e) => e.name === 'item' && e.position.distanceTo(this.bot.entity.position) <= radius
      );
      if (!drop) break;
      try {
        await this.gotoGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.8), 4000);
        await sleep(250);
      } catch {
        break;
      }
    }
  },

  async digWithTimeout(block, timeoutMs = 8000) {
    let timer;
    try {
      await Promise.race([
        this.bot.dig(block, true),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            try { this.bot.stopDigging(); } catch {}
            reject(new Error('挖掘超时'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  },

  async mineBlocks(blockQuery, count = 4) {
    const targetCount = Math.max(1, Math.min(32, Number(count) || 4));
    const names = resolveNames(blockQuery, BLOCK_ALIASES, this.mcData.blocksByName);
    const blockIds = names.map((n) => this.mcData.blocksByName[n]?.id).filter((id) => id !== undefined);
    if (blockIds.length === 0) {
      return { ok: false, error: `不认识方块“${blockQuery}”，可试试木头、石头、煤矿、铁矿、草丛或英文名。` };
    }

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';

    let mined = 0;
    let consecutiveFailures = 0;
    const failedKeys = new Set();
    const overallDeadline = Date.now() + Math.max(45000, targetCount * 15000);

    try {
      while (mined < targetCount && !this.cancelled && consecutiveFailures < 8 && Date.now() < overallDeadline) {
        const botPos = this.bot.entity.position;
        const candidates = this.bot.findBlocks({
          matching: blockIds,
          maxDistance: 48,
          count: 48,
          useExtraInfo: (b) => !failedKeys.has(b.position.toString()),
        });
        if (!candidates || candidates.length === 0) break;

        candidates.sort((a, b) => {
          const scoreA = a.distanceTo(botPos) + Math.max(0, a.y - (botPos.y + 2)) * 5;
          const scoreB = b.distanceTo(botPos) + Math.max(0, b.y - (botPos.y + 2)) * 5;
          return scoreA - scoreB;
        });

        const targetPos = candidates[0];
        const key = targetPos.toString();

        try {
          await this.gotoGoal(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 3), 12000);
          if (this.cancelled) break;

          const freshBlock = this.bot.blockAt(targetPos);
          if (!freshBlock || !blockIds.includes(freshBlock.type)) {
            failedKeys.add(key);
            continue;
          }

          if (this.bot.entity.position.distanceTo(targetPos) > 4.5 || !this.bot.canDigBlock(freshBlock)) {
            await this.gotoGoal(new goals.GoalLookAtBlock(targetPos, this.bot.world, { reach: 4 }), 8000);
          }
          if (this.cancelled) break;

          const blockNow = this.bot.blockAt(targetPos);
          if (!blockNow || !blockIds.includes(blockNow.type) || !this.bot.canDigBlock(blockNow)) {
            failedKeys.add(key);
            consecutiveFailures++;
            continue;
          }

          const bestTool = this.bot.pathfinder.bestHarvestTool(blockNow);
          if (bestTool) await this.bot.equip(bestTool, 'hand').catch(() => {});

          await this.digWithTimeout(blockNow, 8000);
          mined++;
          consecutiveFailures = 0;
          console.log(`[Mine] Mined ${mined}/${targetCount} ${blockNow.name} at ${key}`);
          await sleep(250);
          await this.collectNearbyDrops(5);
        } catch (err) {
          console.log(`[Mine] Skip ${key}: ${err.message}`);
          failedKeys.add(key);
          consecutiveFailures++;
          if (this.cancelled) break;
        }
      }
    } finally {
      this.mode = 'idle';
    }

    if (this.cancelled) return { ok: true, mined, message: `已取消挖掘，之前共挖了 ${mined} 个 ${blockQuery}。` };
    if (mined === 0) return { ok: false, mined: 0, error: `周围 48 格内没找到可安全挖掘的 ${blockQuery}。` };
    return { ok: true, mined, message: `已完成采集：共挖掘了 ${mined}/${targetCount} 个 ${blockQuery}。` };
  },

  async craftItem(itemQuery, count = 1) {
    const qty = Math.max(1, Math.min(64, Number(count) || 1));
    const candidateNames = resolveNames(itemQuery, ITEM_ALIASES, this.mcData.itemsByName);
    if (candidateNames.length === 0) {
      return { ok: false, error: `不认识要合成的物品“${itemQuery}”。` };
    }

    let tableBlock = this.bot.findBlock({
      matching: this.mcData.blocksByName.crafting_table?.id,
      maxDistance: 24,
    });

    const ensureTablePlaced = async () => {
      if (tableBlock) return tableBlock;
      const hasTable = this.bot.inventory.items().find((i) => i.name === 'crafting_table');
      if (!hasTable) return null;
      const bp = this.bot.entity.position.floored();
      const offsets = [
        new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1),
        new Vec3(2, 0, 0), new Vec3(-2, 0, 0), new Vec3(0, 0, 2), new Vec3(0, 0, -2),
        new Vec3(1, 1, 0), new Vec3(-1, 1, 0),
      ];
      for (const off of offsets) {
        const p = bp.plus(off);
        const ok = await this.placeSingleBlockAt(p, 'crafting_table');
        if (ok === true) {
          await sleep(250);
          tableBlock = this.bot.blockAt(p);
          console.log(`[Craft] Auto-placed crafting_table at ${p}`);
          return tableBlock;
        }
      }
      return null;
    };

    for (const name of candidateNames) {
      const itemDef = this.mcData.itemsByName[name];
      if (!itemDef) continue;

      let recipes = this.bot.recipesFor(itemDef.id, null, 1, null);
      let useTable = null;
      if (!recipes || recipes.length === 0) {
        const tbl = await ensureTablePlaced();
        if (tbl) {
          recipes = this.bot.recipesFor(itemDef.id, null, 1, tbl);
          useTable = tbl;
        }
      }
      if (!recipes || recipes.length === 0) continue;

      try {
        if (useTable) {
          await this.gotoGoal(new goals.GoalNear(useTable.position.x, useTable.position.y, useTable.position.z, 3), 12000);
        }
        await this.bot.craft(recipes[0], qty, useTable);
        return { ok: true, message: `成功合成了 ${name}（执行 ${qty} 次配方）。` };
      } catch (e) {
        return { ok: false, error: `合成 ${name} 失败：${e.message}` };
      }
    }

    return { ok: false, error: `材料不足或附近缺少工作台，无法合成“${itemQuery}”。` };
  },

  async placeTorches(count = 4, radius = 12) {
    const torchNames = ['torch', 'soul_torch', 'lantern'];
    const getTorchItem = () => this.bot.inventory.items().find((i) => torchNames.includes(i.name));
    if (!getTorchItem()) {
      return { ok: false, error: '背包里没有火把（torch），给我几根火把或煤+木棍吧~' };
    }

    const targetCount = Math.max(1, Math.min(16, Number(count) || 4));
    const maxRadius = Math.max(4, Math.min(20, Number(radius) || 12));

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';

    let placed = 0;
    const placedPositions = [];
    const replaceable = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'fern', 'snow']);

    try {
      const origin = this.bot.entity.position.floored();
      const candidates = [];
      if (targetCount === 1) {
        candidates.push(origin.offset(1, 0, 0), origin.offset(-1, 0, 0), origin.offset(0, 0, 1), origin.offset(0, 0, -1), origin);
      } else {
        for (let dx = -maxRadius; dx <= maxRadius; dx += 2) {
          for (let dz = -maxRadius; dz <= maxRadius; dz += 2) {
            for (let dy = -2; dy <= 2; dy++) {
              const p = origin.offset(dx, dy, dz);
              const here = this.bot.blockAt(p);
              const below = this.bot.blockAt(p.offset(0, -1, 0));
              if (!here || !below || !replaceable.has(here.name)) continue;
              if (below.boundingBox !== 'block' || below.name.includes('leaves') || below.name.includes('water') || below.name.includes('lava')) continue;
              candidates.push({ pos: p, light: here.light ?? 0, dist: p.distanceTo(origin) });
            }
          }
        }
        candidates.sort((a, b) => (a.light - b.light) || (a.dist - b.dist));
      }

      for (const entry of candidates) {
        if (placed >= targetCount || this.cancelled) break;
        const torchItem = getTorchItem();
        if (!torchItem) break;

        const p = entry.pos || entry;
        if (targetCount > 1) {
          if (placedPositions.some((pp) => pp.distanceTo(p) < 5)) continue;
          const nearbyTorch = this.bot.findBlock({
            matching: (b) => b.name.includes('torch') || b.name === 'lantern',
            point: p,
            maxDistance: 5,
          });
          if (nearbyTorch) continue;
        }

        const below = this.bot.blockAt(p.offset(0, -1, 0));
        const here = this.bot.blockAt(p);
        if (!below || !here || !replaceable.has(here.name) || below.boundingBox !== 'block') continue;

        try {
          if (this.bot.entity.position.distanceTo(p) > 4) {
            await this.gotoGoal(new goals.GoalNear(p.x, p.y, p.z, 3), 8000);
          }
          if (this.cancelled) break;
          await this.bot.equip(torchItem, 'hand');
          await Promise.race([
            this.bot.placeBlock(below, new Vec3(0, 1, 0)),
            new Promise((_, rej) => setTimeout(() => rej(new Error('插火把超时')), 3000)),
          ]);
          placed++;
          placedPositions.push(p);
          await sleep(180);
        } catch {}
      }
    } finally {
      this.mode = 'idle';
    }

    if (placed === 0) return { ok: false, error: '周围已经够亮了或找不到合适插火把的平地！' };
    return { ok: true, placed, message: `搞定照明！在周围暗处插了 ${placed} 根火把！` };
  },
};
