// @description 在周围 32 格内扫描并割除草丛（short_grass/tall_grass/fern）收集小麦种子，直至凑够目标数量（默认 80，可用 args.target 指定）

const startTime = Date.now();
const MAX_MS = 50000;
const TARGET = Number(args?.target) > 0 ? Number(args.target) : 80;
const grassTypes = ['short_grass', 'tall_grass', 'fern', 'large_fern'];
const grassSet = new Set(grassTypes);
const getSeedCount = () => api.getInventory().wheat_seeds || 0;

const startSeeds = getSeedCount();
if (startSeeds >= TARGET) return `背包里已经有 ${startSeeds} 个小麦种子啦！`;

api.say(`喵～开始割周围草丛收集小麦种子（当前 ${startSeeds}/${TARGET}）！`);
let dugCount = 0;
const failedSet = new Set();

while (Date.now() - startTime < MAX_MS) {
  if (api.isCancelled()) return `已取消，共打掉 ${dugCount} 株草，现有 ${getSeedCount()} 个种子。`;
  if (getSeedCount() >= TARGET) break;

  const seen = new Set();
  const targets = [];
  for (const g of grassTypes) {
    for (const b of api.findBlocks(g, 32, 16) || []) {
      const key = `${b.x},${b.y},${b.z}`;
      if (!seen.has(key) && !failedSet.has(key)) { seen.add(key); targets.push(b); }
    }
  }
  if (targets.length === 0) break;

  const cur = api.getPos();
  targets.sort((a, b) => ((a.x - cur.x) ** 2 + (a.y - cur.y) ** 2 + (a.z - cur.z) ** 2) - ((b.x - cur.x) ** 2 + (b.y - cur.y) ** 2 + (b.z - cur.z) ** 2));

  let dugAny = false;
  for (const b of targets) {
    if (api.isCancelled() || Date.now() - startTime >= MAX_MS || getSeedCount() >= TARGET) break;
    const key = `${b.x},${b.y},${b.z}`;
    const before = api.blockAt(b.x, b.y, b.z);
    if (!before || !grassSet.has(before.name)) continue;
    const ok = await api.digAt(b.x, b.y, b.z);
    const after = api.blockAt(b.x, b.y, b.z);
    if (ok || !after || !grassSet.has(after.name)) {
      dugCount++;
      dugAny = true;
      await api.sleep(200);
      await api.collectDrops(5);
    } else {
      failedSet.add(key);
    }
  }
  if (!dugAny) break;
}

await api.collectDrops(6);
const finalSeeds = getSeedCount();
return `打草收工！共打掉 ${dugCount} 株草，新增 ${Math.max(0, finalSeeds - startSeeds)} 个种子，现有 ${finalSeeds} 个小麦种子喵！`;
