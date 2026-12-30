const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const {
  sleep,
  toIds,
  expandIds,
  normPos,
  checkUnknownOpts,
  packBlock,
  snapshotInventory,
  diffInventory,
  isIrrigationWater,
} = require('../utils');

const REPLACEABLE = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass',
  'fern', 'large_fern', 'dandelion', 'poppy', 'snow', 'water',
]);

const SOFT_OBSTRUCTIONS = new Set([
  'vine', 'short_grass', 'tall_grass', 'fern', 'large_fern', 'snow', 'lily_pad',
]);

const FLUID_BUCKETS = {
  water_bucket: 'water',
  lava_bucket: 'lava',
  powder_snow_bucket: 'powder_snow',
};

const SEED_TO_CROP = {
  wheat_seeds: 'wheat',
  beetroot_seeds: 'beetroots',
  carrot: 'carrots',
  potato: 'potatoes',
  melon_seeds: 'melon_stem',
  pumpkin_seeds: 'pumpkin_stem',
  torchflower_seeds: 'torchflower_crop',
  pitcher_pod: 'pitcher_crop',
};

const CONTAINER_BLOCKS = new Set(['chest', 'trapped_chest', 'barrel', 'ender_chest']);
const FURNACE_BLOCKS = new Set(['furnace', 'blast_furnace', 'smoker']);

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

function isAirLike(block) {
  return !block || block.type === 0 || block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air';
}

function isSoftObstruction(block) {
  return Boolean(block && (SOFT_OBSTRUCTIONS.has(block.name) || block.name.endsWith('_leaves')));
}

function itemRemainingDura(item) {
  if (!item || !item.maxDurability) return Infinity;
  return item.maxDurability - (item.durabilityUsed || 0);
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

  pickBestToolForBlock(block) {
    const best = this.bot.pathfinder.bestHarvestTool(block);
    if (!best) return null;
    // Prefer a healthier copy of the same tool type if the chosen one has <= 2 durability left
    if (itemRemainingDura(best) <= 2) {
      const alt = this.bot.inventory.items().find(
        (i) => i.name === best.name && itemRemainingDura(i) > 2
      );
      if (alt) return alt;
    }
    return best;
  },

  findSafeStandNear(targetVec, minDist = 1.6, maxDist = 4.0) {
    const botPos = this.getFlooredPos();
    let best = null;
    let bestScore = Infinity;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dy = -2; dy <= 1; dy++) {
          const sx = targetVec.x + dx;
          const sy = targetVec.y + dy;
          const sz = targetVec.z + dz;
          const eyeDist = Math.hypot(sx + 0.5 - (targetVec.x + 0.5), sy + 1.62 - (targetVec.y + 0.5), sz + 0.5 - (targetVec.z + 0.5));
          if (eyeDist < minDist || eyeDist > maxDist) continue;
          const overlapXZ = Math.abs(sx - targetVec.x) === 0 && Math.abs(sz - targetVec.z) === 0 && sy <= targetVec.y && sy + 1 >= targetVec.y;
          if (overlapXZ) continue;
          const floor = this.bot.blockAt(new Vec3(sx, sy - 1, sz));
          const feet = this.bot.blockAt(new Vec3(sx, sy, sz));
          const head = this.bot.blockAt(new Vec3(sx, sy + 1, sz));
          if (!floor || floor.boundingBox !== 'block' || floor.name === 'lava' || floor.name === 'cactus') continue;
          if (!feet || feet.boundingBox === 'block' || feet.name === 'lava') continue;
          if (!head || head.boundingBox === 'block' || head.name === 'lava') continue;
          const moveDist = botPos ? Math.hypot(sx - botPos.x, sy - botPos.y, sz - botPos.z) : 0;
          const score = moveDist + Math.abs(dy) * 0.6;
          if (score < bestScore) {
            bestScore = score;
            best = { x: sx, y: sy, z: sz };
          }
        }
      }
    }
    return best;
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
        await this.runDigWithFace(block, 'raycast', timeoutMs);
      } catch (err) {
        if (String(err?.message || '').includes('Block not in view')) {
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

    await sleep(150);
    const after = this.bot.blockAt(block.position);
    if (!after) return false; // Unloaded chunk must NOT count as confirmed break
    return isAirLike(after) || after.type !== block.type;
  },

  async collectNearbyDrops(radius = 6, token = undefined) {
    const before = snapshotInventory(this.bot);
    const lim = Math.max(1, Math.min(12, Number(radius) || 6));
    for (let i = 0; i < 4; i++) {
      if (this.isCancelled(token)) break;
      const drop = this.bot.nearestEntity(
        (e) => e.name === 'item' && e.position.distanceTo(this.bot.entity.position) <= lim
      );
      if (!drop) break;
      try {
        // Drops floating in a field's water hole are within reach from the farmland beside it
        const cell = drop.position.floored();
        const inHole = isIrrigationWater(this.bot, cell) || isIrrigationWater(this.bot, cell.offset(0, -1, 0));
        await this.gotoGoal(new goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, inHole ? 1.5 : 0.8), 3500, token);
        await sleep(220);
      } catch {
        break;
      }
    }
    const { produced } = diffInventory(before, snapshotInventory(this.bot));
    return { ok: true, got: produced };
  },

  // Unified v2 dig: structured return, lava & under-feet safety, proper-tool guard, auto-collect
  async digPos(posInput, opts = {}, token = undefined) {
    checkUnknownOpts(opts, ['collect', 'force', 'noMove'], 'api.dig');
    const p = normPos(posInput, { label: 'pos' });
    const target = new Vec3(p.x, p.y, p.z);
    const collect = opts?.collect !== false;
    const force = Boolean(opts?.force);
    const noMove = Boolean(opts?.noMove);

    let b = this.bot.blockAt(target);
    if (!b) return { ok: false, reason: 'not_loaded', hint: '目标区块未加载，请先走近' };
    if (isAirLike(b)) return { ok: false, reason: 'already_air', was: b.name, hint: '目标格已经是空气' };

    // Safety 1: Refuse digging directly underneath own feet unless forced
    const myPos = this.getFlooredPos();
    if (!force && myPos && target.x === myPos.x && target.z === myPos.z && target.y === myPos.y - 1) {
      return { ok: false, reason: 'under_feet', was: b.name, hint: '目标在自己正脚下，请先走开一格或传 {force:true}' };
    }

    // Safety 2: Refuse digging next to lava unless forced
    if (!force) {
      const adj = [
        new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 1, 0),
        new Vec3(0, -1, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1),
      ];
      for (const d of adj) {
        const nb = this.bot.blockAt(target.plus(d));
        if (nb && nb.name === 'lava') {
          return { ok: false, reason: 'fluid_danger', was: b.name, hint: '目标紧邻岩浆，已拒绝挖掘（确需挖掘请传 {force:true}）' };
        }
      }
    }

    if (!b.diggable) {
      return { ok: false, reason: 'unbreakable', was: b.name, hint: `${b.name} 不可挖掘` };
    }

    // Move within reach if needed
    const center = target.offset(0.5, 0.5, 0.5);
    const eyeDist = this.getEyePos().distanceTo(center);
    let walkError = null;
    if (!noMove && eyeDist > 4.2) {
      const botY = Math.floor(this.bot.entity.position.y);
      const horizDist = Math.hypot(this.bot.entity.position.x - center.x, this.bot.entity.position.z - center.z);
      const goal = target.y >= botY + 2 && horizDist > 1.6
        ? new goals.GoalXZ(target.x, target.z)
        : new goals.GoalNear(target.x, target.y, target.z, 2.5);
      walkError = await this.approach(goal, 10000, token);
    }

    b = this.bot.blockAt(target);
    if (!b || isAirLike(b)) return { ok: true, was: 'air', after: 'air', got: {} };
    if (this.getEyePos().distanceTo(center) > 4.8) {
      return { ok: false, reason: 'out_of_reach', hint: '距离太远够不到，请先靠近或清理障碍', ...walkError, was: b.name };
    }

    // Equip best harvest tool & check harvestability
    const tool = this.pickBestToolForBlock(b);
    if (tool) await this.bot.equip(tool, 'hand').catch(() => {});
    const heldId = this.bot.heldItem ? this.bot.heldItem.type : null;
    if (!force && typeof b.canHarvest === 'function' && !b.canHarvest(heldId)) {
      return {
        ok: false,
        reason: 'no_proper_tool',
        was: b.name,
        held: this.bot.heldItem?.name || null,
        hint: `当前工具无法采落 ${b.name}，请先合成/装备合适镐子（硬挖可传 {force:true}）`,
      };
    }

    const beforeInv = snapshotInventory(this.bot);
    const wasName = b.name;
    let broke = false;
    try {
      broke = await this.digWithTimeout(b, 8000);
    } catch (e) {
      const msg = String(e?.message || e);
      return {
        ok: false,
        reason: msg.includes('超时') ? 'timeout' : 'dig_failed',
        was: wasName,
        after: this.bot.blockAt(target)?.name || wasName,
        hint: msg,
      };
    }

    const afterName = this.bot.blockAt(target)?.name || 'air';
    if (!broke) {
      return { ok: false, reason: 'not_confirmed', was: wasName, after: afterName, hint: '服务器未确认方块破坏（可能被弹回或视角受阻）' };
    }

    if (collect && !this.isCancelled(token)) {
      await sleep(120);
      await this.collectNearbyDrops(4, token);
    }
    const { produced } = diffInventory(beforeInv, snapshotInventory(this.bot));
    return { ok: true, was: wasName, after: afterName, got: produced };
  },

  findItemMatching(query) {
    if (!query) return null;
    const { ids } = expandIds(query, this.mcData, 'item');
    const wanted = new Set(ids);
    return this.bot.inventory.items().find((i) => wanted.has(i.name)) || null;
  },

  async placeFluidAt(targetPos, bucketItem, opts = {}) {
    const fluidType = FLUID_BUCKETS[bucketItem.name];
    const beforeBlock = this.bot.blockAt(targetPos);
    const beforePack = packBlock(beforeBlock);
    if (!beforeBlock) return { ok: false, reason: 'not_loaded', hint: '目标区块未加载' };
    if (beforePack?.fluid?.type === fluidType && beforePack?.fluid?.source) {
      return { ok: true, placed: fluidType, alreadySource: true };
    }
    if (!REPLACEABLE.has(beforeBlock.name) && beforeBlock.name !== fluidType) {
      return { ok: false, reason: 'occupied', before: beforeBlock.name, hint: `目标格已有 ${beforeBlock.name}，先挖空再倒水` };
    }

    // Build support candidates bordering targetPos (floor first, then walls)
    const supportDirs = opts?.against
      ? [new Vec3(normPos(opts.against).x - targetPos.x, normPos(opts.against).y - targetPos.y, normPos(opts.against).z - targetPos.z)]
      : [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

    const supports = [];
    for (const d of supportDirs) {
      const sp = targetPos.plus(d);
      const sb = this.bot.blockAt(sp);
      if (sb && sb.boundingBox === 'block' && !isInteractiveBlock(sb)) {
        // Point right inside the face of support block touching targetPos
        const faceOffset = d.scaled(-0.5);
        const aimPt = sp.offset(0.5 + faceOffset.x * 0.96, 0.5 + faceOffset.y * 0.96, 0.5 + faceOffset.z * 0.96);
        supports.push({ sb, sp, aimPt, d, expectedFace: d.scaled(-1) });
      }
    }
    if (supports.length === 0) {
      return { ok: false, reason: 'no_support', hint: '目标格下方或四周没有非交互实心块可瞄准，请先在下方垫方块' };
    }

    const pickVisibleSupport = () => {
      const eye = this.getEyePos();
      for (const cand of supports) {
        const dist = eye.distanceTo(cand.aimPt);
        if (dist > 4.4) continue;
        const dir = cand.aimPt.minus(eye).normalize();
        const hit = this.bot.world.raycast(eye, dir, 5);
        if (!hit || !hit.position.equals(cand.sp)) continue;
        // Verify the ray hits the face pointing INTO targetPos (not the top/outer face of a rim block!)
        const faceVec = hit.face !== undefined
          ? [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1), new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0)][hit.face]
          : null;
        if (faceVec && !faceVec.equals(cand.expectedFace)) continue;
        return cand;
      }
      return null;
    };

    let chosen = pickVisibleSupport();

    // If current vantage cannot directly see an inner support face (e.g. 1x1 pit rim blocks sight from 2+ blocks away),
    // step right up to the rim (1..2 blocks away) and re-verify raycast!
    if (!chosen && !opts?.noMove) {
      const stand = this.findSafeStandNear(targetPos, 0.9, 2.6) || this.findSafeStandNear(targetPos, 1.2, 3.8);
      if (stand) {
        try {
          await this.gotoGoal(new goals.GoalNear(stand.x, stand.y, stand.z, 0.7), 8000);
          await sleep(100);
        } catch {}
      }
      chosen = pickVisibleSupport();
    }

    if (!chosen) {
      return {
        ok: false,
        reason: 'line_of_sight_blocked',
        hint: '视线被门/栅栏/坑沿挡住无法直接瞄准目标内壁或坑底，请走近坑边再倒',
      };
    }

    await this.bot.equip(bucketItem, 'hand');
    await sleep(80);
    const beforeInv = snapshotInventory(this.bot);
    await this.bot.lookAt(chosen.aimPt, true);
    await sleep(120);
    this.bot.activateItem(false);
    await sleep(280);

    const { produced, consumed } = diffInventory(beforeInv, snapshotInventory(this.bot));
    const afterPack = packBlock(this.bot.blockAt(targetPos));
    const isTargetSource = fluidType === 'powder_snow'
      ? afterPack?.name === 'powder_snow'
      : Boolean(afterPack?.fluid?.type === fluidType && afterPack?.fluid?.source);

    if (isTargetSource) {
      return { ok: true, placed: fluidType, at: { x: targetPos.x, y: targetPos.y, z: targetPos.z }, consumed, produced };
    }

    // Bucket emptied but water didn't become source at targetPos -> locate where it actually landed!
    if (consumed[bucketItem.name]) {
      let landedAt = null;
      for (let dy = 2; dy >= -2 && !landedAt; dy--) {
        for (let dx = -2; dx <= 2 && !landedAt; dx++) {
          for (let dz = -2; dz <= 2 && !landedAt; dz++) {
            const cp = targetPos.offset(dx, dy, dz);
            const pk = packBlock(this.bot.blockAt(cp));
            if (pk?.fluid?.type === fluidType && pk?.fluid?.source) {
              landedAt = { x: cp.x, y: cp.y, z: cp.z };
            }
          }
        }
      }
      return {
        ok: false,
        reason: 'landed_elsewhere',
        where: landedAt,
        after: afterPack?.name || 'air',
        hint: landedAt
          ? `液体落到了 (${landedAt.x},${landedAt.y},${landedAt.z}) 而非目标格，请先用 api.useBlock(where, {item:'bucket'}) 收回`
          : '桶已倒空但目标格未形成水源，请检查周围地形',
      };
    }

    return { ok: false, reason: 'not_confirmed', after: afterPack?.name || 'air', hint: '倒水未生效，请调整站位重试' };
  },

  // Unified v2 place: supports blocks, signs (+text), liquids (water_bucket/lava_bucket), and crops (seeds)
  async placePos(posInput, itemId, opts = {}, token = undefined) {
    checkUnknownOpts(opts, ['against', 'text', 'back', 'standing', 'noMove'], 'api.place');
    if (!itemId || typeof itemId !== 'string') {
      throw new Error('api.place(pos, item, opts?) 必须提供有效的 item 物品 ID，如 api.place(pos, "oak_planks")');
    }
    const p = normPos(posInput, { label: 'pos' });
    const targetPos = new Vec3(p.x, p.y, p.z);

    const mat = this.findItemMatching(itemId);
    if (!mat) {
      return { ok: false, reason: 'missing_item', item: itemId, hint: `背包里没有 ${itemId}` };
    }

    // 1. Symmetric fluid placement
    if (FLUID_BUCKETS[mat.name]) {
      return await this.placeFluidAt(targetPos, mat, opts);
    }

    const existing = this.bot.blockAt(targetPos);
    if (!existing) return { ok: false, reason: 'not_loaded', hint: '目标区块未加载' };
    const beforeName = existing.name;

    // 2. Symmetric seed planting: place(airAboveFarmland, 'wheat_seeds')
    if (SEED_TO_CROP[mat.name]) {
      if (!isAirLike(existing)) {
        return { ok: false, reason: 'occupied', before: beforeName, hint: `种植格已有 ${beforeName}` };
      }
      const soil = this.bot.blockAt(targetPos.offset(0, -1, 0));
      if (!soil || soil.name !== 'farmland') {
        return { ok: false, reason: 'wrong_block', below: soil?.name || 'air', hint: '种子必须种在 farmland 正上方那一格' };
      }
      if (!opts?.noMove && this.getEyePos().distanceTo(targetPos.offset(0.5, 0, 0.5)) > 4.2) {
        const walkError = await this.approach(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 2.5), 8000, token);
        if (walkError) return { ok: false, ...walkError, before: beforeName };
      }
      await this.bot.equip(mat, 'hand');
      await sleep(60);
      await this.bot.lookAt(soil.position.offset(0.5, 1.0, 0.5), true);
      await sleep(60);
      try {
        await Promise.race([
          this.bot.placeBlock(soil, new Vec3(0, 1, 0)),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
        ]);
      } catch {}
      await sleep(140);
      const afterName = this.bot.blockAt(targetPos)?.name || 'air';
      const ok = afterName === SEED_TO_CROP[mat.name];
      return ok
        ? { ok: true, placed: afterName, before: beforeName, after: afterName }
        : { ok: false, reason: 'not_confirmed', before: beforeName, after: afterName, hint: '播种未生效，请检查光线或站位' };
    }

    // 3. Regular block placement
    if (!REPLACEABLE.has(existing.name)) {
      return { ok: false, reason: 'occupied', before: beforeName, after: beforeName, hint: `目标格已被 ${beforeName} 占用` };
    }

    const isSignItem = mat.name.endsWith('_sign') && !mat.name.includes('hanging');
    const wallDirs = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    let dirs;
    if (opts?.against) {
      const ag = normPos(opts.against, { label: 'against' });
      const d = new Vec3(ag.x - targetPos.x, ag.y - targetPos.y, ag.z - targetPos.z);
      if (Math.abs(d.x) + Math.abs(d.y) + Math.abs(d.z) !== 1) {
        throw new Error('opts.against 必须与目标格相邻（曼哈顿距离为 1）');
      }
      dirs = [d];
    } else {
      dirs = (isSignItem && !opts?.standing)
        ? [...wallDirs, new Vec3(0, -1, 0), new Vec3(0, 1, 0)]
        : [new Vec3(0, -1, 0), ...wallDirs, new Vec3(0, 1, 0)];
    }

    const candidates = [];
    for (const d of dirs) {
      const nb = this.bot.blockAt(targetPos.plus(d));
      if (nb && !REPLACEABLE.has(nb.name) && nb.boundingBox === 'block') {
        candidates.push({ nb, faceVec: d.scaled(-1), interactive: isInteractiveBlock(nb) });
      }
    }
    const chosen = candidates.find((c) => !c.interactive) || candidates[0] || null;
    if (!chosen) {
      return { ok: false, reason: 'no_support', before: beforeName, after: beforeName, hint: '目标格四周没有可依附的实心块，请先垫块' };
    }
    const { nb: refBlock, faceVec } = chosen;

    // Move safely within reach without stepping off bridges or into lava
    const center = targetPos.offset(0.5, 0.5, 0.5);
    const feetDist = this.bot.entity.position.distanceTo(targetPos);
    const eyeDist = this.getEyePos().distanceTo(center);
    let walkError = null;
    if (!opts?.noMove && (eyeDist > 4.3 || feetDist < 1.35)) {
      const stand = this.findSafeStandNear(targetPos, 1.5, 4.0);
      const goal = stand
        ? new goals.GoalNear(stand.x, stand.y, stand.z, 0.8)
        : new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 2.5);
      walkError = await this.approach(goal, 6500, token);
    }

    const curEyeDist = this.getEyePos().distanceTo(center);
    if (curEyeDist > 4.6) {
      return { ok: false, reason: 'out_of_reach', hint: '距离目标太远，请先走近', ...walkError, distance: Number(curEyeDist.toFixed(2)), before: beforeName, after: beforeName };
    }

    const bp = this.bot.entity.position;
    if (
      Math.abs(bp.x - (targetPos.x + 0.5)) < 0.8 &&
      Math.abs(bp.z - (targetPos.z + 0.5)) < 0.8 &&
      bp.y <= targetPos.y + 0.5 &&
      bp.y + 1.8 >= targetPos.y
    ) {
      return { ok: false, reason: 'player_in_way', before: beforeName, after: beforeName, hint: '自己站在目标格里，请退开一格' };
    }

    try {
      await this.bot.equip(mat, 'hand');
      await sleep(70);
      if (!this.bot.heldItem || this.bot.heldItem.name !== mat.name) {
        const fresh = this.findItemMatching(mat.name);
        if (!fresh) return { ok: false, reason: 'missing_item', item: mat.name, before: beforeName, after: beforeName };
        await this.bot.equip(fresh, 'hand');
        await sleep(80);
      }
      if (!this.bot.heldItem || this.bot.heldItem.name !== mat.name) {
        return { ok: false, reason: 'not_equipped', item: mat.name, held: this.bot.heldItem?.name || null, before: beforeName, after: beforeName };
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
      const matchesPlaced = (itemName, blockName) => {
        if (!blockName || REPLACEABLE.has(blockName)) return false;
        if (blockName === itemName) return true;
        // Handle wall-mounted variants (torch -> wall_torch, oak_sign -> oak_wall_sign, redstone_torch -> redstone_wall_torch)
        if (blockName === `wall_${itemName}`) return true;
        if (itemName.endsWith('_sign') && blockName === itemName.replace(/_sign$/, '_wall_sign')) return true;
        if (itemName.endsWith('_torch') && blockName === itemName.replace(/_torch$/, '_wall_torch')) return true;
        if (itemName.endsWith('_banner') && blockName === itemName.replace(/_banner$/, '_wall_banner')) return true;
        if (itemName === 'redstone' && blockName === 'redstone_wire') return true;
        if (itemName === 'string' && blockName === 'tripwire') return true;
        return false;
      };
      const confirmed = Boolean(afterBlock && matchesPlaced(mat.name, afterName));
      if (!confirmed) {
        return { ok: false, reason: 'not_confirmed', item: mat.name, before: beforeName, after: afterName, hint: '服务器未确认放置目标方块（可能受保护、实体挡住或放错了方块）' };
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
      return { ok: false, reason, hint: msg, item: mat.name, before: beforeName, after: afterBlock?.name || beforeName };
    }
  },

  async setSignText(pos, text = '', back = false) {
    const p = normPos(pos, { label: 'pos' });
    const target = new Vec3(p.x, p.y, p.z);
    const b = this.bot.blockAt(target);
    if (!b || !b.name?.includes('sign')) {
      return { ok: false, reason: 'wrong_block', found: b?.name || 'air', hint: `(${target.x},${target.y},${target.z}) 不是告示牌` };
    }
    if (this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 4.4) {
      await this.gotoGoal(new goals.GoalNear(target.x, target.y, target.z, 3), 8000).catch(() => {});
    }
    const rawLines = Array.isArray(text) ? text.map(String) : String(text ?? '').split(/\r?\n/);
    const lines = rawLines.slice(0, 4).map((l) => l.slice(0, 45));
    try {
      this.bot.updateSign(b, lines.join('\n'), Boolean(back));
      await sleep(150);
      return { ok: true, sign: b.name, pos: p, lines, back: Boolean(back) };
    } catch (e) {
      return { ok: false, reason: 'update_sign_failed', hint: String(e?.message || e) };
    }
  },

  // Unified v2 useBlock: doors/gates/levers/hoes/beds/signs/bucket-scooping — NEVER falls back to placeBlock!
  async useBlockPos(posInput, opts = {}, token = undefined) {
    checkUnknownOpts(opts, ['item', 'text', 'back', 'noMove'], 'api.useBlock');
    const p = normPos(posInput, { label: 'pos' });
    const target = new Vec3(p.x, p.y, p.z);
    const block = this.bot.blockAt(target);
    if (!block) return { ok: false, reason: 'not_loaded', hint: '目标区块未加载' };
    if (isAirLike(block)) return { ok: false, reason: 'wrong_block', before: block.name, hint: '目标格是空气，无法右键交互' };

    // Redirect containers/furnaces to their dedicated declarative APIs
    if (CONTAINER_BLOCKS.has(block.name)) {
      return { ok: false, reason: 'wrong_block', before: block.name, hint: `操作 ${block.name} 请改用 api.chest(pos, {take?, put?})` };
    }
    if (FURNACE_BLOCKS.has(block.name)) {
      return { ok: false, reason: 'wrong_block', before: block.name, hint: `操作 ${block.name} 请改用 api.furnace(pos, {input?, fuel?, take?})` };
    }

    // 1. Update sign text directly
    if (opts?.text !== undefined && block.name.includes('sign')) {
      return await this.setSignText(target, opts.text, Boolean(opts.back));
    }

    // 2. Bed -> bot.sleep
    if (this.bot.isABed(block)) {
      if (!opts?.noMove && this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 3.2) {
        await this.gotoGoal(new goals.GoalNear(target.x, target.y, target.z, 2), 10000).catch(() => {});
      }
      try {
        await this.bot.sleep(block);
        return { ok: true, sleeping: true, before: block.name, after: block.name };
      } catch (e) {
        const msg = String(e?.message || e);
        let reason = 'cannot_sleep';
        if (/night|thunder/i.test(msg)) reason = 'not_night';
        else if (/monster/i.test(msg)) reason = 'monsters_nearby';
        else if (/occupied/i.test(msg)) reason = 'occupied';
        else if (/far/i.test(msg)) reason = 'out_of_reach';
        return { ok: false, reason, hint: msg };
      }
    }

    // 3. Bucket scooping fluid (water / lava)
    const reqItem = opts?.item ? String(opts.item).trim().toLowerCase().replace(/^minecraft:/, '') : '';
    if (reqItem === 'bucket' || (!reqItem && this.bot.heldItem?.name === 'bucket' && (block.name === 'water' || block.name === 'lava'))) {
      const pk = packBlock(block);
      if (!pk?.fluid) {
        return { ok: false, reason: 'wrong_block', before: block.name, hint: `目标格是 ${block.name}，不是液体` };
      }
      if (!pk.fluid.source) {
        return { ok: false, reason: 'not_a_source', before: block.name, fluid: pk.fluid, hint: '这格是流动水/下落水，请对准静态水源 (fluid.source === true) 舀取' };
      }
      const bucket = this.findItemMatching('bucket');
      if (!bucket) return { ok: false, reason: 'missing_item', item: 'bucket', hint: '背包里没有空铁桶 bucket' };

      if (!opts?.noMove && this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 3.8) {
        const walkError = await this.approach(new goals.GoalNear(target.x, target.y, target.z, 2.5), 10000, token);
        if (walkError) return { ok: false, ...walkError, before: block.name };
      }
      await this.bot.equip(bucket, 'hand');
      await sleep(80);
      const beforeInv = snapshotInventory(this.bot);
      await this.bot.lookAt(target.offset(0.5, 0.5, 0.5), true);
      await sleep(120);
      this.bot.activateItem(false);
      await sleep(260);
      const { produced, consumed } = diffInventory(beforeInv, snapshotInventory(this.bot));
      const gotBucket = Object.keys(produced).find((k) => k.endsWith('_bucket'));
      if (gotBucket) {
        return { ok: true, before: block.name, after: this.bot.blockAt(target)?.name || 'air', used: consumed, got: produced };
      }
      return { ok: false, reason: 'not_confirmed', before: block.name, hint: '未舀到液体，可能视线被阻挡或距离过远' };
    }

    // Redirect water_bucket/lava_bucket to api.place for clean symmetry
    if (FLUID_BUCKETS[reqItem]) {
      return { ok: false, reason: 'wrong_api', hint: `倒液体请用 api.place(目标空气格, "${reqItem}")` };
    }

    // 4. General block right-click (doors, fence gates, levers, buttons, hoe tilling, bone_meal)
    if (reqItem) {
      const it = this.findItemMatching(reqItem);
      if (!it) return { ok: false, reason: 'missing_item', item: reqItem, hint: `背包里没有 ${reqItem}` };
      await this.bot.equip(it, 'hand');
      await sleep(70);
    }

    if (!opts?.noMove && this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 4.2) {
      const walkError = await this.approach(new goals.GoalNear(target.x, target.y, target.z, 2.8), 10000, token);
      if (walkError && this.getEyePos().distanceTo(target.offset(0.5, 0.5, 0.5)) > 4.8) return { ok: false, ...walkError, before: block.name };
    }
    const fresh = this.bot.blockAt(target);
    if (!fresh) return { ok: false, reason: 'not_loaded' };

    const beforePack = packBlock(fresh);
    const beforeInv = snapshotInventory(this.bot);
    let openedWindow = null;
    const onWin = (w) => { openedWindow = w; };
    this.bot.once('windowOpen', onWin);

    try {
      await this.bot.lookAt(target.offset(0.5, 0.9, 0.5), true);
      await sleep(80);
      await Promise.race([
        this.bot.activateBlock(fresh, new Vec3(0, 1, 0)),
        new Promise((_, rej) => setTimeout(() => rej(new Error('交互超时')), 3000)),
      ]);
      await sleep(160);
    } catch (e) {
      this.bot.removeListener('windowOpen', onWin);
      return { ok: false, reason: 'use_failed', before: beforePack, hint: String(e?.message || e) };
    } finally {
      this.bot.removeListener('windowOpen', onWin);
      if (openedWindow) {
        try { await this.bot.closeWindow(openedWindow); } catch {}
      }
    }

    const afterPack = packBlock(this.bot.blockAt(target));
    const { produced, consumed } = diffInventory(beforeInv, snapshotInventory(this.bot));
    const blockChanged = beforePack.name !== afterPack?.name || JSON.stringify(beforePack.props) !== JSON.stringify(afterPack?.props);
    const invChanged = Object.keys(produced).length > 0 || Object.keys(consumed).length > 0;
    const ok = blockChanged || invChanged || Boolean(openedWindow);

    return {
      ok,
      ...(ok ? {} : { reason: 'no_effect', hint: '右键方块未检测到状态或背包变化' }),
      before: { name: beforePack.name, props: beforePack.props },
      after: afterPack ? { name: afterPack.name, props: afterPack.props } : null,
      ...(Object.keys(consumed).length ? { used: consumed } : {}),
      ...(Object.keys(produced).length ? { got: produced } : {}),
    };
  },

  async useItemRaw(itemId = '', opts = {}) {
    checkUnknownOpts(opts, ['offHand', 'holdMs'], 'api.useItem');
    const offHand = Boolean(opts?.offHand);
    const holdMs = Math.max(0, Math.min(5000, Number(opts?.holdMs) || 0));

    if (itemId) {
      const it = this.findItemMatching(itemId);
      if (!it) return { ok: false, reason: 'missing_item', item: itemId, hint: `背包里没有 ${itemId}` };
      await this.bot.equip(it, offHand ? 'off-hand' : 'hand');
      await sleep(80);
    }

    await sleep(80);
    const beforeInv = snapshotInventory(this.bot);
    this.bot.activateItem(offHand);
    if (holdMs > 0) {
      await sleep(holdMs);
      try { this.bot.deactivateItem(); } catch {}
      await sleep(140);
    } else {
      await sleep(240);
    }
    const { produced, consumed } = diffInventory(beforeInv, snapshotInventory(this.bot));
    const changed = Object.keys(produced).length > 0 || Object.keys(consumed).length > 0;
    return {
      ok: true,
      changed,
      held: this.bot.heldItem ? this.bot.heldItem.name : null,
      used: consumed,
      got: produced,
    };
  },

  getRecipeInfo(itemQuery) {
    const clean = toIds(itemQuery)[0];
    if (!clean) return null;
    const itemDef = this.mcData.itemsByName[clean];
    if (!itemDef) return null;
    const list = this.mcData.recipes[itemDef.id];
    if (!Array.isArray(list) || list.length === 0) return null;
    const r = list[0];
    const yields = r.result?.count || 1;
    const needs = {};
    const addIng = (ing) => {
      const id = typeof ing === 'number' ? ing : (Array.isArray(ing) ? ing[0] : ing?.id);
      if (id == null || id < 0) return;
      const name = this.mcData.items[id]?.name;
      if (name) needs[name] = (needs[name] || 0) + 1;
    };
    let table = false;
    if (r.inShape) {
      if (r.inShape.length > 2 || r.inShape.some((row) => row.length > 2)) table = true;
      for (const row of r.inShape) for (const cell of row) addIng(cell);
    } else if (r.ingredients) {
      if (r.ingredients.length > 4) table = true;
      for (const ing of r.ingredients) addIng(ing);
    }
    return { item: clean, yields, needs, table };
  },

  computeMissingForCraft(itemName, desiredCount) {
    const info = this.getRecipeInfo(itemName);
    if (!info) return null;
    const runs = Math.ceil(desiredCount / info.yields);
    const inv = snapshotInventory(this.bot);
    const missing = {};
    for (const [mat, qtyPerRun] of Object.entries(info.needs)) {
      const needTotal = qtyPerRun * runs;
      const have = inv[mat] || 0;
      if (have < needTotal) missing[mat] = needTotal - have;
    }
    return { missing, needsTable: info.table, yields: info.yields };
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
          for (let x = 0; x < row.length; x++) addSlot(row[x], 1 + x + w * y);
        }
      } else if (recipe.ingredients) {
        let nextSlot = 1;
        for (const ing of recipe.ingredients) {
          if (nextSlot > gridEnd) break;
          addSlot(ing, nextSlot++);
        }
      }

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
        if (win.selectedItem) {
          await bot.putSelectedItemRange(invStart, invEnd, win, null);
          await syncWinSafe(win);
        }
      }

      await syncWinSafe(win);
      await sleep(60);

      const resultSlot = win.slots[0];
      if (!resultSlot || resultSlot.type !== recipe.result.id) {
        throw new Error(`配方输出槽未生成目标物品 (slot0=${resultSlot?.name || 'empty'})`);
      }

      await bot.clickWindow(0, 0, 0);
      await sleep(60);
      if (win.selectedItem) {
        await bot.putSelectedItemRange(invStart, invEnd, win, null);
      }
      await syncWinSafe(win);
    } finally {
      if (openedTable && win) {
        try { await bot.closeWindow(win); } catch {}
      } else if (!openedTable && win) {
        // Return any stranded items from 2x2 player craft grid (slots 1..4) back to inventory on failure
        try {
          if (win.selectedItem) await bot.putSelectedItemRange(win.inventoryStart, win.inventoryEnd, win, null);
          for (let s = 1; s <= 4; s++) {
            if (win.slots[s]) {
              await bot.clickWindow(s, 0, 0);
              await sleep(30);
              if (win.selectedItem) await bot.putSelectedItemRange(win.inventoryStart, win.inventoryEnd, win, null);
            }
          }
        } catch {}
      }
    }
  },

  // Unified v2 craft: count = desired OUTPUT quantity (not recipe runs), returns missing materials on failure
  async craftItem(itemQuery, desiredCount = 1, token = undefined) {
    const wantedCount = Math.max(1, Math.min(256, Math.floor(Number(desiredCount) || 1)));
    const { ids: candidateNames, unknown } = expandIds(itemQuery, this.mcData, 'item');
    if (candidateNames.length === 0) {
      throw new Error(`未知物品 ID: ${unknown.join(', ') || itemQuery}（请使用标准 MC 英文 ID，如 'oak_planks'）`);
    }

    let tableBlock = this.bot.findBlock({
      matching: this.mcData.blocksByName.crafting_table?.id,
      maxDistance: 24,
    });
    let autoPlacedTablePos = null;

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
        const res = await this.placePos(p, 'crafting_table');
        if (res?.ok) {
          await sleep(220);
          tableBlock = this.bot.blockAt(p);
          autoPlacedTablePos = { x: p.x, y: p.y, z: p.z };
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
        // Only auto-place a crafting_table if we actually have enough ingredients for at least 1 craft
        const tableRecipes = this.bot.recipesFor(itemDef.id, null, 1, true);
        if (tableRecipes && tableRecipes.length > 0) {
          const tbl = await ensureTablePlaced();
          if (tbl) {
            recipes = this.bot.recipesFor(itemDef.id, null, 1, tbl);
            useTable = tbl;
          }
        }
      }
      if (!recipes || recipes.length === 0) continue;

      const yieldPerRun = Math.max(1, recipes[0]?.result?.count || 1);
      const runsNeeded = Math.max(1, Math.min(64, Math.ceil(wantedCount / yieldPerRun)));

      const startInv = snapshotInventory(this.bot);
      let completedRuns = 0;
      let stopReason = null;
      let errMsg = null;

      try {
        if (useTable) {
          await this.gotoGoal(new goals.GoalNear(useTable.position.x, useTable.position.y, useTable.position.z, 3), 12000, token);
        }

        for (let i = 0; i < runsNeeded; i++) {
          if (this.isCancelled(token)) {
            stopReason = 'cancelled';
            break;
          }
          const curMade = (snapshotInventory(this.bot)[name] || 0) - (startInv[name] || 0);
          if (curMade >= wantedCount) break;

          const stepRecipes = this.bot.recipesFor(itemDef.id, null, 1, useTable);
          if (!stepRecipes || stepRecipes.length === 0) {
            stopReason = 'missing_item';
            break;
          }

          const stepBefore = snapshotInventory(this.bot);
          if (typeof this.bot.clickWindow === 'function' && typeof this.bot.putSelectedItemRange === 'function') {
            await this.safeCraftOnce(stepRecipes[0], useTable);
          } else {
            await this.bot.craft(stepRecipes[0], 1, useTable);
          }
          await sleep(160);
          const stepDiff = diffInventory(stepBefore, snapshotInventory(this.bot));

          const unexpectedStep = {};
          for (const [k, v] of Object.entries(stepDiff.produced)) {
            if (k !== name) unexpectedStep[k] = v;
          }
          if (Object.keys(unexpectedStep).length > 0) {
            stopReason = 'unexpected_output';
            errMsg = `合成 ${name} 出现非预期产物 ${JSON.stringify(unexpectedStep)}，已停止`;
            if ((stepDiff.produced[name] || 0) > 0) completedRuns++;
            break;
          }
          if ((stepDiff.produced[name] || 0) <= 0) {
            stopReason = 'not_confirmed';
            errMsg = `合成 ${name} 第 ${i + 1} 次未在背包确认到产物`;
            break;
          }
          completedRuns++;
        }
      } catch (e) {
        await sleep(160);
        stopReason = 'craft_failed';
        errMsg = `合成 ${name} 失败：${e.message}`;
      }

      const { produced, consumed } = diffInventory(startInv, snapshotInventory(this.bot));
      const madeCount = produced[name] || 0;
      const unexpected = {};
      for (const [k, v] of Object.entries(produced)) {
        if (k !== name) unexpected[k] = v;
      }
      const hasUnexpected = Object.keys(unexpected).length > 0;
      const ok = !stopReason && !hasUnexpected && madeCount >= wantedCount;

      const missInfo = !ok ? this.computeMissingForCraft(name, Math.max(1, wantedCount - madeCount)) : null;
      return {
        ok,
        ...(ok ? {} : { reason: stopReason || (hasUnexpected ? 'unexpected_output' : 'not_confirmed') }),
        item: name,
        made: produced,
        consumed,
        ...(missInfo?.missing && Object.keys(missInfo.missing).length ? { missing: missInfo.missing } : {}),
        ...(autoPlacedTablePos ? { table: autoPlacedTablePos } : {}),
        ...(hasUnexpected ? { unexpected } : {}),
        ...(errMsg ? { hint: errMsg } : {}),
      };
    }

    const first = candidateNames[0];
    const missInfo = this.computeMissingForCraft(first, wantedCount);
    const needsTable = Boolean(missInfo?.needsTable && !tableBlock);
    return {
      ok: false,
      reason: needsTable && (!missInfo?.missing || Object.keys(missInfo.missing).length === 0) ? 'no_table' : 'missing_item',
      item: first,
      made: {},
      consumed: {},
      ...(missInfo?.missing && Object.keys(missInfo.missing).length ? { missing: missInfo.missing } : {}),
      hint: needsTable
        ? `合成 ${first} 需要工作台（附近 24 格与背包均无 crafting_table）`
        : `缺少合成 ${first} x${wantedCount} 的材料`,
    };
  },
};
