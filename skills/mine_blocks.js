// @description 挖掘指定方块或砍树，支持 args: { query, count }（query 传标准 MC 英文 ID 或数组，如 'oak_log' 或 ['oak_log','birch_log']；同棵树优先从底到顶连砍）

const rawQuery = args?.query || args?.blockQuery || ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log'];
const names = (Array.isArray(rawQuery) ? rawQuery : String(rawQuery).split(','))
  .map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, ''))
  .filter(Boolean);
const query = Array.isArray(rawQuery) ? rawQuery.join(',') : String(rawQuery);
const targetCount = Math.max(1, Math.min(32, Number(args?.count) || 4));
if (names.length === 0) {
  return { ok: false, error: 'Missing Minecraft block ID in args.query (e.g. oak_log)' };
}

const nameSet = new Set(names);
const failed = new Set();
let mined = 0;
let consecutiveFailures = 0;
let lastPos = null;
const deadline = Date.now() + 52000;

while (mined < targetCount && !api.isCancelled() && consecutiveFailures < 8 && Date.now() < deadline) {
  const pos = api.getPos();
  if (!pos) break;

  const candidates = api.findBlocks(names, 40, 64).filter((b) => !failed.has(`${b.x},${b.y},${b.z}`));
  if (candidates.length === 0) break;

  // Finish the current tree/column (same or adjacent XZ within reachable height) before moving to another tree
  candidates.sort((a, b) => {
    const sameTreeA = lastPos && Math.hypot(a.x - lastPos.x, a.z - lastPos.z) <= 1.5 && a.y <= pos.y + 5;
    const sameTreeB = lastPos && Math.hypot(b.x - lastPos.x, b.z - lastPos.z) <= 1.5 && b.y <= pos.y + 5;
    if (sameTreeA !== sameTreeB) return sameTreeA ? -1 : 1;
    if (sameTreeA && sameTreeB) return a.y - b.y;

    const hA = Math.hypot(a.x - pos.x, a.z - pos.z);
    const hB = Math.hypot(b.x - pos.x, b.z - pos.z);
    const tooHighA = Math.max(0, a.y - (pos.y + 5)) * 12;
    const tooHighB = Math.max(0, b.y - (pos.y + 5)) * 12;
    const scoreA = hA + Math.max(0, a.y - pos.y) * 0.4 + tooHighA;
    const scoreB = hB + Math.max(0, b.y - pos.y) * 0.4 + tooHighB;
    return scoreA - scoreB;
  });

  const target = candidates[0];
  const key = `${target.x},${target.y},${target.z}`;
  const cur = api.blockAt(target.x, target.y, target.z);
  if (!cur || !nameSet.has(cur.name)) {
    failed.add(key);
    continue;
  }

  // Collect drops when switching to a different tree/spot rather than pausing between every log
  if (lastPos && Math.hypot(target.x - lastPos.x, target.z - lastPos.z) > 1.5) {
    await api.collectDrops(5);
  }

  try {
    const ok = await api.digAt(target.x, target.y, target.z);
    if (ok) {
      mined++;
      consecutiveFailures = 0;
      lastPos = { x: target.x, y: target.y, z: target.z };
      console.log(`Mined ${mined}/${targetCount} ${cur.name} at (${target.x},${target.y},${target.z})`);
    } else {
      console.log(`Dig failed/snapped back for ${cur.name} at (${target.x},${target.y},${target.z})`);
      failed.add(key);
      consecutiveFailures++;
    }
  } catch (e) {
    console.log(`Dig error at (${target.x},${target.y},${target.z}):`, e?.message || e);
    failed.add(key);
    consecutiveFailures++;
  }
}

await api.collectDrops(6);
if (mined === 0) return { ok: false, query, mined: 0, error: `周围未找到可安全挖掘的 ${query}` };
return { ok: true, query, mined, target: targetCount };
