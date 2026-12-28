// @description 在周围暗处自动插火把照明，支持 args: { count, radius }

const targetCount = Math.max(1, Math.min(16, Number(args?.count) || 4));
const maxRadius = Math.max(4, Math.min(18, Number(args?.radius) || 12));
const torchNames = ['torch', 'soul_torch', 'lantern'];
const replaceable = new Set(['air', 'cave_air', 'void_air', 'short_grass', 'fern', 'snow']);

const pickTorch = () => {
  const inv = api.getInventory();
  return torchNames.find((n) => (inv[n] || 0) > 0) || null;
};

if (!pickTorch()) return { ok: false, error: '背包里没有火把或灯笼' };

const origin = api.getPos();
const existingTorches = api.findBlocks(torchNames, maxRadius + 6, 64);
const candidates = [];

if (targetCount === 1) {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]]) {
    candidates.push({ x: origin.x + dx, y: origin.y, z: origin.z + dz, light: 0, dist: Math.hypot(dx, dz) });
  }
} else {
  for (let dx = -maxRadius; dx <= maxRadius; dx += 2) {
    for (let dz = -maxRadius; dz <= maxRadius; dz += 2) {
      for (let dy = -2; dy <= 2; dy++) {
        const x = origin.x + dx;
        const y = origin.y + dy;
        const z = origin.z + dz;
        const here = api.blockAt(x, y, z);
        const below = api.blockAt(x, y - 1, z);
        if (!here || !below || !replaceable.has(here.name)) continue;
        if (below.boundingBox !== 'block' || below.name.includes('leaves') || below.name.includes('water') || below.name.includes('lava')) continue;
        candidates.push({ x, y, z, light: here.light || 0, dist: Math.hypot(dx, dy, dz) });
      }
    }
  }
  candidates.sort((a, b) => (a.light - b.light) || (a.dist - b.dist));
}

let placed = 0;
const placedPos = [];
const deadline = Date.now() + 50000;

for (const c of candidates) {
  if (placed >= targetCount || api.isCancelled() || Date.now() > deadline) break;
  const torch = pickTorch();
  if (!torch) break;

  if (targetCount > 1) {
    const tooClose = [...existingTorches, ...placedPos].some((p) => Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) < 5);
    if (tooClose) continue;
  }

  try {
    const ok = await api.useItemOnBlock(c.x, c.y - 1, c.z, torch);
    if (ok) {
      placed++;
      placedPos.push({ x: c.x, y: c.y, z: c.z });
      await api.sleep(150);
    }
  } catch {}
}

if (placed === 0) return { ok: false, placed: 0, error: '周围已够亮或缺少可插火把的平地' };
return { ok: true, placed, target: targetCount };
