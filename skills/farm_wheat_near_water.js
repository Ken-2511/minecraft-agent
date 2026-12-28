// @description 复用 find_nearest_water 定位水源，在周围 9×9 水润范围内开垦并播种小麦，支持 args: { radius }

const findNearestWater = require('./find_nearest_water');
const startTime = Date.now();

const water = await findNearestWater({ radius: Number(args?.radius) || 32 });
if (!water || !water.found) {
  return { ok: false, error: '附近未找到水源' };
}

const inv = api.getInventory();
const hoeNames = ['netherite_hoe', 'diamond_hoe', 'iron_hoe', 'stone_hoe', 'golden_hoe', 'wooden_hoe'];
const hoe = hoeNames.find((h) => (inv[h] || 0) > 0);
if (!hoe) {
  return { ok: false, center: { x: water.x, y: water.y, z: water.z }, error: '背包缺少锄头' };
}

await api.goto(water.x, water.y + 1, water.z, 2);

let tilled = 0;
let planted = 0;
const grassSet = new Set(['short_grass', 'tall_grass', 'fern', 'large_fern']);

for (let dx = -4; dx <= 4; dx++) {
  for (let dz = -4; dz <= 4; dz++) {
    if (api.isCancelled() || Date.now() - startTime > 52000) break;
    if (dx === 0 && dz === 0) continue;

    const tx = water.x + dx;
    const ty = water.y;
    const tz = water.z + dz;
    const blk = api.blockAt(tx, ty, tz);
    const above = api.blockAt(tx, ty + 1, tz);
    if (!blk) continue;

    if (above && grassSet.has(above.name)) {
      await api.digAt(tx, ty + 1, tz);
    } else if (above && above.name !== 'air' && above.name !== 'cave_air') {
      continue;
    }

    let isFarm = blk.name === 'farmland';
    if (!isFarm && (blk.name === 'grass_block' || blk.name === 'dirt')) {
      const ok = await api.useItemOnBlock(tx, ty, tz, hoe);
      if (ok) { tilled++; isFarm = true; }
    }

    if (isFarm && (api.getInventory().wheat_seeds || 0) > 0) {
      const pOk = await api.useItemOnBlock(tx, ty, tz, 'wheat_seeds');
      if (pOk) planted++;
    }
  }
  if (api.isCancelled() || Date.now() - startTime > 52000) break;
}

return {
  ok: true,
  center: { x: water.x, y: water.y, z: water.z },
  tilled,
  planted,
  seedsLeft: api.getInventory().wheat_seeds || 0,
};
