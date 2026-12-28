const { goals } = require('mineflayer-pathfinder');
const { ITEM_ALIASES, resolveNames } = require('../aliases');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FOOD_PRIORITY = [
  'golden_carrot', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton',
  'cooked_salmon', 'cooked_chicken', 'cooked_cod', 'bread', 'baked_potato',
  'cooked_rabbit', 'apple', 'carrot', 'sweet_berries', 'melon_slice',
  'beef', 'porkchop', 'mutton', 'chicken', 'potato',
];

const FUEL_PRIORITY = [
  'coal', 'charcoal', 'coal_block', 'blaze_rod',
  'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'cherry_planks',
  'oak_log', 'spruce_log', 'birch_log', 'stick',
];

const SMELTABLE_PRIORITY = [
  'raw_iron', 'raw_gold', 'raw_copper', 'iron_ore', 'gold_ore',
  'beef', 'porkchop', 'mutton', 'chicken', 'cod', 'salmon', 'potato',
  'cobblestone', 'sand', 'oak_log', 'spruce_log', 'birch_log',
];

module.exports = {
  async giveItems(itemQuery = 'all', count = 0, targetPlayer) {
    const targetName = targetPlayer || this.ownerName;
    const entity = this.getPlayerEntity(targetName);
    if (!entity) return { ok: false, error: `找不到玩家 ${targetName}，没法把东西交过去。` };

    const comeRes = await this.comeToPlayer(targetName);
    if (!comeRes.ok) return comeRes;

    const freshEntity = this.getPlayerEntity(targetName);
    if (freshEntity) {
      await this.bot.lookAt(freshEntity.position.offset(0, 1.4, 0), true);
      await sleep(150);
    }

    const q = String(itemQuery || 'all').trim().toLowerCase();
    const isAll = ['all', '全部', '所有', '都给我', ''].includes(q);
    const wantedNames = isAll ? null : new Set(resolveNames(itemQuery, ITEM_ALIASES, this.mcData.itemsByName));
    const items = this.bot.inventory.items();

    let remaining = Number(count) > 0 ? Number(count) : Infinity;
    const dropped = [];

    for (const item of items) {
      if (remaining <= 0) break;
      if (isAll || wantedNames.has(item.name) || item.name.includes(q)) {
        const dropQty = Math.min(item.count, remaining);
        try {
          if (dropQty === item.count) await this.bot.tossStack(item);
          else await this.bot.toss(item.type, item.metadata, dropQty);
          dropped.push(`${item.name}x${dropQty}`);
          remaining -= dropQty;
          await sleep(120);
        } catch {}
      }
    }

    if (dropped.length === 0) return { ok: false, error: `背包里没有找到“${itemQuery}”。` };
    return { ok: true, message: `已经丢给 ${targetName}：${dropped.join('、')}。` };
  },

  async useChest(action = 'list', itemQuery = 'all', count = 0) {
    const chestIds = ['chest', 'trapped_chest', 'barrel']
      .map((n) => this.mcData.blocksByName[n]?.id)
      .filter((id) => id !== undefined);
    const chestBlock = this.bot.findBlock({ matching: chestIds, maxDistance: 24 });
    if (!chestBlock) return { ok: false, error: '周围 24 格内没有找到箱子或木桶。' };

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';
    let container = null;
    try {
      await this.gotoGoal(new goals.GoalNear(chestBlock.position.x, chestBlock.position.y, chestBlock.position.z, 3), 12000);
      container = await this.bot.openContainer(chestBlock);
      const act = String(action || 'list').toLowerCase();

      if (act === 'list') {
        const summary = {};
        for (const it of container.containerItems()) summary[it.name] = (summary[it.name] || 0) + it.count;
        return { ok: true, items: summary, message: `箱子里有：${Object.entries(summary).map(([k, v]) => `${k}x${v}`).join('、') || '空的'}` };
      }

      const q = String(itemQuery || 'all').trim().toLowerCase();
      const isAll = ['all', '全部', '所有', ''].includes(q);
      const wanted = isAll ? null : new Set(resolveNames(itemQuery, ITEM_ALIASES, this.mcData.itemsByName));
      let remaining = Number(count) > 0 ? Number(count) : Infinity;
      const moved = [];

      if (act === 'take' || act === 'withdraw') {
        for (const it of container.containerItems()) {
          if (remaining <= 0) break;
          if (isAll || wanted.has(it.name) || it.name.includes(q)) {
            const qty = Math.min(it.count, remaining);
            await container.withdraw(it.type, it.metadata, qty);
            moved.push(`${it.name}x${qty}`);
            remaining -= qty;
            await sleep(120);
          }
        }
        return moved.length ? { ok: true, message: `从箱子里拿出了：${moved.join('、')}。` } : { ok: false, error: `箱子里没有找到“${itemQuery}”。` };
      }

      if (act === 'store' || act === 'deposit') {
        for (const it of this.bot.inventory.items()) {
          if (remaining <= 0) break;
          if (isAll || wanted.has(it.name) || it.name.includes(q)) {
            const qty = Math.min(it.count, remaining);
            await container.deposit(it.type, it.metadata, qty);
            moved.push(`${it.name}x${qty}`);
            remaining -= qty;
            await sleep(120);
          }
        }
        return moved.length ? { ok: true, message: `已存入箱子：${moved.join('、')}。` } : { ok: false, error: `背包里没有可存入的“${itemQuery}”。` };
      }

      return { ok: false, error: `未知箱子操作：${action}（支持 list / take / store）` };
    } catch (e) {
      return { ok: false, error: `操作箱子失败：${e.message}` };
    } finally {
      try { container?.close(); } catch {}
      this.mode = 'idle';
    }
  },

  async smeltItems(itemQuery = '', count = 0, fuelQuery = '') {
    const furnaceIds = ['furnace', 'blast_furnace', 'smoker']
      .map((n) => this.mcData.blocksByName[n]?.id)
      .filter((id) => id !== undefined);
    const furnaceBlock = this.bot.findBlock({ matching: furnaceIds, maxDistance: 24 });
    if (!furnaceBlock) return { ok: false, error: '周围 24 格内没有找到熔炉。' };

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';
    let furnace = null;
    try {
      await this.gotoGoal(new goals.GoalNear(furnaceBlock.position.x, furnaceBlock.position.y, furnaceBlock.position.z, 3), 12000);
      furnace = await this.bot.openFurnace(furnaceBlock);

      const collected = [];
      const tryTakeOutput = async () => {
        const out = furnace.outputItem();
        if (out && out.count > 0) {
          const desc = `${out.name}x${out.count}`;
          await furnace.takeOutput();
          collected.push(desc);
          return out.count;
        }
        return 0;
      };
      await tryTakeOutput();

      const q = String(itemQuery || '').trim().toLowerCase();
      if (['collect', '取', '拿'].includes(q)) {
        return collected.length ? { ok: true, message: `从熔炉取出了：${collected.join('、')}！` } : { ok: false, error: '熔炉成品槽是空的哦。' };
      }

      let inputItem = null;
      if (q) {
        const wanted = new Set(resolveNames(itemQuery, ITEM_ALIASES, this.mcData.itemsByName));
        inputItem = this.bot.inventory.items().find((i) => wanted.has(i.name) || i.name.includes(q));
      } else {
        for (const name of SMELTABLE_PRIORITY) {
          inputItem = this.bot.inventory.items().find((i) => i.name === name);
          if (inputItem) break;
        }
      }

      if (!inputItem) {
        return collected.length
          ? { ok: true, message: `没找到新的待烧物，但取出了已烤好的 ${collected.join('、')}！` }
          : { ok: false, error: `背包里没有可烧炼的${itemQuery || '矿石或生肉'}。` };
      }

      const toSmelt = count > 0 ? Math.min(count, inputItem.count) : Math.min(inputItem.count, 16);

      if (!furnace.fuelItem() && !(furnace.fuel > 0)) {
        let fuelItem = null;
        if (fuelQuery) {
          const fw = new Set(resolveNames(fuelQuery, ITEM_ALIASES, this.mcData.itemsByName));
          fuelItem = this.bot.inventory.items().find((i) => fw.has(i.name));
        } else {
          for (const fname of FUEL_PRIORITY) {
            fuelItem = this.bot.inventory.items().find((i) => i.name === fname && i.type !== inputItem.type);
            if (fuelItem) break;
          }
        }
        if (!fuelItem) return { ok: false, error: '背包里没有燃料（煤/木炭/木板/木棍），没法点火！' };
        await furnace.putFuel(fuelItem.type, fuelItem.metadata, Math.min(fuelItem.count, Math.max(1, Math.ceil(toSmelt / 4))));
        await sleep(200);
      }

      await furnace.putInput(inputItem.type, inputItem.metadata, toSmelt);
      const deadline = Date.now() + Math.min(65000, toSmelt * 11000 + 3000);
      while (Date.now() < deadline && !this.cancelled) {
        await sleep(2000);
        const inp = furnace.inputItem();
        const out = furnace.outputItem();
        if ((out && out.count >= toSmelt) || (!inp && out && out.count > 0)) {
          await tryTakeOutput();
          break;
        }
        if (!inp && !out) break;
      }
      await tryTakeOutput();

      return collected.length
        ? { ok: true, message: `烧炼完成！收获：${collected.join('、')}！` }
        : { ok: true, message: `已把 ${inputItem.name}x${toSmelt} 放进熔炉开烤，稍后可以去取成品！` };
    } catch (e) {
      return { ok: false, error: `使用熔炉失败：${e.message}` };
    } finally {
      try { furnace?.close(); } catch {}
      this.mode = 'idle';
    }
  },

  async eatFood() {
    if (this.eatBusy) return { ok: false, error: '正在吃东西中。' };
    if (this.bot.food >= 20) return { ok: true, message: '现在饱食度已满，不需要吃东西。' };
    for (const name of FOOD_PRIORITY) {
      const food = this.bot.inventory.items().find((i) => i.name === name);
      if (food) {
        this.eatBusy = true;
        try {
          await this.bot.equip(food, 'hand');
          await this.bot.consume();
          return { ok: true, message: `吃了 ${food.name}，饱食度 ${this.bot.food}/20，血量 ${Math.round(this.bot.health)}/20。` };
        } catch (e) {
          return { ok: false, error: `吃东西失败：${e.message}` };
        } finally {
          this.eatBusy = false;
        }
      }
    }
    return { ok: false, error: '背包里没有可吃的食物。' };
  },

  async sleepInBed() {
    const bed = this.bot.findBlock({ matching: (b) => this.bot.isABed(b), maxDistance: 24 });
    if (!bed) return { ok: false, error: '周围 24 格内没有找到床。' };
    try {
      await this.gotoGoal(new goals.GoalNear(bed.position.x, bed.position.y, bed.position.z, 2), 12000);
      await this.bot.sleep(bed);
      return { ok: true, message: '躺上床睡觉啦，晚安！' };
    } catch (e) {
      return { ok: false, error: `现在没法睡觉：${e.message}` };
    }
  },
};
