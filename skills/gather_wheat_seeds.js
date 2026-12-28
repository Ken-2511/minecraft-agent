// @description 扫描并割除周围草丛收集小麦种子，支持 args: { target }（默认 80）

const startTime = Date.now();
const MAX_MS = 50000;
const TARGET = Number(args?.target) > 0 ? Number(args.target) : 80;
const grassTypes = ['short_grass', 'tall_grass', 'fern', 'large_fern'];
const grassSet = new Set(grassTypes);
const getSeedCount = () => api.getInventory().wheat_seeds || 0;

const startSeeds = getSeedCount();
if (startSeeds >= TARGET) {
  return { dug: 0, gained: 0, totalSeeds: startSeeds, target: TARGET };
}

let dug = 0;
const failedSet = new Set();

while (Date.now() - startTime < MAX_MS) {
  if (api.isCancelled() || getSeedCount() >= TARGET) break;

  const targets = api.findBlocks(grassTypes, 32, 64).filter((b) => !failedSet.has(`${b.x},${b.y},${b.z}`));
  if (targets.length === 0) break;

  const cur = api.getPos();
  targets.sort((a, b) =>
    ((a.x - cur.x) ** 2 + (a.y - cur.y) ** 2 + (a.z - cur.z) ** 2) -
    ((b.x - cur.x) ** 2 + (b.y - cur.y) ** 2 + (b.z - cur.z) ** 2)
  );

  let dugAny = false;
  for (const b of targets) {
    if (api.isCancelled() || Date.now() - startTime >= MAX_MS || getSeedCount() >= TARGET) break;
    const key = `${b.x},${b.y},${b.z}`;
    const before = api.blockAt(b.x, b.y, b.z);
    if (!before || !grassSet.has(before.name)) continue;
    const ok = await api.digAt(b.x, b.y, b.z);
    if (ok) {
      dug++;
      dugAny = true;
      await api.sleep(150);
      await api.collectDrops(5);
    } else {
      failedSet.add(key);
    }
  }
  if (!dugAny) break;
}

await api.collectDrops(6);
const totalSeeds = getSeedCount();
return { dug, gained: Math.max(0, totalSeeds - startSeeds), totalSeeds, target: TARGET };
