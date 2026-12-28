// @description 主动巡逻狩猎动物并拾取掉落战利品，支持 args: { query, count }（query 传标准 MC 英文实体 ID 或数组，如 'chicken' / 'cow'，留空则任意常见动物）

const rawQuery = args?.query;
const targetCount = Math.max(1, Math.min(8, Number(args?.count) || 2));
const defaultAnimals = ['cow', 'pig', 'sheep', 'chicken', 'rabbit'];
const queryIds = rawQuery
  ? (Array.isArray(rawQuery) ? rawQuery : String(rawQuery).split(',')).map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, '')).filter(Boolean)
  : defaultAnimals;
const query = queryIds.join(',');
const allowed = new Set(queryIds);

const beforeInv = api.getInventory();
const origin = api.getPos();
const roamOffsets = [[24, 0], [0, 24], [-24, 0], [0, -24]];

const findPrey = () => api.findEntities(50).find((e) => allowed.has(e.name)) || null;

let hunted = 0;
let roamIdx = 0;
const deadline = Date.now() + 52000;

while (hunted < targetCount && !api.isCancelled() && Date.now() < deadline) {
  let prey = findPrey();
  while (!prey && roamIdx < roamOffsets.length && !api.isCancelled() && Date.now() < deadline) {
    const [dx, dz] = roamOffsets[roamIdx++];
    try { await api.gotoXZ(origin.x + dx, origin.z + dz); } catch {}
    prey = findPrey();
  }
  if (!prey) break;

  const res = await api.attackEntity(prey.id);
  if (res?.defeated) {
    hunted++;
    await api.sleep(350);
    await api.collectDrops(7);
  }
}

const afterInv = api.getInventory();
const loot = {};
for (const [k, v] of Object.entries(afterInv)) {
  if (v > (beforeInv[k] || 0)) loot[k] = v - (beforeInv[k] || 0);
}

if (hunted === 0) return { ok: false, hunted: 0, error: `附近未找到可狩猎的 ${query || '动物'}` };
return { ok: true, hunted, loot };
