// @description 挖掘指定方块或砍树（改进版：先找有地板的站位、够不着先清挡路叶子/藤蔓、仍够不着就跳过不再硬挖超时，支持args:{query,count,minX,maxX,minZ,maxZ,ms}）
if (args?.dryRun) return { ok: true, dryRun: true };
const rawQuery = args?.query || args?.blockQuery || ['oak_log','birch_log','spruce_log','jungle_log','acacia_log','dark_oak_log','cherry_log','mangrove_log'];
const names = (Array.isArray(rawQuery) ? rawQuery : String(rawQuery).split(',')).map((s) => String(s || '').trim().toLowerCase().replace(/^minecraft:/, '')).filter(Boolean);
const query = Array.isArray(rawQuery) ? rawQuery.join(',') : String(rawQuery);
const targetCount = Math.max(1, Math.min(32, Number(args?.count) || 4));
if (names.length === 0) return { ok: false, error: 'Missing Minecraft block ID in args.query (e.g. oak_log)' };
const nameSet = new Set(names);
const failed = new Set();
const attempt = {};
let mined = 0, consecutiveFailures = 0, lastPos = null, cleared = 0;
const deadline = Date.now() + Math.min(Number(args?.ms) || 28000, 35000);
try {
  const inv0 = api.getInventory() || {};
  const has = (id) => (inv0[id] || 0) > 0 || (Array.isArray(inv0) && inv0.some((i) => i.name === id));
  const isLog = names.some((n) => n.endsWith('_log') || n.endsWith('_wood'));
  const isDirt = names.includes('dirt') || names.includes('grass_block');
  const tool = isDirt ? ['iron_shovel','stone_shovel','oak_shovel','wooden_shovel'].find(has) : isLog ? ['iron_axe','stone_axe','oak_axe','wooden_axe'].find(has) : ['iron_pickaxe','stone_pickaxe','oak_pickaxe','wooden_pickaxe'].find(has);
  if (tool) await api.equip(tool);
} catch (e) {}
function distTo(x, y, z) { const p = api.getPos(); return Math.hypot(p.x - x, p.y + 1.5 - y, p.z - z); }
function findStances(t) {
  const p = api.getPos(); const opts = [];
  for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
    for (const dy of [0,-1,1,-2,-3,2]) {
      const x = t.x + dx, y = t.y + dy, z = t.z + dz;
      if (api.blockAt(x, y - 1, z)?.boundingBox === 'block' && api.blockAt(x, y, z)?.name === 'air' && api.blockAt(x, y + 1, z)?.name === 'air') {
        opts.push({ x, y, z, d: Math.hypot(p.x - x, p.y - y, p.z - z) + 0.4 * Math.abs(dy) });
      }
    }
  }
  opts.sort((a, b) => a.d - b.d);
  return opts;
}
function clearOneBlocker(t) {
  for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    for (const dy of [0,-1,1]) {
      const x = t.x + dx, y = t.y + dy, z = t.z + dz;
      const n = api.blockAt(x, y, z)?.name;
      if ((n === 'oak_leaves' || n === 'birch_leaves' || n === 'spruce_leaves' || n === 'vine') && distTo(x, y, z) <= 4.4) return { x, y, z, name: n };
      const n2 = api.blockAt(x, y + 1, z)?.name;
      if ((n2 === 'oak_leaves' || n2 === 'birch_leaves' || n2 === 'spruce_leaves' || n2 === 'vine') && distTo(x, y + 1, z) <= 4.4) return { x, y: y + 1, z, name: n2 };
    }
  }
  return null;
}
while (mined < targetCount && !api.isCancelled() && consecutiveFailures < 8 && Date.now() < deadline) {
  const pos = api.getPos(); if (!pos) break;
  let candidates = api.findBlocks(names, 40, 64).filter((b) => !failed.has(`${b.x},${b.y},${b.z}`));
  if (args?.minX !== undefined) candidates = candidates.filter((b) => b.x >= args.minX && b.x <= args.maxX && b.z >= args.minZ && b.z <= args.maxZ);
  if (candidates.length === 0) break;
  candidates.sort((a, b) => {
    const sameTreeA = lastPos && Math.hypot(a.x - lastPos.x, a.z - lastPos.z) <= 1.5 && a.y <= pos.y + 5;
    const sameTreeB = lastPos && Math.hypot(b.x - lastPos.x, b.z - lastPos.z) <= 1.5 && b.y <= pos.y + 5;
    if (sameTreeA !== sameTreeB) return sameTreeA ? -1 : 1;
    if (sameTreeA && sameTreeB) return a.y - b.y;
    const hA = Math.hypot(a.x - pos.x, a.z - pos.z), hB = Math.hypot(b.x - pos.x, b.z - pos.z);
    const tooHighA = Math.max(0, a.y - (pos.y + 5)) * 12, tooHighB = Math.max(0, b.y - (pos.y + 5)) * 12;
    return (hA + Math.max(0, a.y - pos.y) * 0.4 + tooHighA) - (hB + Math.max(0, b.y - pos.y) * 0.4 + tooHighB);
  });
  const target = candidates[0]; const key = `${target.x},${target.y},${target.z}`;
  const cur = api.blockAt(target.x, target.y, target.z);
  if (!cur || !nameSet.has(cur.name)) { failed.add(key); continue; }
  if (lastPos && Math.hypot(target.x - lastPos.x, target.z - lastPos.z) > 1.5) { try { await api.collectDrops(5); } catch (e) {} }
  const tries = attempt[key] || 0;
  if (distTo(target.x, target.y, target.z) > 4.4) {
    let stances = findStances(target);
    for (const s of stances.slice(0, 2)) {
      if (Date.now() > deadline - 3000) break;
      try { const r = await api.goto(s.x, s.y, s.z, 0.8, { timeoutMs: 2900 }); if (r.ok) break; } catch (e) {}
    }
    if (distTo(target.x, target.y, target.z) > 4.4 && tries === 0) {
      const blocker = clearOneBlocker(target);
      if (blocker) {
        try { if (await api.digAt(blocker.x, blocker.y, blocker.z)) { cleared++; stances = findStances(target); for (const s of stances.slice(0, 2)) { try { const r = await api.goto(s.x, s.y, s.z, 0.8, { timeoutMs: 2900 }); if (r.ok) break; } catch (e) {} } } } catch (e) {}
      }
    }
    if (distTo(target.x, target.y, target.z) > 4.4) { failed.add(key); attempt[key] = tries + 1; consecutiveFailures++; continue; }
  }
  try {
    const ok = await api.digAt(target.x, target.y, target.z);
    if (ok) { mined++; consecutiveFailures = 0; lastPos = { x: target.x, y: target.y, z: target.z }; }
    else { failed.add(key); consecutiveFailures++; }
  } catch (e) { failed.add(key); consecutiveFailures++; }
}
try { await api.collectDrops(6); } catch (e) {}
if (mined === 0) return { ok: false, query, mined: 0, cleared, error: `周围未找到可安全挖掘的 ${query}（已跳过够不着/被叶子堵住的目标）` };
return { ok: true, query, mined, target: targetCount, cleared };
