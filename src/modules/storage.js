const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const {
  sleep,
  FOOD_PRIORITY,
  FUEL_CAPACITY,
  FUEL_PRIORITY,
  expandIds,
  normPos,
  checkUnknownOpts,
  snapshotInventory,
  diffInventory,
} = require('../utils');

const CHEST_BLOCKS = new Set(['chest', 'trapped_chest', 'barrel']);
const FURNACE_BLOCKS = new Set(['furnace', 'blast_furnace', 'smoker']);

const SLOT_ALIASES = {
  auto: 'auto',
  hand: 'hand', main: 'hand', mainhand: 'hand', 'main-hand': 'hand',
  offhand: 'off-hand', 'off-hand': 'off-hand', off: 'off-hand',
  head: 'head', helmet: 'head',
  torso: 'torso', chest: 'torso', chestplate: 'torso', body: 'torso',
  legs: 'legs', leggings: 'legs',
  feet: 'feet', boots: 'feet',
};

function inferEquipSlot(itemName) {
  if (!itemName) return 'hand';
  if (itemName.endsWith('_helmet') || itemName === 'turtle_helmet' || itemName === 'carved_pumpkin') return 'head';
  if (itemName.endsWith('_chestplate') || itemName === 'elytra') return 'torso';
  if (itemName.endsWith('_leggings')) return 'legs';
  if (itemName.endsWith('_boots')) return 'feet';
  return 'hand';
}

function getSlotItem(bot, dest) {
  if (dest === 'hand') return bot.heldItem || null;
  const idxMap = { head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 };
  const idx = idxMap[dest];
  return idx !== undefined ? (bot.inventory.slots[idx] || null) : null;
}

function normalizeItemMap(spec, mcData, label) {
  if (!spec) return [];
  if (typeof spec === 'string') {
    const { ids, unknown } = expandIds(spec, mcData, 'item');
    if (unknown.length && ids.length === 0) throw new Error(`${label} 包含未知物品 ID: ${unknown.join(', ')}`);
    return ids.map((id) => ({ id, count: Infinity }));
  }
  if (typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error(`${label} 必须是物品数量映射对象，如 {iron_ingot: 8, cobblestone: 'all'}`);
  }
  const out = [];
  for (const [rawKey, rawVal] of Object.entries(spec)) {
    const count = rawVal === 'all' ? Infinity : Math.floor(Number(rawVal));
    if (rawVal !== 'all' && (!Number.isFinite(count) || count <= 0)) {
      throw new Error(`${label}.${rawKey} 数量必须是正整数或 'all'，收到: ${JSON.stringify(rawVal)}`);
    }
    if (rawKey === 'all' || rawKey === '*') {
      out.push({ id: '*', count });
      continue;
    }
    const { ids, unknown } = expandIds(rawKey, mcData, 'item');
    if (unknown.length && ids.length === 0) throw new Error(`${label} 包含未知物品 ID: ${unknown.join(', ')}`);
    for (const id of ids) out.push({ id, count });
  }
  return out;
}

function formatPublicSlot(dest) {
  if (dest === 'off-hand') return 'offhand';
  if (dest === 'torso') return 'chest';
  return dest;
}

module.exports = {
  async equipItem(itemQuery, slotArg = 'auto') {
    const normSlot = SLOT_ALIASES[String(slotArg || 'auto').trim().toLowerCase()];
    if (!normSlot) {
      throw new Error(`未知装备槽位 "${slotArg}"（支持 auto / hand / offhand / head / chest / legs / feet）`);
    }

    if (itemQuery === null || itemQuery === '') {
      const dest = normSlot === 'auto' ? 'hand' : normSlot;
      await this.bot.unequip(dest).catch(() => {});
      await sleep(80);
      const cur = getSlotItem(this.bot, dest);
      return { ok: !cur, slot: formatPublicSlot(dest), item: cur?.name || null };
    }

    const { ids, unknown } = expandIds(itemQuery, this.mcData, 'item');
    if (ids.length === 0) {
      throw new Error(`未知物品 ID: ${unknown.join(', ') || itemQuery}`);
    }
    const wanted = new Set(ids);
    const it = this.bot.inventory.items().find((i) => wanted.has(i.name));
    if (!it) {
      return { ok: false, reason: 'missing_item', item: ids[0], hint: `背包里没有 ${ids.join('/')}` };
    }

    const dest = normSlot === 'auto' ? inferEquipSlot(it.name) : normSlot;
    try {
      await this.bot.equip(it, dest);
      await sleep(80);
      const cur = getSlotItem(this.bot, dest);
      const ok = Boolean(cur && cur.name === it.name);
      return ok
        ? { ok: true, slot: formatPublicSlot(dest), item: cur.name }
        : { ok: false, reason: 'not_equipped', slot: formatPublicSlot(dest), item: cur?.name || null, hint: `装备 ${it.name} 到 ${formatPublicSlot(dest)} 未生效` };
    } catch (e) {
      return { ok: false, reason: 'equip_failed', slot: formatPublicSlot(dest), hint: String(e?.message || e) };
    }
  },

  async dropItem(itemQuery, count) {
    if (!itemQuery) throw new Error('api.drop(item, count) 必须提供 item 和 count（正整数或 "all"）');
    if (count === undefined || count === null) {
      throw new Error('api.drop(item, count) 必须明确传 count（正整数或 "all"）');
    }
    const isAllQty = count === 'all';
    const qty = isAllQty ? Infinity : Math.floor(Number(count));
    if (!isAllQty && (!Number.isFinite(qty) || qty <= 0)) {
      throw new Error(`api.drop 的 count 必须是正整数或 "all"，收到: ${JSON.stringify(count)}`);
    }

    const isAllItems = itemQuery === 'all' || itemQuery === '*';
    let wanted = null;
    if (!isAllItems) {
      const { ids, unknown } = expandIds(itemQuery, this.mcData, 'item');
      if (ids.length === 0) throw new Error(`未知物品 ID: ${unknown.join(', ') || itemQuery}`);
      wanted = new Set(ids);
    }

    const before = snapshotInventory(this.bot);
    let remaining = qty;
    for (const item of [...this.bot.inventory.items()]) {
      if (remaining <= 0) break;
      if (!isAllItems && !wanted.has(item.name)) continue;
      const dropQty = Math.min(item.count, remaining);
      if (dropQty === item.count) await this.bot.tossStack(item);
      else await this.bot.toss(item.type, item.metadata, dropQty);
      remaining -= dropQty;
      await sleep(110);
    }
    await sleep(100);
    const { consumed } = diffInventory(before, snapshotInventory(this.bot));
    const ok = Object.keys(consumed).length > 0;
    return ok
      ? { ok: true, dropped: consumed }
      : { ok: false, reason: 'missing_item', dropped: {}, hint: `背包里没有找到 ${itemQuery}` };
  },

  // Declarative v2 chest: api.chest(pos) to inspect, or api.chest(pos, { take?, put? })
  async chestOp(posInput, spec = null) {
    const p = normPos(posInput, { label: 'pos' });
    if (spec != null) checkUnknownOpts(spec, ['take', 'put'], 'api.chest');
    const target = new Vec3(p.x, p.y, p.z);
    const chestBlock = this.bot.blockAt(target);
    if (!chestBlock) return { ok: false, reason: 'not_loaded', at: p, hint: '箱子所在区块未加载' };
    if (!CHEST_BLOCKS.has(chestBlock.name)) {
      return { ok: false, reason: 'wrong_block', at: p, found: chestBlock.name, hint: `(${p.x},${p.y},${p.z}) 不是箱子或木桶，实际为 ${chestBlock.name}` };
    }

    const takeList = spec?.take ? normalizeItemMap(spec.take, this.mcData, 'take') : [];
    const putList = spec?.put ? normalizeItemMap(spec.put, this.mcData, 'put') : [];

    let container = null;
    try {
      if (this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 4.0) {
        await this.gotoGoal(new goals.GoalNear(p.x, p.y, p.z, 2.8), 12000);
      }
      container = await this.bot.openContainer(chestBlock);
      await sleep(100);

      const summarize = () => {
        const out = {};
        for (const it of container.containerItems()) out[it.name] = (out[it.name] || 0) + it.count;
        return out;
      };

      if (takeList.length === 0 && putList.length === 0) {
        return { ok: true, at: p, contents: summarize() };
      }

      const took = {};
      const put = {};
      const short = {};

      for (const req of takeList) {
        let rem = req.count;
        for (const it of [...container.containerItems()]) {
          if (rem <= 0) break;
          if (req.id !== '*' && it.name !== req.id) continue;
          const q = Math.min(it.count, rem);
          await container.withdraw(it.type, it.metadata, q);
          took[it.name] = (took[it.name] || 0) + q;
          rem -= q;
          await sleep(100);
        }
        if (req.id !== '*' && Number.isFinite(req.count) && rem > 0) {
          short[req.id] = (short[req.id] || 0) + rem;
        }
      }

      for (const req of putList) {
        let rem = req.count;
        for (const it of [...this.bot.inventory.items()]) {
          if (rem <= 0) break;
          if (req.id !== '*' && it.name !== req.id) continue;
          const q = Math.min(it.count, rem);
          await container.deposit(it.type, it.metadata, q);
          put[it.name] = (put[it.name] || 0) + q;
          rem -= q;
          await sleep(100);
        }
        if (req.id !== '*' && Number.isFinite(req.count) && rem > 0) {
          short[req.id] = (short[req.id] || 0) + rem;
        }
      }

      await sleep(80);
      const hasMoved = Object.keys(took).length > 0 || Object.keys(put).length > 0;
      const hasShort = Object.keys(short).length > 0;
      const ok = hasMoved && !hasShort;
      return {
        ok,
        ...(ok ? {} : { reason: hasMoved ? 'partial_short' : 'missing_item', hint: hasShort ? `部分物品数量不足: ${JSON.stringify(short)}` : '箱子或背包中没有匹配物品' }),
        at: p,
        moved: { took, put },
        ...(hasShort ? { short } : {}),
        contents: summarize(),
      };
    } catch (e) {
      return { ok: false, reason: 'container_failed', at: p, hint: `操作箱子失败：${e.message}` };
    } finally {
      try { container?.close(); } catch {}
    }
  },

  // Declarative, non-blocking v2 furnace: api.furnace(pos, { input?, fuel?, take? })
  async furnaceOp(posInput, spec = null) {
    const p = normPos(posInput, { label: 'pos' });
    if (spec != null) checkUnknownOpts(spec, ['input', 'fuel', 'take'], 'api.furnace');
    const target = new Vec3(p.x, p.y, p.z);
    const furnaceBlock = this.bot.blockAt(target);
    if (!furnaceBlock) return { ok: false, reason: 'not_loaded', at: p, hint: '熔炉所在区块未加载' };
    if (!FURNACE_BLOCKS.has(furnaceBlock.name)) {
      return { ok: false, reason: 'wrong_block', at: p, found: furnaceBlock.name, hint: `(${p.x},${p.y},${p.z}) 不是熔炉，实际为 ${furnaceBlock.name}` };
    }

    let furnace = null;
    try {
      if (this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 4.0) {
        await this.gotoGoal(new goals.GoalNear(p.x, p.y, p.z, 2.8), 12000);
      }
      furnace = await this.bot.openFurnace(furnaceBlock);
      await sleep(120);

      const taken = {};
      if (spec?.take) {
        const out = furnace.outputItem();
        if (out && out.count > 0) {
          taken[out.name] = out.count;
          await furnace.takeOutput();
          await sleep(120);
        }
      }

      let addedInputCount = 0;
      let inputItemType = null;
      if (spec?.input) {
        const list = normalizeItemMap(spec.input, this.mcData, 'input');
        const matched = list.find((req) => this.bot.inventory.items().some((i) => i.name === req.id));
        if (!matched) {
          const wantedNames = list.map((r) => r.id).join('/') || String(spec.input);
          return { ok: false, reason: 'missing_item', at: p, item: list[0]?.id, hint: `背包里没有原料 ${wantedNames}` };
        }
        const it = this.bot.inventory.items().find((i) => i.name === matched.id);
        const q = Math.min(it.count, matched.count);
        await furnace.putInput(it.type, it.metadata, q);
        addedInputCount = q;
        inputItemType = it.type;
        await sleep(120);
      }

      if (spec?.fuel !== undefined && spec?.fuel !== false && spec?.fuel !== null) {
        const totalItemsToBurn = (furnace.inputItem()?.count || 0) || addedInputCount || 1;
        if (spec.fuel === 'auto' || spec.fuel === true) {
          const curFuel = furnace.fuelItem();
          const curCap = (curFuel ? curFuel.count * (FUEL_CAPACITY[curFuel.name] || 1) : 0) + (furnace.fuel > 0 ? 1 : 0);
          const deficit = Math.max(0, totalItemsToBurn - curCap);
          if (deficit > 0) {
            let fuelItem = null;
            if (curFuel) {
              fuelItem = this.bot.inventory.items().find((i) => i.name === curFuel.name && i.type !== inputItemType);
            }
            if (!fuelItem && !curFuel) {
              for (const fname of FUEL_PRIORITY) {
                fuelItem = this.bot.inventory.items().find((i) => i.name === fname && i.type !== inputItemType);
                if (fuelItem) break;
              }
            }
            if (!fuelItem && curCap <= 0) {
              return { ok: false, reason: 'missing_item', at: p, item: 'coal', hint: '背包里没有可用燃料（煤/木炭/木板/木棍）' };
            }
            if (fuelItem) {
              const cap = FUEL_CAPACITY[fuelItem.name] || 1;
              const needFuel = Math.min(fuelItem.count, Math.max(1, Math.ceil(deficit / cap)));
              await furnace.putFuel(fuelItem.type, fuelItem.metadata, needFuel);
              await sleep(120);
            }
          }
        } else {
          const list = normalizeItemMap(spec.fuel, this.mcData, 'fuel');
          const matched = list.find((req) => this.bot.inventory.items().some((i) => i.name === req.id));
          if (!matched) {
            return { ok: false, reason: 'missing_item', at: p, item: list[0]?.id, hint: `背包里没有燃料 ${list.map((r) => r.id).join('/')}` };
          }
          const fit = this.bot.inventory.items().find((i) => i.name === matched.id);
          await furnace.putFuel(fit.type, fit.metadata, Math.min(fit.count, matched.count));
          await sleep(120);
        }
      }

      const inp = furnace.inputItem();
      const fuel = furnace.fuelItem();
      const out = furnace.outputItem();
      const secPerItem = furnaceBlock.name === 'furnace' ? 10 : 5;
      const etaSec = inp ? inp.count * secPerItem : 0;

      return {
        ok: true,
        at: p,
        input: inp ? { name: inp.name, count: inp.count } : null,
        fuel: fuel ? { name: fuel.name, count: fuel.count } : null,
        output: out ? { name: out.name, count: out.count } : null,
        ...(Object.keys(taken).length ? { taken } : {}),
        burning: Boolean(furnace.fuel > 0 || fuel),
        etaSec,
      };
    } catch (e) {
      return { ok: false, reason: 'furnace_failed', at: p, hint: `操作熔炉失败：${e.message}` };
    } finally {
      try { furnace?.close(); } catch {}
    }
  },

  async eatFood(itemQuery = '') {
    if (this.eatBusy) return { ok: false, reason: 'busy', hint: '正在吃东西中' };
    const beforeFood = Math.round(this.bot.food ?? 20);
    if (beforeFood >= 20) {
      return { ok: true, ate: null, food: { before: beforeFood, after: beforeFood }, hint: '饱食度已满' };
    }

    let food = null;
    if (itemQuery) {
      const { ids, unknown } = expandIds(itemQuery, this.mcData, 'item');
      if (ids.length === 0) throw new Error(`未知食物 ID: ${unknown.join(', ') || itemQuery}`);
      const wanted = new Set(ids);
      food = this.bot.inventory.items().find((i) => wanted.has(i.name));
    } else {
      for (const name of FOOD_PRIORITY) {
        food = this.bot.inventory.items().find((i) => i.name === name);
        if (food) break;
      }
    }

    if (!food) {
      return { ok: false, reason: 'missing_item', hint: itemQuery ? `背包里没有 ${itemQuery}` : '背包里没有可吃的食物' };
    }

    this.eatBusy = true;
    try {
      await this.bot.equip(food, 'hand');
      await sleep(60);
      await this.bot.consume();
      await sleep(100);
      const afterFood = Math.round(this.bot.food ?? beforeFood);
      const ok = afterFood > beforeFood;
      return {
        ok,
        ...(ok ? {} : { reason: 'not_confirmed', hint: '进食未提升饱食度（可能被打断）' }),
        ate: food.name,
        food: { before: beforeFood, after: afterFood },
      };
    } catch (e) {
      return { ok: false, reason: 'eat_failed', hint: `吃东西失败：${e.message}` };
    } finally {
      this.eatBusy = false;
    }
  },
};
