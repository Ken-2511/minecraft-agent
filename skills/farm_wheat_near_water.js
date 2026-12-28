// @description 寻找最近的水源作为中心，自动清理杂草、用锄头在周围 9×9 水润范围内开垦耕地，并将背包里的小麦种子全部种下

const startTime = Date.now();
const pos = api.getPos();

const waters = api.findBlocks('water', 32, 48);
if (!waters || waters.length === 0) return '附近 32 格内没有找到水，无法建立水润农田';

waters.sort((a, b) => ((a.x - pos.x) ** 2 + (a.y - pos.y) ** 2 + (a.z - pos.z) ** 2) - ((b.x - pos.x) ** 2 + (b.y - pos.y) ** 2 + (b.z - pos.z) ** 2));
const center = waters.find((w) => {
  const above = api.blockAt(w.x, w.y + 1, w.z);
  return !above || above.name === 'air' || above.name === 'cave_air';
}) || waters[0];

const inv = api.getInventory();
const hoeNames = ['netherite_hoe', 'diamond_hoe', 'iron_hoe', 'stone_hoe', 'golden_hoe', 'wooden_hoe'];
const hoe = hoeNames.find((h) => (inv[h] || 0) > 0);
if (!hoe) return `已定位水源(${center.x},${center.y},${center.z})，但背包里没有锄头，先给我一把锄头或让我合成木锄吧！`;

await api.goto(center.x, center.y + 1, center.z, 2);
api.say(`定位水源(${center.x},${center.y},${center.z})，开始开垦 9x9 水润麦田喵！`);

let tilled = 0;
let planted = 0;
const grassSet = new Set(['short_grass', 'tall_grass', 'fern', 'large_fern']);

for (let dx = -4; dx <= 4; dx++) {
  for (let dz = -4; dz <= 4; dz++) {
    if (api.isCancelled()) return `已取消（已开垦 ${tilled} 格、种下 ${planted} 棵）`;
    if (Date.now() - startTime > 52000) break;
    if (dx === 0 && dz === 0) continue;

    const tx = center.x + dx;
    const ty = center.y;
    const tz = center.z + dz;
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
  if (Date.now() - startTime > 52000) break;
}

return `9x9 水润麦田完工！水源(${center.x},${center.y},${center.z})，新开垦 ${tilled} 格，种下 ${planted} 棵小麦，背包剩 ${api.getInventory().wheat_seeds || 0} 颗种子喵！`;
