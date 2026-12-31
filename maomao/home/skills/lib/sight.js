// 从 eye 这个位置，看不看得见这个方块（中间没有别的方块挡着）
const { Vec3 } = require('vec3');

function canSee(bot, eye, block, reach = 4.5) {
  const boxes = block.shapes?.length ? block.shapes : [[0, 0, 0, 1, 1, 1]];
  for (const [x1, y1, z1, x2, y2, z2] of boxes) {
    const [mx, my, mz] = [(x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2];
    for (const p of [[mx, my, mz], [x1, my, mz], [x2, my, mz], [mx, y1, mz], [mx, y2, mz], [mx, my, z1], [mx, my, z2]]) {
      const to = block.position.plus(new Vec3(...p)).minus(eye);
      const far = to.norm();
      if (far > reach) continue;
      const hit = bot.world.raycast(eye, to.normalize(), reach + 1);
      if (!hit || hit.position.equals(block.position) || hit.intersect.distanceTo(eye) > far + 0.01) return true;
    }
  }
  return false;
}
module.exports = { canSee };
