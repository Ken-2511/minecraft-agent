// @description 在周围（默认半径 32 格，可用 args.radius 指定）搜索最近的水源，返回并报告坐标和距离

const pos = api.getPos();
const radius = (typeof args === 'object' && args && Number(args.radius) > 0) ? Math.min(Number(args.radius), 64) : 32;
const blocks = api.findBlocks('water', radius, 64);

if (!blocks || blocks.length === 0) {
  const msg = `周围${radius}格内没有找到水喵~`;
  api.say(msg);
  return msg;
}

let nearest = null;
let minDistSq = Infinity;

for (const b of blocks) {
  if (api.isCancelled()) return '已取消';
  const dx = b.x - pos.x;
  const dy = b.y - pos.y;
  const dz = b.z - pos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < minDistSq) {
    minDistSq = distSq;
    nearest = b;
  }
}

if (!nearest) {
  const msg = `周围${radius}格内没有找到水喵~`;
  api.say(msg);
  return msg;
}

const dist = Math.sqrt(minDistSq).toFixed(1);
const msg = `最近的水在 (${nearest.x}, ${nearest.y}, ${nearest.z})，距离约 ${dist} 格喵！`;
api.say(msg);
return msg;
