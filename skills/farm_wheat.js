// @description 在最近静态水源周围 9×9 范围开垦并播种小麦，或收割成熟小麦并补种
// @args {radius?: number, harvest?: boolean}

const radius = Math.max(4, Math.min(36, Number(args?.radius) || 24));
const doHarvest = Boolean(args?.harvest);

if (doHarvest) {
  const ripe = api.findBlocks('wheat', { radius, max: 48, where: { age: 7 } });
  let harvested = 0;
  let replanted = 0;
  for (const w of ripe) {
    if (api.cancelled() || api.timeLeft() < 7000) break;
    const d = await api.dig(w, { collect: true });
    if (d.ok) {
      harvested++;
      if ((api.self()?.inv?.wheat_seeds || 0) > 0) {
        const p = await api.place(w, 'wheat_seeds');
        if (p.ok) replanted++;
      }
    }
  }
  await api.pickup(6);
  return { mode: 'harvest', foundRipe: ripe.length, harvested, replanted };
}

const waters = api.findBlocks('water', { radius, max: 8, where: { source: true } });
if (waters.length === 0) return { ok: false, error: '附近未找到静态水源' };
const water = waters[0];

const inv = api.self()?.inv || {};
const hoe = ['netherite_hoe', 'diamond_hoe', 'iron_hoe', 'stone_hoe', 'golden_hoe', 'wooden_hoe'].find((h) => (inv[h] || 0) > 0);
if (!hoe) return { ok: false, center: water, error: '背包缺少锄头' };

await api.goto({ x: water.x, y: water.y + 1, z: water.z }, { range: 2 });

let tilled = 0;
let planted = 0;
const grassSet = new Set(['short_grass', 'tall_grass', 'fern', 'large_fern']);

for (let dx = -4; dx <= 4; dx++) {
  for (let dz = -4; dz <= 4; dz++) {
    if (api.cancelled() || api.timeLeft() < 7000) break;
    if (dx === 0 && dz === 0) continue;

    const soilPos = { x: water.x + dx, y: water.y, z: water.z + dz };
    const cropPos = { x: water.x + dx, y: water.y + 1, z: water.z + dz };
    const blk = api.block(soilPos);
    const above = api.block(cropPos);
    if (!blk || !above) continue;

    if (grassSet.has(above.name)) {
      await api.dig(cropPos, { collect: false });
    } else if (above.name !== 'air' && above.name !== 'cave_air') {
      continue;
    }

    let isFarm = blk.name === 'farmland';
    if (!isFarm && (blk.name === 'grass_block' || blk.name === 'dirt')) {
      const r = await api.useBlock(soilPos, { item: hoe });
      if (r.ok) { tilled++; isFarm = true; }
    }

    if (isFarm && (api.self()?.inv?.wheat_seeds || 0) > 0) {
      const p = await api.place(cropPos, 'wheat_seeds');
      if (p.ok) planted++;
    }
  }
  if (api.cancelled() || api.timeLeft() < 7000) break;
}

return {
  mode: 'plant',
  center: { x: water.x, y: water.y, z: water.z },
  tilled,
  planted,
  seedsLeft: api.self()?.inv?.wheat_seeds || 0,
};
