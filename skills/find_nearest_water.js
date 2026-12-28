// @description 搜索周围最近的水源（支持 args: { radius }，默认 32 格），返回坐标与距离

const pos = api.getPos();
const radius = Number(args?.radius) > 0 ? Math.min(Number(args.radius), 48) : 32;
const blocks = api.findBlocks('water', radius, 64);

if (!blocks || blocks.length === 0) {
  return { found: false, radius };
}

let nearest = null;
let minDistSq = Infinity;

for (const b of blocks) {
  if (api.isCancelled()) return { found: false, cancelled: true };
  const dx = b.x - pos.x;
  const dy = b.y - pos.y;
  const dz = b.z - pos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < minDistSq) {
    minDistSq = distSq;
    nearest = b;
  }
}

if (!nearest) return { found: false, radius };
return {
  found: true,
  x: nearest.x,
  y: nearest.y,
  z: nearest.z,
  dist: Number(Math.sqrt(minDistSq).toFixed(1)),
};
