const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { ITEM_ALIASES, resolveNames } = require('../aliases');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REPLACEABLE = new Set([
  'air', 'cave_air', 'void_air', 'short_grass', 'tall_grass',
  'fern', 'large_fern', 'dandelion', 'poppy', 'snow', 'water',
]);

const BUILDABLE_PRIORITY = [
  'oak_planks', 'spruce_planks', 'birch_planks', 'dark_oak_planks', 'cherry_planks', 'jungle_planks', 'acacia_planks',
  'cobblestone', 'cobbled_deepslate', 'stone_bricks', 'stone',
  'oak_log', 'spruce_log', 'birch_log', 'dirt',
];

module.exports = {
  findBuildingMaterial(preferredQuery = '') {
    const items = this.bot.inventory.items();
    if (preferredQuery) {
      const wanted = new Set(resolveNames(preferredQuery, ITEM_ALIASES, this.mcData.itemsByName));
      const match = items.find((i) => wanted.has(i.name) || i.name.includes(preferredQuery.toLowerCase()));
      if (match) return match;
    }
    for (const name of BUILDABLE_PRIORITY) {
      const found = items.find((i) => i.name === name);
      if (found) return found;
    }
    return null;
  },

  async placeSingleBlockAt(targetPos, materialQuery) {
    const existing = this.bot.blockAt(targetPos);
    if (!existing || !REPLACEABLE.has(existing.name)) return false;

    const mat = this.findBuildingMaterial(materialQuery);
    if (!mat) return 'NO_MATERIAL';

    const dirs = [
      new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
      new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0),
    ];
    let refBlock = null;
    let faceVec = null;
    for (const d of dirs) {
      const nb = this.bot.blockAt(targetPos.plus(d));
      if (nb && !REPLACEABLE.has(nb.name) && nb.boundingBox === 'block') {
        refBlock = nb;
        faceVec = d.scaled(-1);
        break;
      }
    }
    if (!refBlock) return false;

    const dist = this.bot.entity.position.distanceTo(targetPos);
    if (dist > 4.2 || dist < 1.35) {
      try {
        await this.gotoGoal(new goals.GoalNear(targetPos.x + 2, targetPos.y, targetPos.z + 2, 2), 6000);
      } catch {
        try {
          await this.gotoGoal(new goals.GoalNear(targetPos.x - 2, targetPos.y, targetPos.z - 2, 2), 5000);
        } catch {}
      }
    }

    const bp = this.bot.entity.position;
    if (
      Math.abs(bp.x - (targetPos.x + 0.5)) < 0.8 &&
      Math.abs(bp.z - (targetPos.z + 0.5)) < 0.8 &&
      bp.y <= targetPos.y + 0.5 &&
      bp.y + 1.8 >= targetPos.y
    ) {
      return false;
    }

    try {
      await this.bot.equip(mat, 'hand');
      await Promise.race([
        this.bot.placeBlock(refBlock, faceVec),
        new Promise((_, rej) => setTimeout(() => rej(new Error('放置超时')), 3500)),
      ]);
      await sleep(120);
      return true;
    } catch {
      return false;
    }
  },

  async buildShelter(width = 5, depth = 5, height = 3, materialQuery = '') {
    const W = Math.max(4, Math.min(7, Number(width) || 5));
    const D = Math.max(4, Math.min(7, Number(depth) || 5));
    const H = Math.max(3, Math.min(4, Number(height) || 3));

    if (!this.findBuildingMaterial(materialQuery)) {
      return { ok: false, error: '背包里没有建筑方块（木板、圆石、原木或泥土），先给我点材料吧！' };
    }

    this.cancelCurrentTask();
    this.cancelled = false;
    this.mode = 'busy';

    const base = this.bot.entity.position.floored();
    const ox = base.x + 2;
    const oy = base.y;
    const oz = base.z - Math.floor(D / 2);
    const doorZ = oz + Math.floor(D / 2);

    const plan = [];
    for (let dy = 0; dy < H; dy++) {
      for (let dx = 0; dx < W; dx++) {
        for (let dz = 0; dz < D; dz++) {
          const isEdge = dx === 0 || dx === W - 1 || dz === 0 || dz === D - 1;
          if (!isEdge) continue;
          if (dx === 0 && (oz + dz === doorZ) && dy < 2) continue;
          plan.push(new Vec3(ox + dx, oy + dy, oz + dz));
        }
      }
    }
    for (let dx = 0; dx < W; dx++) {
      for (let dz = 0; dz < D; dz++) {
        plan.push(new Vec3(ox + dx, oy + H, oz + dz));
      }
    }

    let placed = 0;
    let outOfMaterial = false;
    const deadline = Date.now() + 90000;

    try {
      for (const pos of plan) {
        if (this.cancelled || Date.now() > deadline) break;
        const res = await this.placeSingleBlockAt(pos, materialQuery);
        if (res === 'NO_MATERIAL') {
          outOfMaterial = true;
          break;
        }
        if (res === true) placed++;
      }
    } finally {
      this.mode = 'idle';
    }

    if (this.cancelled) return { ok: true, placed, message: `已暂停盖房，刚才放了 ${placed} 块方块。` };
    if (placed === 0) return { ok: false, placed: 0, error: '周围地形太窄或缺少可依托方块，换块平地试试吧！' };
    if (outOfMaterial) return { ok: true, placed, message: `材料用完啦！已盖好 ${placed}/${plan.length} 块方块。` };
    return { ok: true, placed, message: `小房子盖好啦！共放了 ${placed} 块方块（${W}x${D}x${H}，已留门和屋顶）！` };
  },
};
