// @description 用背包建筑方块就地盖一座带门口和屋顶的简易房子，支持 args: { width, depth, height, material }

const W = Math.max(4, Math.min(7, Number(args?.width) || 5));
const D = Math.max(4, Math.min(7, Number(args?.depth) || 5));
const H = Math.max(3, Math.min(4, Number(args?.height) || 3));
const material = String(args?.material || '').trim();

const base = api.getPos();
const ox = base.x + 2;
const oy = base.y;
const oz = base.z - Math.floor(D / 2);
const doorZ = oz + Math.floor(D / 2);

const plan = [];
for (let dy = 0; dy < H; dy++) {
  for (let dx = 0; dx < W; dx++) {
    for (let dz = 0; dz < D; dz++) {
      const isEdge = dx === 0 || dx === W - 1 || dz === 0 || dz === D - 1;
      if (!isEdge) continue;
      if (dx === 0 && (oz + dz === doorZ) && dy < 2) continue;
      plan.push({ x: ox + dx, y: oy + dy, z: oz + dz });
    }
  }
}
for (let dx = 0; dx < W; dx++) {
  for (let dz = 0; dz < D; dz++) {
    plan.push({ x: ox + dx, y: oy + H, z: oz + dz });
  }
}

let placed = 0;
const deadline = Date.now() + 52000;
for (const p of plan) {
  if (api.isCancelled() || Date.now() > deadline) break;
  const res = await api.placeBlock(p.x, p.y, p.z, material);
  if (res?.ok) placed++;
}

if (placed === 0) return { ok: false, placed: 0, error: '背包缺少建筑材料或周围地形不适合放置' };
return { ok: true, placed, total: plan.length, size: `${W}x${D}x${H}` };
