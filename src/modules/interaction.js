const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toIds = (q) => (Array.isArray(q) ? q : String(q || '').split(','))
  .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
  .filter(Boolean);

const REPLACEABLE = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass',
  'fern', 'large_fern', 'dandelion', 'poppy', 'snow', 'water',
]);

const SOFT_OBSTRUCTIONS = new Set([
  'vine', 'short_grass', 'tall_grass', 'fern', 'large_fern', 'snow', 'lily_pad',
]);

const INTERACTIVE_EXACT = new Set([
  'chest', 'trapped_chest', 'ender_chest', 'barrel', 'furnace', 'blast_furnace', 'smoker',
  'crafting_table', 'cartography_table', 'smithing_table', 'fletching_table', 'loom', 'stonecutter',
  'grindstone', 'anvil', 'chipped_anvil', 'damaged_anvil', 'enchanting_table', 'brewing_stand',
  'hopper', 'dispenser', 'dropper', 'crafter', 'lectern', 'jukebox', 'note_block', 'lever',
  'beacon', 'bell', 'composter', 'repeater', 'comparator',
]);

function isInteractiveBlock(block) {
  const n = block?.name || '';
  if (!n) return false;
  if (INTERACTIVE_EXACT.has(n)) return true;
  return (
    n.endsWith('_door') ||
    n.endsWith('_trapdoor') ||
    n.endsWith('_fence_gate') ||
    n.endsWith('_button') ||
    n.endsWith('_bed') ||
    n.endsWith('_shulker_box') ||
    n.endsWith('_sign')
  );
}

const BUILDABLE_PRIORITY = [
  'oak_planks', 'spruce_planks', 'birch_planks', 'dark_oak_planks', 'cherry_planks', 'jungle_planks', 'acacia_planks',
  'cobblestone', 'cobbled_deepslate', 'stone_bricks', 'stone',
  'oak_log', 'spruce_log', 'birch_log', 'dirt',
];

function isAirLike(block) {
  return !block || block.type === 0 || block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air';
}

function isSoftObstruction(block) {
  return Boolean(block && (SOFT_OBSTRUCTIONS.has(block.name) || block.name.endsWith('_leaves')));
}

module.exports = {
  getEyePos() {
    const p = this.bot.entity.position;
    return p.offset(0, this.bot.entity.eyeHeight || 1.62, 0);
  },

  computeDigFaceVec(block) {
    const eye = this.getEyePos();
    const center = block.position.offset(0.5, 0.5, 0.5);
    const dx = eye.x - center.x;
    const dy = eye.y - center.y;
    const dz = eye.z - center.z;
    if (Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) >= Math.abs(dz)) {
      return new Vec3(0, dy >= 0 ? 1 : -1, 0);
    }
    if (Math.abs(dx) >= Math.abs(dz)) {
      return new Vec3(dx >= 0 ? 1 : -1, 0, 0);
    }
    return new Vec3(0, 0, dz >= 0 ? 1 : -1);
  },

  async runDigWithFace(block, digFace, timeoutMs = 8000) {
    let timer;
    try {
      await Promise.race([
        this.bot.dig(block, true, digFace),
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

  async digWithTimeout(block, timeoutMs = 8000) {
    if (!block || isAirLike(block)) return false;
    const isNonSolid = !block.shapes || block.shapes.length === 0 || block.boundingBox === 'empty';

    if (isNonSolid) {
      await this.runDigWithFace(block, 'auto', timeoutMs);
    } else {
      try {
        // Use raycast so overhead/side blocks send the true visible face (e.g. BOTTOM when digging straight up)
        await this.runDigWithFace(block, 'raycast', timeoutMs);
      } catch (err) {
        if (String(err?.message || '').includes('Block not in view')) {
          // Clear obstructing leaves/vines between eye and target block if present
          const eye = this.getEyePos();
          const dir = block.position.offset(0.5, 0.5, 0.5).subtract(eye).normalize();
          const blocker = this.bot.world.raycast(eye, dir, 5);
          if (blocker && !blocker.position.equals(block.position) && isSoftObstruction(blocker)) {
            try {
              await this.runDigWithFace(blocker, 'auto', 4000);
              await sleep(120);
            } catch {}
          }
          const fresh = this.bot.blockAt(block.position);
          if (!fresh || isAirLike(fresh)) return true;
          try {
            await this.runDigWithFace(fresh, 'raycast', timeoutMs);
          } catch {
            await this.runDigWithFace(fresh, this.computeDigFaceVec(fresh), timeoutMs);
          }
        } else {
          throw err;
        }
      }
    }

    // Confirm server accepted the break (didn't snap the block back)
    await sleep(150);
    const after = this.bot.blockAt(block.position);
    return isAirLike(after) || after.type !== block.type;
  },

  async digBlockAt(pos, opts = {}) {
    const target = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    let b = this.bot.blockAt(target);
    if (!b || isAirLike(b)) return false;

    const botY = Math.floor(this.bot.entity.position.y);
    const center = target.offset(0.5, 0.5, 0.5);
    const horizDist = Math.hypot(this.bot.entity.position.x - center.x, this.bot.entity.position.z - center.z);
    const eyeDist = this.getEyePos().distanceTo(center);

    // Only move if the block is actually out of reach (> 4.2 blocks from eye); never walk off a bridge when already in reach!
    if (!opts?.noMove && eyeDist > 4.2) {
      if (target.y >= botY + 2 && horizDist > 1.6) {
        try {
          await this.gotoGoal(new goals.GoalXZ(target.x, target.z), 10000);
        } catch {
          await this.gotoGoal(new goals.GoalNear(target.x, botY, target.z, 2), 10000);
        }
      } else {
        await this.gotoGoal(new goals.GoalNear(target.x, target.y, target.z, 2.5), 10000);
      }
    }

    b = this.bot.blockAt(target);
    if (!b || isAirLike(b) || !this.bot.canDigBlock(b)) return false;
    const tool = this.bot.pathfinder.bestHarvestTool(b);
    if (tool) await this.bot.equip(tool, 'hand').catch(() => {});
    return await this.digWithTimeout(b, 8000);
  },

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

  findBuildingMaterial(preferredQuery = '') {
    const items = this.bot.inventory.items();
    if (preferredQuery && String(preferredQuery).trim()) {
      // Strict match: when an explicit item ID is requested, NEVER silently fall back to planks/dirt
      const wanted = new Set(toIds(preferredQuery));
      return items.find((i) => wanted.has(i.name)) || null;
    }
    for (const name of BUILDABLE_PRIORITY) {
      const found = items.find((i) => i.name === name);
      if (found) return found;
    }
    return null;
  },

  async placeSingleBlockAt(targetPos, materialQuery = '', opts = {}) {
    const existing = this.bot.blockAt(targetPos);
    const beforeName = existing?.name || 'unknown';
    if (!existing || !REPLACEABLE.has(existing.name)) {
      return { ok: false, reason: 'occupied', before: beforeName, after: beforeName };
    }

    const mat = this.findBuildingMaterial(materialQuery);
    if (!mat) {
      return { ok: false, reason: 'missing_item', item: materialQuery || 'building_block', before: beforeName, after: beforeName };
    }

    const isSignItem = mat.name.endsWith('_sign') && !mat.name.includes('hanging');
    const wallDirs = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    const dirs = (isSignItem && !opts?.standing)
      ? [...wallDirs, new Vec3(0, -1, 0), new Vec3(0, 1, 0)]
      : [new Vec3(0, -1, 0), ...wallDirs, new Vec3(0, 1, 0)];

    // Prefer non-interactive support blocks first so placing above a chest attaches to an adjacent wall instead of clicking the chest
    const candidates = [];
    for (const d of dirs) {
      const nb = this.bot.blockAt(targetPos.plus(d));
      if (nb && !REPLACEABLE.has(nb.name) && nb.boundingBox === 'block') {
        candidates.push({ nb, faceVec: d.scaled(-1), interactive: isInteractiveBlock(nb) });
      }
    }
    const chosen = candidates.find((c) => !c.interactive) || candidates[0] || null;
    const refBlock = chosen?.nb || null;
    const faceVec = chosen?.faceVec || null;
    if (!refBlock) {
      return { ok: false, reason: 'no_support', before: beforeName, after: beforeName };
    }

    const center = targetPos.offset(0.5, 0.5, 0.5);
    const feetDist = this.bot.entity.position.distanceTo(targetPos);
    const eyeDist = this.getEyePos().distanceTo(center);
    if (!opts?.noMove && (eyeDist > 4.3 || feetDist < 1.35)) {
      try {
        await this.gotoGoal(new goals.GoalNear(targetPos.x + 2, targetPos.y, targetPos.z + 2, 2), 6000);
      } catch {
        try {
          await this.gotoGoal(new goals.GoalNear(targetPos.x - 2, targetPos.y, targetPos.z - 2, 2), 5000);
        } catch {}
      }
    }

    const curEyeDist = this.getEyePos().distanceTo(center);
    if (curEyeDist > 4.6) {
      return {
        ok: false,
        reason: 'out_of_reach',
        distance: Number(curEyeDist.toFixed(2)),
        before: beforeName,
        after: beforeName,
      };
    }

    const bp = this.bot.entity.position;
    if (
      Math.abs(bp.x - (targetPos.x + 0.5)) < 0.8 &&
      Math.abs(bp.z - (targetPos.z + 0.5)) < 0.8 &&
      bp.y <= targetPos.y + 0.5 &&
      bp.y + 1.8 >= targetPos.y
    ) {
      return { ok: false, reason: 'player_in_way', before: beforeName, after: beforeName };
    }

    try {
      let held = this.bot.heldItem;
      if (!held || held.name !== mat.name) {
        await this.bot.equip(mat, 'hand');
        await sleep(80);
        held = this.bot.heldItem;
        if (!held || held.name !== mat.name) {
          const freshMat = this.findBuildingMaterial(mat.name);
          if (!freshMat) {
            return { ok: false, reason: 'missing_item', item: mat.name, before: beforeName, after: beforeName };
          }
          await this.bot.equip(freshMat, 'hand');
          await sleep(100);
          held = this.bot.heldItem;
        }
      }
      if (!held || held.name !== mat.name) {
        return {
          ok: false,
          reason: 'not_equipped',
          item: mat.name,
          held: held?.name || null,
          before: beforeName,
          after: beforeName,
        };
      }

      const needSneak = isInteractiveBlock(refBlock);
      if (needSneak) {
        this.bot.setControlState('sneak', true);
        await sleep(60);
      }
      try {
        await Promise.race([
          this.bot.placeBlock(refBlock, faceVec),
          new Promise((_, rej) => setTimeout(() => rej(new Error('放置超时')), 3500)),
        ]);
      } finally {
        if (needSneak) this.bot.setControlState('sneak', false);
      }
      await sleep(150);
      const afterBlock = this.bot.blockAt(targetPos);
      const afterName = afterBlock?.name || 'unknown';
      const confirmed = afterBlock && !REPLACEABLE.has(afterBlock.name);
      if (!confirmed) {
        return { ok: false, reason: 'not_confirmed', item: mat.name, before: beforeName, after: afterName };
      }
      let signTextRes = null;
      if (opts?.text !== undefined && afterName.includes('sign')) {
        signTextRes = await this.setSignText(targetPos, opts.text, Boolean(opts.back));
      }
      return {
        ok: true,
        placed: afterName,
        before: beforeName,
        after: afterName,
        ...(signTextRes ? { signText: signTextRes } : {}),
      };
    } catch (e) {
      const afterBlock = this.bot.blockAt(targetPos);
      const msg = String(e?.message || 'place_failed');
      let reason = 'place_failed';
      if (msg.includes('must be holding')) reason = 'not_equipped';
      else if (msg.includes('超时') || msg.includes('timeout')) reason = 'timeout';
      else if (msg.includes('No block has been placed')) reason = 'not_confirmed';
      return {
        ok: false,
        reason,
        error: msg,
        item: mat.name,
        before: beforeName,
        after: afterBlock?.name || beforeName,
      };
    }
  },

  async setSignText(pos, text = '', back = false) {
    const target = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const b = this.bot.blockAt(target);
    if (!b || !b.name?.includes('sign')) {
      return { ok: false, reason: 'not_a_sign', found: b?.name || 'air', error: `(${target.x},${target.y},${target.z}) 不是告示牌（实际为 ${b?.name || 'air'}）` };
    }
    const center = target.offset(0.5, 0.5, 0.5);
    if (this.getEyePos().distanceTo(center) > 4.4) {
      try {
        await this.gotoGoal(new goals.GoalNear(target.x, target.y, target.z, 3), 8000);
      } catch {}
    }
    const rawLines = Array.isArray(text) ? text.map(String) : String(text ?? '').split(/\r?\n/);
    const lines = rawLines.slice(0, 4).map((l) => l.slice(0, 45));
    try {
      this.bot.updateSign(b, lines.join('\n'), Boolean(back));
      await sleep(150);
      return { ok: true, sign: b.name, pos: { x: target.x, y: target.y, z: target.z }, lines, back: Boolean(back) };
    } catch (e) {
      return { ok: false, reason: 'update_sign_failed', error: String(e?.message || e) };
    }
  },

  async safeCraftOnce(recipe, tableBlock) {
    const bot = this.bot;
    let win = null;
    let openedTable = false;

    const syncWinSafe = async (w, timeoutMs = 1500) => {
      if (typeof bot._syncWindow !== 'function') {
        await sleep(120);
        return;
      }
      try {
        await Promise.race([
          bot._syncWindow(w),
          new Promise((_, rej) => setTimeout(() => rej(new Error('sync_timeout')), timeoutMs)),
        ]);
      } catch {
        await sleep(120);
      }
    };

    try {
      if (recipe.requiresTable) {
        if (!tableBlock) throw new Error('Recipe requires crafting_table');
        const openPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            bot.removeListener('windowOpen', onOpen);
            reject(new Error('打开工作台超时'));
          }, 5000);
          const onOpen = (w) => {
            clearTimeout(timer);
            resolve(w);
          };
          bot.once('windowOpen', onOpen);
        });
        await bot.activateBlock(tableBlock);
        win = await openPromise;
        openedTable = true;
        await sleep(80);
      } else {
        win = bot.inventory;
      }

      const w = recipe.requiresTable ? 3 : 2;
      const gridEnd = recipe.requiresTable ? 9 : 4;
      const invStart = win.inventoryStart;
      const invEnd = win.inventoryEnd;

      // Group target grid slots by ingredient (id + metadata) so we NEVER alternate cursor swaps
      // (which triggers Paper/ViaProxy stale-stateId window_items clobbering of selectedItem).
      const groups = new Map();
      const addSlot = (ing, gridSlot) => {
        if (!ing || ing.id === -1) return;
        const key = `${ing.id}:${ing.metadata ?? 'any'}`;
        if (!groups.has(key)) groups.set(key, { id: ing.id, metadata: ing.metadata, slots: [] });
        groups.get(key).slots.push(gridSlot);
      };

      if (recipe.inShape) {
        for (let y = 0; y < recipe.inShape.length; y++) {
          const row = recipe.inShape[y];
          for (let x = 0; x < row.length; x++) {
            addSlot(row[x], 1 + x + w * y);
          }
        }
      } else if (recipe.ingredients) {
        let nextSlot = 1;
        for (const ing of recipe.ingredients) {
          if (nextSlot > gridEnd) break;
          addSlot(ing, nextSlot++);
        }
      }

      // Sync once before clicking so window slots & stateId are fresh
      await syncWinSafe(win);

      for (const grp of groups.values()) {
        for (const destSlot of grp.slots) {
          if (!win.selectedItem || win.selectedItem.type !== grp.id || (grp.metadata != null && win.selectedItem.metadata !== grp.metadata)) {
            if (win.selectedItem) {
              await bot.putSelectedItemRange(invStart, invEnd, win, null);
              await syncWinSafe(win);
            }
            const src = win.findInventoryItem(grp.id, grp.metadata);
            if (!src) throw new Error('missing ingredient');
            await bot.clickWindow(src.slot, 0, 0);
            await sleep(40);
          }
          await bot.clickWindow(destSlot, 1, 0);
          await sleep(40);
        }
        // Put remaining stack cleanly back to inventory & sync before picking up next ingredient
        if (win.selectedItem) {
          await bot.putSelectedItemRange(invStart, invEnd, win, null);
          await syncWinSafe(win);
        }
      }

      // Force full server sync so slot 0 reflects the true server-computed recipe result
      await syncWinSafe(win);
      await sleep(60);

      const resultSlot = win.slots[0];
      if (!resultSlot || resultSlot.type !== recipe.result.id) {
        throw new Error(`配方输出槽未生成目标物品 (slot0=${resultSlot?.name || 'empty'})`);
      }

      // Take crafted result from slot 0 into inventory
      await bot.clickWindow(0, 0, 0);
      await sleep(60);
      if (win.selectedItem) {
        await bot.putSelectedItemRange(invStart, invEnd, win, null);
      }
      await syncWinSafe(win);
    } finally {
      if (openedTable && win) {
        try { await bot.closeWindow(win); } catch {}
      }
    }
  },

  async craftItem(itemQuery, countOrOpts = 1) {
    const rawRuns = typeof countOrOpts === 'object' && countOrOpts !== null
      ? (countOrOpts.runs ?? countOrOpts.count ?? 1)
      : countOrOpts;
    const requestedRuns = Math.max(1, Math.min(64, Number(rawRuns) || 1));
    const candidateNames = toIds(itemQuery).filter((n) => this.mcData.itemsByName[n]);
    if (candidateNames.length === 0) {
      return {
        ok: false,
        status: 'failed',
        reason: 'unknown_item',
        requestedRuns,
        completedRuns: 0,
        produced: {},
        consumed: {},
        error: `Unknown Minecraft item ID: ${itemQuery}`,
      };
    }

    const snapshotInv = () => {
      const m = {};
      for (const it of this.bot.inventory.items()) m[it.name] = (m[it.name] || 0) + it.count;
      return m;
    };
    const diffInv = (before, after) => {
      const produced = {};
      const consumed = {};
      const allKeys = new Set([...Object.keys(before), ...Object.keys(after)]);
      for (const k of allKeys) {
        const diff = (after[k] || 0) - (before[k] || 0);
        if (diff > 0) produced[k] = diff;
        else if (diff < 0) consumed[k] = -diff;
      }
      return { produced, consumed };
    };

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
        const res = await this.placeSingleBlockAt(p, 'crafting_table');
        if (res?.ok) {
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

      const startInv = snapshotInv();
      let completedRuns = 0;
      let stopReason = null;
      let errMsg = null;

      try {
        if (useTable) {
          await this.gotoGoal(new goals.GoalNear(useTable.position.x, useTable.position.y, useTable.position.z, 3), 12000);
        }

        // Execute 1 recipe run at a time with server sync & delta reconciliation to avoid 2x2/ViaProxy slot desync
        for (let i = 0; i < requestedRuns; i++) {
          if (this.cancelled) {
            stopReason = 'cancelled';
            break;
          }
          const stepRecipes = this.bot.recipesFor(itemDef.id, null, 1, useTable);
          if (!stepRecipes || stepRecipes.length === 0) {
            stopReason = completedRuns > 0 ? 'insufficient_materials' : 'missing_materials_or_table';
            break;
          }

          const stepBefore = snapshotInv();
          if (typeof this.bot.clickWindow === 'function' && typeof this.bot.putSelectedItemRange === 'function') {
            await this.safeCraftOnce(stepRecipes[0], useTable);
          } else {
            await this.bot.craft(stepRecipes[0], 1, useTable);
          }
          await sleep(160);
          const stepAfter = snapshotInv();
          const stepDiff = diffInv(stepBefore, stepAfter);

          const unexpectedStep = {};
          for (const [k, v] of Object.entries(stepDiff.produced)) {
            if (k !== name) unexpectedStep[k] = v;
          }
          if (Object.keys(unexpectedStep).length > 0) {
            stopReason = 'unexpected_output';
            errMsg = `合成 ${name} 第 ${i + 1} 次出现非预期产物: ${JSON.stringify(unexpectedStep)}，已立即停止`;
            if ((stepDiff.produced[name] || 0) > 0) completedRuns++;
            break;
          }
          if ((stepDiff.produced[name] || 0) <= 0) {
            stopReason = 'not_confirmed';
            errMsg = `合成 ${name} 第 ${i + 1} 次未在背包确认到产物，已停止`;
            break;
          }
          completedRuns++;
        }
      } catch (e) {
        await sleep(180);
        stopReason = 'craft_failed';
        errMsg = `合成 ${name} 第 ${completedRuns + 1} 次失败：${e.message}`;
      }

      const endInv = snapshotInv();
      const { produced, consumed } = diffInv(startInv, endInv);
      const unexpected = {};
      for (const [k, v] of Object.entries(produced)) {
        if (k !== name) unexpected[k] = v;
      }
      const hasUnexpected = Object.keys(unexpected).length > 0;
      const producedTarget = produced[name] || 0;

      if (!stopReason && !hasUnexpected && completedRuns === requestedRuns && producedTarget > 0) {
        return {
          ok: true,
          status: 'ok',
          item: name,
          requestedRuns,
          completedRuns,
          produced,
          consumed,
        };
      }

      const isPartial = completedRuns > 0 || producedTarget > 0;
      return {
        ok: false,
        status: isPartial ? 'partial' : 'failed',
        reason: stopReason || (hasUnexpected ? 'unexpected_output' : 'not_confirmed'),
        item: name,
        requestedRuns,
        completedRuns,
        produced,
        consumed,
        ...(hasUnexpected ? { unexpected } : {}),
        ...(errMsg ? { error: errMsg } : {}),
      };
    }

    return {
      ok: false,
      status: 'failed',
      reason: 'missing_materials_or_table',
      requestedRuns,
      completedRuns: 0,
      produced: {},
      consumed: {},
      error: `材料不足或附近缺少工作台，无法合成“${itemQuery}”。`,
    };
  },
};
