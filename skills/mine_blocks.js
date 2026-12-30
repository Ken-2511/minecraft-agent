// @description 挖掘指定方块或砍树（默认 #log）：优先从下往上砍整棵树、自动清理挡路树叶与捡掉落物
// @args {query?: string|string[], count?: number, minX?: number, maxX?: number, minZ?: number, maxZ?: number}

const query = args?.query || '#log';
const targetCount = Math.max(1, Math.min(32, Number(args?.count) || 8));
const failed = new Set();
let mined = 0;
let lastPos = null;
let consecutiveFails = 0;

const eyeDistTo = (b) => {
  const p = api.self()?.pos;
  if (!p) return 999;
  return Math.hypot(p.x - b.x, (p.y + 1.62) - b.y, p.z - b.z);
};

while (mined < targetCount && !api.cancelled() && api.timeLeft() > 7000 && consecutiveFails < 6) {
  const pos = api.self()?.pos;
  if (!pos) break;

  let candidates = api.findBlocks(query, { radius: 40, max: 48 }).filter((b) => !failed.has(`${b.x},${b.y},${b.z}`));
  if (args?.minX !== undefined) {
    candidates = candidates.filter((b) => b.x >= args.minX && b.x <= args.maxX && b.z >= args.minZ && b.z <= args.maxZ);
  }
  if (candidates.length === 0) break;

  candidates.sort((a, b) => {
    const sameA = lastPos && Math.hypot(a.x - lastPos.x, a.z - lastPos.z) <= 1.5 && a.y <= pos.y + 5;
    const sameB = lastPos && Math.hypot(b.x - lastPos.x, b.z - lastPos.z) <= 1.5 && b.y <= pos.y + 5;
    if (sameA !== sameB) return sameA ? -1 : 1;
    if (sameA && sameB) return a.y - b.y;
    const score = (c) => Math.hypot(c.x - pos.x, c.z - pos.z) + Math.max(0, c.y - pos.y) * 0.4 + Math.max(0, c.y - (pos.y + 5)) * 12;
    return score(a) - score(b);
  });

  const target = candidates[0];
  const key = `${target.x},${target.y},${target.z}`;

  if (lastPos && Math.hypot(target.x - lastPos.x, target.z - lastPos.z) > 1.8) {
    await api.pickup(5);
  }

  const res = await api.dig(target, { collect: false });
  if (res.ok) {
    mined++;
    consecutiveFails = 0;
    lastPos = target;
  } else if (res.reason === 'no_proper_tool') {
    return { mined, target: targetCount, stoppedBy: 'no_proper_tool', hint: res.hint };
  } else {
    // If obstructed by leaves/vines, try clearing one adjacent leaf once
    if (eyeDistTo(target) <= 4.5) {
      const leaf = api.findBlocks('#leaves', { radius: 4, max: 1 })[0];
      if (leaf) await api.dig(leaf, { collect: false });
    }
    failed.add(key);
    consecutiveFails++;
  }
}

await api.pickup(6);
return { query, mined, target: targetCount };
