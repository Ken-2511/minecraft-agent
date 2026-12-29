// @description 挖掘指定方块或砍树：自动找安全站位、清理挡路树叶/藤蔓、支持区域限定，args: { query, count, minX?, maxX?, minZ?, maxZ?, ms? }

const rawQuery = args?.query || args?.blockQuery || [
  'oak_log', 'birch_log', 'spruce_log', 'jungle_log',
  'acacia_log', 'dark_oak_log', 'cherry_log', 'mangrove_log',
];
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
const attempt = {};
let mined = 0;
let consecutiveFailures = 0;
let lastPos = null;
let cleared = 0;
const deadline = Date.now() + Math.min(Number(args?.ms) || 28000, 35000);

// Auto-equip matching best tool
try {
  const inv0 = api.getInventory() || {};
  const has = (id) => (inv0[id] || 0) > 0;
  const isLog = names.some((n) => n.endsWith('_log') || n.endsWith('_wood'));
  const isDirt = names.includes('dirt') || names.includes('grass_block');
  const pool = isDirt
    ? ['iron_shovel', 'stone_shovel', 'wooden_shovel']
    : isLog
      ? ['iron_axe', 'stone_axe', 'wooden_axe']
      : ['iron_pickaxe', 'stone_pickaxe', 'wooden_pickaxe'];
  const tool = pool.find(has);
  if (tool) await api.equip(tool);
} catch {}

const eyeDistTo = (x, y, z) => {
  const p = api.getPos();
  return Math.hypot(p.x - x, p.y + 1.5 - y, p.z - z);
};

const findStances = (t) => {
  const p = api.getPos();
  const opts = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (const dy of [0, -1, 1, -2, -3, 2]) {
      const x = t.x + dx;
      const y = t.y + dy;
      const z = t.z + dz;
      if (
        api.blockAt(x, y - 1, z)?.boundingBox === 'block' &&
        api.blockAt(x, y, z)?.name === 'air' &&
        api.blockAt(x, y + 1, z)?.name === 'air'
      ) {
        opts.push({ x, y, z, d: Math.hypot(p.x - x, p.y - y, p.z - z) + 0.4 * Math.abs(dy) });
      }
    }
  }
  return opts.sort((a, b) => a.d - b.d);
};

const findSoftBlocker = (t) => {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, -1, 1, 2]) {
      const x = t.x + dx;
      const y = t.y + dy;
      const z = t.z + dz;
      const n = api.blockAt(x, y, z)?.name || '';
      if ((n.endsWith('_leaves') || n === 'vine') && eyeDistTo(x, y, z) <= 4.4) {
        return { x, y, z, name: n };
      }
    }
  }
  return null;
};

while (mined < targetCount && !api.isCancelled() && consecutiveFailures < 8 && Date.now() < deadline) {
  const pos = api.getPos();
  if (!pos) break;

  let candidates = api.findBlocks(names, 40, 64).filter((b) => !failed.has(`${b.x},${b.y},${b.z}`));
  if (args?.minX !== undefined) {
    candidates = candidates.filter((b) => b.x >= args.minX && b.x <= args.maxX && b.z >= args.minZ && b.z <= args.maxZ);
  }
  if (candidates.length === 0) break;

  // Finish the current tree/column bottom-to-top before moving to another tree
  candidates.sort((a, b) => {
    const sameTreeA = lastPos && Math.hypot(a.x - lastPos.x, a.z - lastPos.z) <= 1.5 && a.y <= pos.y + 5;
    const sameTreeB = lastPos && Math.hypot(b.x - lastPos.x, b.z - lastPos.z) <= 1.5 && b.y <= pos.y + 5;
    if (sameTreeA !== sameTreeB) return sameTreeA ? -1 : 1;
    if (sameTreeA && sameTreeB) return a.y - b.y;
    const score = (c) => Math.hypot(c.x - pos.x, c.z - pos.z) + Math.max(0, c.y - pos.y) * 0.4 + Math.max(0, c.y - (pos.y + 5)) * 12;
    return score(a) - score(b);
  });

  const target = candidates[0];
  const key = `${target.x},${target.y},${target.z}`;
  const cur = api.blockAt(target.x, target.y, target.z);
  if (!cur || !nameSet.has(cur.name)) {
    failed.add(key);
    continue;
  }

  if (lastPos && Math.hypot(target.x - lastPos.x, target.z - lastPos.z) > 1.5) {
    try { await api.collectDrops(5); } catch {}
  }

  const tries = attempt[key] || 0;
  if (eyeDistTo(target.x, target.y, target.z) > 4.4) {
    const tryMove = async () => {
      for (const s of findStances(target).slice(0, 2)) {
        if (Date.now() > deadline - 3000) break;
        try {
          const r = await api.goto(s.x, s.y, s.z, 0.8, { timeoutMs: 2900 });
          if (r.ok) return true;
        } catch {}
      }
      return false;
    };
    await tryMove();
    if (eyeDistTo(target.x, target.y, target.z) > 4.4 && tries === 0) {
      const blocker = findSoftBlocker(target);
      if (blocker) {
        try {
          if (await api.digAt(blocker.x, blocker.y, blocker.z)) {
            cleared++;
            await tryMove();
          }
        } catch {}
      }
    }
    if (eyeDistTo(target.x, target.y, target.z) > 4.4) {
      failed.add(key);
      attempt[key] = tries + 1;
      consecutiveFailures++;
      continue;
    }
  }

  try {
    if (await api.digAt(target.x, target.y, target.z)) {
      mined++;
      consecutiveFailures = 0;
      lastPos = { x: target.x, y: target.y, z: target.z };
    } else {
      failed.add(key);
      consecutiveFailures++;
    }
  } catch {
    failed.add(key);
    consecutiveFailures++;
  }
}

try { await api.collectDrops(6); } catch {}
if (mined === 0) return { ok: false, query, mined: 0, cleared, error: `周围未找到可安全挖掘的 ${query}（已跳过够不着/被叶子堵住的目标）` };
return { ok: true, query, mined, target: targetCount, cleared };
